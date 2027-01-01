/**
 * Session log (bridge-server/session-log.js, docs/SESSION_LOG.md): what is
 * written, what never is, retention and the off / verbose switches.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-session-log-test-'));
process.env.BROWSERZAP_HOME = sandbox;
const log = require('../bridge-server/session-log.js');

test.after(() => {
  delete process.env.BROWSERZAP_LOG;
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('standard logs omit personal target context and slow request paths', () => {
  const url = 'https://example.org/private-example';
  const target = { name: 'private-example', label: 'private-example', within: 'private-example', href: url };
  const args = log.describeArgs({ target, from: target, to: target, url, within: 'private-example' });
  const result = log.describeResult({ page: { url }, evidence: { slowestRequest: { url } } });
  assert.equal(JSON.stringify({ args, result }).includes('private-example'), false);
});

test('arguments are described without values, query strings, parameter values or approval ids', () => {
  const described = log.describeArgs({
    target: { role: 'button', name: 'Pay', within: 'Order 12' },
    value: 'my secret text',
    url: 'https://shop.example/checkout?token=abc123#frag',
    params: { email: 'a@b.example', card: '4111' },
    approvalId: 'appr-xyz',
    option: { label: 'Gold' },
    timeoutMs: 6000,
  });
  const text = JSON.stringify(described);
  for (const secret of ['my secret text', 'token=abc123', 'frag', 'a@b.example', '4111', 'appr-xyz']) {
    assert.equal(text.includes(secret), false, `${secret} must not be logged`);
  }
  assert.deepEqual(described, {
    target: { role: 'button' },
    url: 'https://shop.example',
    valueLength: 14,
    option: ['label'],
    timeoutMs: 6000,
    params: ['email', 'card'],
    approval: true,
  });
});

test('results carry outcome and evidence; page text only in verbose mode', () => {
  const env = {
    ok: false, state: 'failed', summary: 'Clicked button "Pay $50" for Alex', nextAction: 'Check the page',
    error: { code: 'POSTCONDITION_NOT_MET' }, page: { url: 'https://a.example/x?id=7' },
    evidence: { waitedForTargetMs: 1200, clickVia: 'dom', risk: 'financial', someOther: 'dropped' },
  };
  const standard = log.describeResult(env);
  assert.deepEqual(standard, {
    ok: false, state: 'failed', code: 'POSTCONDITION_NOT_MET', page: 'https://a.example',
    evidence: { waitedForTargetMs: 1200, clickVia: 'dom', risk: 'financial' },
  });
  process.env.BROWSERZAP_LOG = 'verbose';
  assert.equal(log.describeResult(env).summary, env.summary);
  assert.equal(log.describeArgs({ target: { name: 'Pay' } }).target.name, 'Pay');
  delete process.env.BROWSERZAP_LOG;
});

test('entries are appended to a private daily file, filterable by session; off writes nothing', () => {
  const a = log.createSessionLog({ session: 's-a', client: () => 'claude-code' });
  const b = log.createSessionLog({ session: 's-b', client: () => 'side panel' });
  a.write({ kind: 'tool', tool: 'page_inspect', ok: true });
  b.write({ kind: 'workflow_step', tool: 'element_click', ok: false, code: 'TARGET_NOT_FOUND' });
  const file = a.file();
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(log.readLog({ session: 's-b' }).map((e) => [e.client, e.tool, e.code]), [['side panel', 'element_click', 'TARGET_NOT_FOUND']]);
  assert.equal(log.readLog().length, 2);

  process.env.BROWSERZAP_LOG = 'off';
  a.write({ kind: 'tool', tool: 'browser_status', ok: true });
  delete process.env.BROWSERZAP_LOG;
  assert.equal(log.readLog().length, 2, 'BROWSERZAP_LOG=off writes nothing');
});

test(`files older than ${log.KEEP_DAYS} days are pruned`, async () => {
  const old = path.join(log.logDir(), '2000-01-01.jsonl');
  fs.writeFileSync(old, '{}\n');
  // A fresh module instance prunes once on its first write.
  delete require.cache[require.resolve('../bridge-server/session-log.js')];
  const fresh = require('../bridge-server/session-log.js');
  fresh.createSessionLog({ session: 'p', client: () => 'x' }).write({ kind: 'tool', tool: 'browser_status', ok: true });
  assert.equal(fs.existsSync(old), false);
});

test('SEC-M4: a template URL is logged without user:password@, a query or a fragment', () => {
  assert.equal(log.safeUrl('https://{{user}}:{{pw}}@shop.example/{{id}}/pay?token=1#x'), 'https://shop.example/{{id}}/pay');
  assert.equal(log.safeUrl('https://admin:hunter2@shop.example/{{id}}'), 'https://shop.example/{{id}}');
  assert.equal(log.safeUrl('https://u:p@shop.example/plain?a=b'), 'https://shop.example/plain', 'a parsed URL keeps origin and path only');
  assert.equal(JSON.stringify(log.describeArgs({ url: 'https://{{user}}:secret@shop.example/{{id}}' })).includes('secret'), false);
});
