/**
 * file_upload in real Chromium (ROADMAP 0.5.4): a local file reaches the page's
 * file input only after the person approves that exact file in the side panel,
 * and the page's own change handler sees it.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let mcp;
let skipReason = null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-upload-'));
const resume = path.join(dir, 'resume.txt');
fs.writeFileSync(resume, 'Pat Example — resume\n');

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { mcp: () => mcp });
    await fn(t);
  });
}

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return JSON.parse(response.result.content.at(-1).text);
}

async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

const chosen = () => stack.pageEval('upload.html', `document.getElementById('chosen').textContent`);

e2e('file_upload with "Attach files" set to Ask: asks for approval of that exact file, then attaches it', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/upload.html` })).ok, true);
  await stack.panelEval(`chrome.storage.local.set({ bz_permissions: { categories: { upload: 'ask', submit: 'ask', delete: 'ask', payment: 'ask' }, sites: [] } })`);
  try {
    const ask = await call('file_upload', { target: { label: 'Resume' }, path: resume });
    assert.equal(ask.ok, false);
    assert.equal(ask.error.code, 'USER_CONFIRMATION_REQUIRED');
    assert.match(ask.summary, /Attach file "resume\.txt" \(\d+ B\)/);
    assert.equal(await chosen(), 'nothing chosen', 'nothing attached before approval');

    await approveInPanel(ask.approvalId);
    const done = await call('file_upload', { target: { label: 'Resume' }, path: resume, approvalId: ask.approvalId });
    assert.equal(done.ok, true, done.summary);
    assert.equal(done.evidence.verified, true);
    assert.equal(done.evidence.fileName, 'resume.txt');
    assert.equal(await chosen(), `resume: resume.txt (${fs.statSync(resume).size} bytes)`);
  } finally {
    await stack.panelEval(`chrome.storage.local.remove('bz_permissions')`);
  }
});

e2e('file_upload: reports an existing file selection without asking for upload approval again', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/upload.html` })).ok, true);
  const requestedContent = JSON.stringify(fs.readFileSync(resume, 'utf8'));
  await stack.pageEval('upload.html', `(() => {
    const input = document.getElementById('resume');
    const selected = new DataTransfer();
    selected.items.add(new File([${requestedContent}], 'resume.txt', { type: 'text/plain' }));
    input.files = selected.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.equal(await chosen(), `resume: resume.txt (${fs.statSync(resume).size} bytes)`);

  const matching = await call('file_upload', { target: { label: 'Resume' }, path: resume });
  assert.equal(matching.ok, true, matching.summary);
  assert.equal(matching.evidence.alreadySelected, true);
  assert.equal(matching.evidence.selectionNameMatchesRequestedFile, true);
  assert.match(matching.nextAction, /selected filename matches the requested filename/);
  assert.match(matching.nextAction, /no additional upload approval/i);
  assert.equal(await stack.panelEval(`!!document.querySelector('.approval-btn')`), false, 'matching selection needs no redundant approval');

  await stack.pageEval('upload.html', `(() => {
    const input = document.getElementById('resume');
    const selected = new DataTransfer();
    selected.items.add(new File(['selected by the person'], 'person-picked.txt', { type: 'text/plain' }));
    input.files = selected.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.equal(await chosen(), 'resume: person-picked.txt (22 bytes)');

  const result = await call('file_upload', { target: { label: 'Resume' }, path: resume });
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.evidence.alreadySelected, true);
  assert.equal(result.evidence.selectionNameMatchesRequestedFile, false);
  assert.deepEqual(result.evidence.selectedFileNames, ['person-picked.txt']);
  assert.match(result.nextAction, /differs from the requested file/);
  assert.match(result.summary, /did not request upload approval/);
  assert.equal(await chosen(), 'resume: person-picked.txt (22 bytes)', 'the existing selection is left unchanged');
  assert.equal(await stack.panelEval(`!!document.querySelector('.approval-btn')`), false, 'no redundant approval prompt appears');
});

e2e('file_upload: an input styled away behind its label is reached too', async () => {
  const photo = path.join(dir, 'photo.png');
  fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  // Attaching a file is preparation (D-0.8-12): by default it goes ahead, no prompt.
  const done = await call('file_upload', { target: { label: 'Upload photo' }, path: photo });
  assert.equal(done.ok, true, done.summary);
  assert.equal(await stack.panelEval(`!!document.querySelector('.approval-btn')`), false, 'no approval prompt by default');
  assert.match(await chosen(), /^photo: photo\.png/);
});

e2e('file_upload: a button that opens a hidden file input ("Add an image") reaches that input (Gmail)', async () => {
  const photo = path.join(dir, 'figure.png');
  fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const done = await call('file_upload', { target: { role: 'button', name: 'Add an image' }, path: photo });
  assert.equal(done.ok, true, done.summary);
  assert.match(await chosen(), /^image: figure\.png/);
});

e2e('file_upload: a button whose input exists only after the click (Medium) attaches through the intercepted chooser', async () => {
  const photo = path.join(dir, 'chooser.png');
  fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const done = await call('file_upload', { target: { role: 'button', name: 'Insert photo' }, path: photo });
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.evidence.via, 'fileChooser');
  assert.match(await chosen(), /^created: chooser[.]png/);
});

e2e('file_upload: refuses a missing file, a relative path, and a target that is not a file input', async () => {
  const missing = await call('file_upload', { target: { label: 'Resume' }, path: path.join(dir, 'nope.pdf') });
  assert.equal(missing.error.code, 'INVALID_ARGUMENT');
  assert.match(missing.summary, /No file at/);
  const relative = await call('file_upload', { target: { label: 'Resume' }, path: 'resume.txt' });
  assert.equal(relative.error.code, 'INVALID_ARGUMENT');
  // Prompt injection: a page asking for keys or credentials gets nothing, approval or not.
  for (const name of ['id_rsa', '.env', 'server.pem', 'vault.kdbx']) {
    const secret = path.join(dir, name);
    fs.writeFileSync(secret, 'x');
    const refused = await call('file_upload', { target: { label: 'Resume' }, path: secret });
    assert.equal(refused.error.code, 'POLICY_BLOCKED', `${name}: ${refused.summary}`);
  }
  const sshDir = path.join(dir, '.ssh');
  fs.mkdirSync(sshDir);
  fs.writeFileSync(path.join(sshDir, 'notes.txt'), 'x');
  assert.equal((await call('file_upload', { target: { label: 'Resume' }, path: path.join(sshDir, 'notes.txt') })).error.code, 'POLICY_BLOCKED');
  const text = await call('file_upload', { target: { label: 'Your name' }, path: resume });
  assert.equal(text.error.code, 'TARGET_NOT_INTERACTABLE');
  assert.match(text.summary, /not a file input/);
});
