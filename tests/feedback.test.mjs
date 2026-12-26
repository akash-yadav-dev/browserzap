/**
 * Comment mode batches (docs/COMMENT_MODE.md): what the bridge stores from the
 * side panel's Send, and what the agent gets back through feedback_list and
 * feedback_get on the real MCP server. tests/e2e/comment-mode.e2e.mjs drives
 * the whole path in real Chromium.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-feedback-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

// 1×1 transparent PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function withHome(fn) {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const before = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  try {
    delete require.cache[require.resolve('../bridge-server/feedback.js')];
    return fn(require('../bridge-server/feedback.js'), home);
  } finally {
    if (before === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = before;
  }
}

const comment = (over = {}) => ({
  cid: 'c-1', n: 1, text: 'Make this heading smaller',
  info: { role: 'heading', name: 'Pricing', target: { role: 'heading', name: 'Pricing' }, targetUnique: true, tag: 'h1', domPath: 'main > h1', classes: ['title'], rect: { x: 10, y: 20, width: 300, height: 40 } },
  page: { url: 'http://localhost:3000/pricing', title: 'Pricing', viewport: { width: 1280, height: 800 } },
  component: { framework: 'react', component: 'PricingHeader', chain: ['PricingHeader', 'Page'], source: { file: 'src/Pricing.tsx', line: 12, column: 4 } },
  screenshot: PNG,
  attachments: [{ mimeType: 'image/png', data: PNG }],
  createdAt: 1,
  ...over,
});

test('a batch is stored with its screenshots, private, and listed until it is delivered', () => withHome((feedback) => {
  const saved = feedback.saveBatch({ comments: [comment(), comment({ cid: 'c-2', n: 2, text: 'Wrong colour', screenshot: null, attachments: [] })] });
  assert.match(saved.id, /^fb-\d{14}-[0-9a-f]{6}$/);
  assert.equal(saved.count, 2);
  assert.deepEqual(fs.readdirSync(saved.dir).sort(), ['batch.json', 'c1-a1.png', 'c1.png']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(saved.dir, 'batch.json')).mode & 0o777, 0o600);

  assert.equal(feedback.list().length, 1);
  assert.equal(feedback.pendingCount(), 1);
  const batch = feedback.get();
  assert.equal(batch.id, saved.id);
  assert.equal(batch.comments[0].component.source.file, 'src/Pricing.tsx');
  assert.equal(batch.comments[0].element.name, 'Pricing');
  assert.equal(batch.comments[0].screenshot, path.join(saved.dir, 'c1.png'));
  assert.equal(batch.comments[1].screenshot, null);

  assert.equal(feedback.markDelivered(saved.id), true);
  assert.equal(feedback.pendingCount(), 0);
  assert.equal(feedback.get(), null, 'no undelivered batch left');
  assert.equal(feedback.get(saved.id).delivered, true, 'still readable by id');
  assert.equal(feedback.list({ includeDelivered: true }).length, 1);
}));

test('bad batches are refused with a reason', () => withHome((feedback) => {
  assert.throws(() => feedback.saveBatch({ comments: [] }), /no comments/);
  assert.throws(() => feedback.saveBatch({ comments: [comment({ text: '   ' })] }), /has no text/);
  assert.throws(() => feedback.saveBatch({ comments: [comment({ page: { url: 'file:///C:/secret.html' } })] }), /http\(s\) page/);
  assert.throws(() => feedback.saveBatch({ comments: [comment({ screenshot: 'not base64!' })] }), /not a valid image/);
  assert.throws(() => feedback.saveBatch({ comments: Array.from({ length: 31 }, (_, i) => comment({ n: i + 1 })) }), /at most 30/);
  assert.equal(feedback.list().length, 0, 'nothing written for a refused batch');
}));

test('unknown attachment types are dropped and long strings are cut', () => withHome((feedback) => {
  const saved = feedback.saveBatch({ comments: [comment({ text: 'x'.repeat(5000), attachments: [{ mimeType: 'application/pdf', data: PNG }] })] });
  const batch = feedback.get(saved.id);
  assert.equal(batch.comments[0].text.length, 2000);
  assert.deepEqual(batch.comments[0].attachments, []);
}));

test('SEC-M5: file names in batch.json cannot point outside the batch folder, and its id is not trusted', () => withHome((feedback, home) => {
  const saved = feedback.saveBatch({ comments: [comment()] });
  const secretFile = path.join(home, 'outside.txt');
  fs.writeFileSync(secretFile, 'secret');
  const file = path.join(saved.dir, 'batch.json');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.id = 'fb-20200101000000-aaaaaa';
  record.comments[0].screenshot = '../../outside.txt';
  record.comments[0].attachments = ['c1-a1.png', '..\\..\\outside.txt', '/etc/passwd', 'c1/../../x.png', 42];
  fs.writeFileSync(file, JSON.stringify(record));
  const batch = feedback.get(saved.id);
  assert.equal(batch.id, saved.id, 'the folder that was asked for, not the id the file claims');
  assert.equal(batch.dir, saved.dir);
  assert.equal(batch.comments[0].screenshot, null, 'a name that is not one this module writes is dropped');
  assert.deepEqual(batch.comments[0].attachments, [path.join(saved.dir, 'c1-a1.png')]);
  // A batch.json without the arrays does not throw either.
  fs.writeFileSync(file, JSON.stringify({ ...record, comments: [{ ...record.comments[0], attachments: null }] }));
  assert.deepEqual(feedback.get(saved.id).comments[0].attachments, []);
  // Nor does a batch.json whose comments is not a list (get() goes through list()).
  fs.writeFileSync(file, JSON.stringify({ ...record, comments: 'oops' }));
  assert.doesNotThrow(() => feedback.get(saved.id));
  assert.doesNotThrow(() => feedback.list());
  fs.writeFileSync(file, JSON.stringify({ ...record, comments: [null, 3, record.comments[0]] }));
  assert.equal(feedback.get(saved.id).comments.length, 1, 'entries that are not objects are dropped');
}));

test('SEC-M5: a credential in a stored page URL is redacted, an ordinary query is kept', () => withHome((feedback) => {
  const urls = {
    'https://user:hunter2@app.example/p?tab=2&q=shoes': 'https://app.example/p?tab=2&q=shoes',
    'https://app.example/cb?access_token=abc123&state=x': 'https://app.example/cb?access_token=%5Bredacted%5D&state=x',
    'https://app.example/cb?code=4%2F0AfJohXn1234567890abcdefghijk&page=3': 'https://app.example/cb?code=%5Bredacted%5D&page=3',
    'https://app.example/shop?code=SAVE10&country=DE': 'https://app.example/shop?code=SAVE10&country=DE',
    'https://app.example/x?apiKey=k1&api_key=k2&sig=s&password=p&next=%2Fhome': 'https://app.example/x?apiKey=%5Bredacted%5D&api_key=%5Bredacted%5D&sig=%5Bredacted%5D&password=%5Bredacted%5D&next=%2Fhome',
    'https://app.example/x?foo=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123def': 'https://app.example/x?foo=%5Bredacted%5D',
    'https://app.example/cb#access_token=zzz&token_type=bearer': 'https://app.example/cb#access_token=%5Bredacted%5D&token_type=bearer',
    'https://app.example/docs?max_tokens=5&monkey=1#pricing': 'https://app.example/docs?max_tokens=5&monkey=1#pricing',
  };
  for (const [input, expected] of Object.entries(urls)) {
    const saved = feedback.saveBatch({ comments: [comment({ page: { url: input, title: 't' } })] });
    assert.equal(feedback.get(saved.id).comments[0].page.url, expected, input);
    assert.ok(!fs.readFileSync(path.join(saved.dir, 'batch.json'), 'utf8').includes('hunter2'), 'not on disk either');
  }
}));

test('SEC-M12: batch.json is replaced through a temporary file, never written in place', () => withHome((feedback) => {
  const saved = feedback.saveBatch({ comments: [comment()] });
  const file = path.join(saved.dir, 'batch.json');
  const writes = [];
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (target, ...rest) => { writes.push(String(target)); return realWrite.call(fs, target, ...rest); };
  try {
    feedback.markDelivered(saved.id);
  } finally {
    fs.writeFileSync = realWrite;
  }
  assert.ok(writes.length >= 1 && !writes.includes(file), 'the live file is not opened for writing');
  assert.deepEqual(fs.readdirSync(saved.dir).sort(), ['batch.json', 'c1-a1.png', 'c1.png'], 'no temporary file is left');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).delivered, true);
}));

test('old batches are pruned', () => withHome((feedback) => {
  feedback.saveBatch({ comments: [comment()] }, { now: new Date(Date.now() - 10 * 86_400_000) });
  assert.equal(feedback.list().length, 1);
  feedback.saveBatch({ comments: [comment()] });
  assert.equal(feedback.list().length, 1, 'the next save prunes the 10-day-old batch');
  assert.equal(feedback.prune({ days: 0, now: Date.now() + 1000 }), 1);
  assert.equal(feedback.list().length, 0);
}));

test('a message typed in the side panel is a batch with no element, and the page is optional', () => withHome((feedback) => {
  const saved = feedback.saveBatch({ comments: [{ n: 1, kind: 'message', text: 'Use the staging account instead', page: null, createdAt: 1 }] });
  const batch = feedback.get(saved.id);
  assert.equal(batch.comments[0].kind, 'message');
  assert.equal(batch.comments[0].element, null);
  assert.equal(batch.comments[0].page, null);
  assert.deepEqual(feedback.list()[0].pages, []);
  // A pinned comment still needs its page.
  assert.throws(() => feedback.saveBatch({ comments: [comment({ page: null })] }), /http\(s\) page/);
}));

test('every tool result tells the agent a message is waiting, until it reads it', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'mcp-msg-'));
  const s = await startStdioStack({ sandbox, home, onAction: (_msg, reply) => reply({ success: true, data: { summary: 'ok', evidence: {} } }) });
  try {
    process.env.BROWSERZAP_HOME = home;
    delete require.cache[require.resolve('../bridge-server/feedback.js')];
    require('../bridge-server/feedback.js').saveBatch({ comments: [{ n: 1, kind: 'message', text: 'Stop after the login page', createdAt: 1 }] });
    delete process.env.BROWSERZAP_HOME;

    const listed = await s.call('workflow_list');
    assert.match(listed.envelope.summary, /sent 1 comment batch\(es\) or message\(s\).*call feedback_get/);
    const got = await s.call('feedback_get');
    assert.match(got.envelope.summary, /^1 message\(s\) from the person\.$/);
    assert.equal(got.envelope.batch.comments[0].text, 'Stop after the login page');
    const after = await s.call('workflow_list');
    assert.doesNotMatch(after.envelope.summary, /feedback_get/, 'read: no more reminder');
  } finally {
    await s.stop();
  }
});

test('feedback_list and feedback_get through the MCP server, with the images inline', async () => {
  const home = fs.mkdtempSync(path.join(sandbox, 'mcp-'));
  const s = await startStdioStack({ sandbox, home, onAction: (_msg, reply) => reply({ success: true, data: { summary: 'ok', evidence: {} } }) });
  try {
    const empty = await s.call('feedback_get');
    assert.equal(empty.envelope.ok, true);
    assert.equal(empty.envelope.batch, null);

    process.env.BROWSERZAP_HOME = home;
    delete require.cache[require.resolve('../bridge-server/feedback.js')];
    const saved = require('../bridge-server/feedback.js').saveBatch({ comments: [comment()] });
    delete process.env.BROWSERZAP_HOME;

    const listed = await s.call('feedback_list');
    assert.equal(listed.envelope.batches.length, 1);
    assert.equal(listed.envelope.batches[0].id, saved.id);

    const got = await s.call('feedback_get');
    assert.equal(got.envelope.ok, true);
    assert.equal(got.envelope.batch.comments[0].text, 'Make this heading smaller');
    assert.match(got.envelope.summary, /1 comment\(s\) from the person on http:\/\/localhost:3000\/pricing/);
    const images = got.result.content.filter((c) => c.type === 'image');
    assert.equal(images.length, 2, 'element screenshot + attachment');
    assert.equal(images[0].mimeType, 'image/png');

    const again = await s.call('feedback_get');
    assert.equal(again.envelope.batch, null, 'delivered after the first read');
    const byId = await s.call('feedback_get', { id: saved.id, images: false });
    assert.equal(byId.result.content.filter((c) => c.type === 'image').length, 0);
    const missing = await s.call('feedback_get', { id: 'fb-20990101000000-abcdef' });
    assert.equal(missing.envelope.error.code, 'INVALID_ARGUMENT');
  } finally {
    await s.stop();
  }
});

// ─── perf 3a: feedback_wait's pause leaves no timer behind when it is woken early ───

const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

test('wakeableDelay: an early wake clears its timer, a quiet one ends on its own (perf 3a)', async () => {
  const { wakeableDelay } = require('../bridge-server/feedback.js');
  const base = timers();
  const woken = wakeableDelay(60_000);
  assert.equal(timers(), base + 1, 'the pause holds one timer');
  woken.wake();
  await woken.promise;
  assert.equal(timers(), base, 'an early wake leaves no timer holding the process for the rest of the interval');

  const quiet = wakeableDelay(5);
  await quiet.promise; // runs out on its own
  quiet.wake(); // waking a finished pause is harmless
});

test('feedback_wait pauses through wakeableDelay, so every wake clears its timer (perf 3a)', () => {
  // feedback_wait lives in mcp-feedback.js; none of the MCP server's files may poll with a bare timer (6d).
  const read = (name) => fs.readFileSync(path.join(import.meta.dirname, '..', 'bridge-server', name), 'utf8');
  assert.match(read('mcp-feedback.js'), /feedback\.wakeableDelay\(Math\.min\((?:pollMs|FEEDBACK_POLL_MS), left\)\)/);
  for (const name of ['mcp-server.js', 'mcp-feedback.js', 'mcp-bridge-link.js', 'mcp-auto-launch.js', 'mcp-profile-tools.js', 'mcp-status.js',
    'mcp-file-tools.js', 'mcp-workflow-tools.js', 'mcp-composite-calls.js', 'mcp-transport.js']) {
    assert.doesNotMatch(read(name), /setTimeout\(resolve, Math\.min\(FEEDBACK_POLL_MS/, name);
  }
});
