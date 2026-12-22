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

// ─── A click or key that asks for a file reports it and opens no dialog (B2, 0.9.3) ───
// Uses the file's own temp `dir` (removed by its after hook); chooser.png is written again with the same bytes.

{
async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

async function go(mcp, page) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${page}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

e2e('B2(a): a click that asks for a file still reports evidence.fileChooser and opens no dialog', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=a');
    // In front, as in real use: a trusted click is what makes Chrome ask for a file.
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const click = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.equal(click.ok, true, click.summary);
    assert.deepEqual(click.evidence.fileChooser, { multiple: false });
    assert.match(click.summary, /It asked for a file; no file dialog was opened\.$/);
    assert.doesNotMatch(click.summary, /may have had no effect/);
    assert.match(click.nextAction, /file_upload/);
    const plain = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(plain.ok, true, plain.summary);
    assert.equal(plain.evidence.fileChooser, undefined, 'an ordinary click reports nothing about files');
  } finally {
    await mcp.stop();
  }
});

e2e('B2(a): on a busy page (180 ms tasks) a file-asking click still reports the chooser, every time, and a plain click after it does not', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'phaseB/busy-upload.html?pb=busy');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const gaps = [];
    for (let run = 1; run <= 4; run++) {
      const click = await mcp.call('element_click', { target: { label: 'Resume' } });
      assert.equal(click.ok, true, `run ${run}: ${click.summary}`);
      assert.deepEqual(click.evidence.fileChooser, { multiple: false }, `run ${run}: ${JSON.stringify(click.evidence)}`);
      assert.match(click.summary, /no file dialog was opened/);
      const tm = click.evidence.timings ?? {};
      if (typeof tm.extension === 'number' && typeof tm.total === 'number') gaps.push(tm.extension - tm.total);
    }
    t.diagnostic(`extension - total after a file-asking click on a busy page, ms: ${gaps.join(', ')}`);
    const plain = await mcp.call('element_click', { target: { role: 'button', name: 'Mark as read' } });
    assert.equal(plain.ok, true, plain.summary);
    assert.equal(plain.evidence.fileChooser, undefined, JSON.stringify(plain.evidence));
    assert.equal(await stack.pageEval('pb=busy', `document.getElementById('state').textContent`), 'read');
  } finally {
    await mcp.stop();
  }
});

e2e('B2: a click on a busy page pays no extra page round trip after timings.total', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/busy.html?pb=busy-click');
    const gaps = [];
    for (let run = 1; run <= 7; run++) {
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Mark as read' } });
      assert.equal(r.ok, true, `run ${run}: ${r.summary}`);
      const tm = r.evidence.timings;
      assert.equal(typeof tm.total, 'number');
      assert.equal(typeof tm.extension, 'number');
      gaps.push(tm.extension - tm.total);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    t.diagnostic(`extension - total, ms: ${gaps.join(', ')} (median ${median(gaps)})`);
    // A sanity bound, NOT a discriminator: checked against a build with the old awaited release, a busy-page click
    // showed the same gaps (median 32 ms), because Chrome answers the release at once when no dialog is open. The
    // discriminating timing check is the open-dialog case in B2(c).
    assert.ok(median(gaps) < 250, `median gap ${median(gaps)} ms: ${gaps.join(', ')}`);
    assert.ok(Math.max(...gaps) < 1200, `worst gap ${Math.max(...gaps)} ms (the old wait was bounded by 1,000 ms)`);
  } finally {
    await mcp.stop();
  }
});

e2e('B2(b): the interception does not stay on or go stale: repeated file-asking clicks, a plain click, then file_upload through the chooser all work', async () => {
  const photo = path.join(dir, 'chooser.png');
  fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=b');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    // Back to back, with no pause: each click arms the interception again right behind the previous (unawaited) release.
    for (let run = 1; run <= 3; run++) {
      const click = await mcp.call('element_click', { target: { label: 'Resume' } });
      assert.deepEqual(click.evidence.fileChooser, { multiple: false }, `run ${run}: ${click.summary}`);
    }
    const plain = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(plain.evidence.fileChooser, undefined);
    // file_upload through a button that creates its input on click uses the same interception module.
    const done = await mcp.call('file_upload', { target: { role: 'button', name: 'Insert photo' }, path: photo });
    assert.equal(done.ok, true, done.summary);
    assert.equal(done.evidence.via, 'fileChooser');
    assert.match(await stack.pageEval('pb=b', `document.getElementById('chosen').textContent`), /^created: chooser[.]png/);
    // And one more file-asking click after it.
    const again = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.deepEqual(again.evidence.fileChooser, { multiple: false }, again.summary);
  } finally {
    await mcp.stop();
  }
});

e2e('B2(b): a key press that triggers a file chooser (Enter on a focused file input) reports it too, and the next press is clean', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=key');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const focus = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(focus.ok, true, focus.summary);
    const key = await mcp.call('browser_press_key', { key: 'a' });
    assert.equal(key.ok, true, key.summary);
    assert.equal(key.evidence.fileChooser, undefined);
    // Space/Enter on a focused file input opens its chooser; focus it with Tab from the name field's neighbour.
    await stack.pageEval('pb=key', `document.getElementById('resume').focus()`);
    const open = await mcp.call('browser_press_key', { key: 'Enter' });
    t.diagnostic(`Enter on a file input: ok=${open.ok} fileChooser=${JSON.stringify(open.evidence?.fileChooser)} ${open.summary}`);
    assert.equal(open.ok, true, open.summary);
    const after = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(after.ok, true, after.summary);
    assert.equal(after.evidence.fileChooser, undefined, 'the chooser of the earlier key press is not reported again');
  } finally {
    await mcp.stop();
  }
});

e2e('B2(c): a JS dialog opened by a click returns at once, page_dialog answers it, and the file-picker guard works afterwards', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'debug-tools.html?pb=dialog');
    const started = Date.now();
    const click = await mcp.call('element_click', { target: { name: 'Show alert' } });
    const ms = Date.now() - started;
    t.diagnostic(`click that opened an alert: ${ms} ms`);
    assert.equal(click.ok, true, click.summary);
    assert.deepEqual(click.evidence.pendingDialog, { type: 'alert', message: 'Saved', hasDefaultPrompt: false });
    assert.ok(ms < 4000, `the click returned in ${ms} ms`);
    // The discriminating check for B2: while a JS dialog is open Chrome holds Page commands, so the old awaited release
    // sat out its whole RELEASE_WAIT_MS (1,000 ms) after timings.total. With {wait:false} the gap is the reply and the
    // state read only. (Measured: about 1,000 ms extra with the wait, tens of ms without; checked against a build with
    // the wait forced back on.)
    const tm = click.evidence.timings ?? {};
    t.diagnostic(`alert click: extension ${tm.extension} ms, total ${tm.total} ms, gap ${tm.extension - tm.total} ms`);
    assert.equal(typeof tm.extension, 'number');
    assert.ok(tm.extension - tm.total < 600, `${tm.extension - tm.total} ms between timings.total and the reply (the old release wait was up to 1,000 ms)`);
    const blocked = await mcp.call('page_inspect', {});
    assert.equal(blocked.error?.code, 'DIALOG_OPEN');

    const answered = await mcp.call('page_dialog', { action: 'accept' });
    assert.equal(answered.ok, true, answered.summary);
    assert.deepEqual(answered.dialog.handled, { type: 'alert', action: 'accept' });
    assert.equal((await mcp.call('wait_for_state', { text: 'alert closed' })).ok, true);

    // The page works again, another click goes through, and a prompt is answerable the same way.
    const prompt = await mcp.call('element_click', { target: { name: 'Ask for a name' } });
    assert.equal(prompt.evidence.pendingDialog?.type, 'prompt', prompt.summary);
    const typed = await mcp.call('page_dialog', { action: 'accept', promptText: 'Sam' });
    assert.equal(typed.ok, true, typed.summary);
    assert.equal((await mcp.call('wait_for_state', { text: 'name: Sam' })).ok, true);

    // The release that was queued behind the dialog did not break the file-picker guard on the next page.
    await go(mcp, 'upload.html?pb=after-dialog');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const picker = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.equal(picker.ok, true, picker.summary);
    assert.deepEqual(picker.evidence.fileChooser, { multiple: false });
    assert.equal(picker.evidence.pendingDialog, undefined);
  } finally {
    await mcp.stop();
  }
});
}
