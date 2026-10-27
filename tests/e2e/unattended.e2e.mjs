/**
 * Unattended batches in real Chromium (NEXT_RELEASE_SCOPE P0-4, P0-5): a
 * background run of 20 parameter sets that the agent starts and checks with at
 * most three calls; a set whose row does not exist is reported with its step,
 * cause and a real screenshot; once the cause is fixed, "re-run failed"
 * completes it. Optional steps are skipped without failing the set.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, until, ROOT } from './harness.mjs';

let stack;
let mcp;
let base;
let skipReason = null;
const keys = crypto.generateKeyPairSync('ed25519');

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  const now = Math.floor(Date.now() / 1000);
  const body = `browserzap-lic-1.${Buffer.from(JSON.stringify({ v: 1, kid: 'test', lid: 'lic_unattended', plan: 'pro', iat: now, exp: now + 3600 })).toString('base64url')}`;
  fs.writeFileSync(path.join(stack.home, 'license'), `${body}.${crypto.sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}\n`);
  mcp = startMcp({
    home: stack.home,
    port: stack.bridgePort,
    nodeArgs: ['-r', path.join(ROOT, 'tests', 'helpers', 'trust-test-key.cjs')],
    env: { BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
});

test.after(async () => {
  if (stack && !stack.skip) fs.rmSync(path.join(stack.home, 'license'), { force: true });
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    await fn(t);
  });
}

const call = (tool, args, options) => mcp.call(tool, args, options);
const page = (fragment, expression) => stack.pageEval(fragment, expression);
const bytes = (envelope) => Buffer.byteLength(JSON.stringify(envelope._content));
/** The MCP server logs each finished background run; the test waits on that, not on agent calls. */
const finished = (runId) => until(
  () => mcp.stderr().split(/\n/).some((line) => line.includes('"event":"background_run_finished"') && line.includes(`"runId":"${runId}"`)),
  { what: `background run ${runId}`, timeout: 240000, interval: 250 },
);

const SETS = Array.from({ length: 20 }, (_, i) => ({ account: i === 13 ? 'AC-LATE' : `AC-${String(i + 1).padStart(2, '0')}` }));

e2e('20 sets in the background with at most 3 agent calls; the missing row has its step, cause and a real screenshot; re-run failed completes it once fixed', async () => {
  await call('browser_navigate', { url: `${base}/batch-accounts.html` });
  await call('element_click', { target: { name: 'Forget AC-LATE' } });
  await call('workflow_save', {
    name: 'pick-account',
    description: 'Pick an account in the batch fixture',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/batch-accounts.html` } },
      { tool: 'element_click', args: { target: { name: 'Accept cookies' }, timeoutMs: 300 }, onFail: 'skip' },
      { tool: 'field_fill', args: { target: { label: 'Search accounts' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' }, timeoutMs: 800 } },
      { tool: 'wait_for_state', args: { text: 'Selected: {{account}}' } },
    ],
  });

  // ── What the agent does: start, one look while it runs, one look at the end.
  const agent = [];
  const start = await call('workflow_run', { name: 'pick-account', paramSets: SETS, background: true });
  agent.push(start);
  assert.equal(start.ok, true, start.summary);
  const mid = await call('workflow_status', { runId: start.runId });
  agent.push(mid);
  assert.match(mid.summary, /running set \d+/);

  await finished(start.runId);
  const end = await call('workflow_status', { runId: start.runId });
  agent.push(end);

  assert.equal(end.runState, 'finished_with_failures', end.summary);
  assert.equal(end.result.completed, 19, JSON.stringify(end.result.attention));
  assert.equal(end.result.skippedSteps, 20, 'the optional "Accept cookies" was skipped in every set without failing it');
  const [missing] = end.result.attention;
  assert.equal(missing.set, 14);
  assert.equal(missing.step, 4);
  assert.equal(missing.code, 'TARGET_NOT_FOUND');
  assert.ok(missing.screenshot && fs.statSync(missing.screenshot).size > 1000, 'a real screenshot of the failing page is on disk');
  assert.ok(fs.existsSync(end.reportPath));

  assert.equal(agent.length, 3);
  const received = agent.reduce((n, e) => n + bytes(e), 0);
  assert.ok(received <= 6 * 1024, `the agent received ${received} bytes for 20 sets`);

  // The page really did the last set.
  assert.equal(await page('batch-accounts.html', `document.getElementById('selection-log').textContent`), 'Selected: AC-20');

  // ── The cause is fixed (the account is created), then only that set runs again.
  await call('browser_navigate', { url: `${base}/batch-accounts.html` });
  await call('element_click', { target: { name: 'Create AC-LATE' } });
  const again = await call('workflow_run', { name: 'pick-account', rerunFailed: start.runId });
  assert.equal(again.ok, true, again.summary);
  await finished(again.runId);
  const second = await call('workflow_status', { runId: again.runId });
  assert.equal(second.runState, 'completed', second.summary);
  assert.equal(second.result.completed, 1);
  assert.equal(await page('batch-accounts.html', `document.getElementById('selection-log').textContent`), 'Selected: AC-LATE');
});

e2e('while a background run drives the tab, an acting call is TAB_BUSY and cancel stops it at once', async () => {
  const start = await call('workflow_run', { name: 'pick-account', paramSets: SETS.slice(0, 10), background: true });
  assert.equal(start.ok, true, start.summary);
  const busy = await call('element_click', { target: { name: 'Create AC-LATE' } });
  assert.equal(busy.error?.code, 'TAB_BUSY');
  const cancel = await call('workflow_status', { runId: start.runId, cancel: true });
  assert.equal(cancel.ok, true);
  await finished(start.runId);
  const end = await call('workflow_status', { runId: start.runId });
  assert.equal(end.runState, 'cancelled');
  assert.ok(end.result.completed < 10);
});
