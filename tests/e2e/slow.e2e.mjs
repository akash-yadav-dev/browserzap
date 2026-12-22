/**
 * Slow sites in real Chromium (fixtures/site/slow.html).
 *
 *   npm run build && npm run test:e2e
 *
 * Click, fill and select wait for their target by polling (default 5 s, or
 * `timeoutMs`), returning the moment it is ready. These cases call the tools
 * straight after navigation, with no wait_for_state, and check the page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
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

const call = (tool, args) => mcp.call(tool, args);
const events = async () => JSON.parse(await stack.pageEval('slow.html', 'JSON.stringify(window.__events)'));
const open = async (query = '') => {
  const r = await call('browser_navigate', { url: `${base}/slow.html${query}` });
  assert.equal(r.ok, true, r.summary);
};

e2e('a form rendered after 1.4 s is filled and submitted with no wait call', async () => {
  await open('?manualProfile');
  // Navigation and browser startup must not consume the target wait under test.
  await stack.pageEval('slow.html', 'window.loadProfile(); true');
  const fill = await call('field_fill', { target: { label: 'Display name' }, value: 'Slow Sam' });
  assert.equal(fill.ok, true, fill.summary);
  assert.ok(fill.evidence.waitedForTargetMs > 500, `waited ${fill.evidence.waitedForTargetMs} ms`);
  const save = await call('element_click', { target: { name: 'Save profile' } });
  assert.equal(save.ok, true, save.summary);
  assert.equal(save.evidence.waitedForTargetMs, undefined, 'already there: no wait');
  assert.equal(await stack.pageEval('slow.html', `document.getElementById('display-name').value`), 'Slow Sam');
  assert.deepEqual(await events(), ['save-profile']);
});

e2e('a button disabled for 1 s and one under a loading overlay are clicked once they are usable', async () => {
  await open();
  const cont = await call('element_click', { target: { name: 'Continue' } });
  assert.equal(cont.ok, true, cont.summary);
  assert.ok(cont.evidence.waitedForTargetMs > 300);
  const next = await call('element_click', { target: { name: 'Next step' } });
  assert.equal(next.ok, true, next.summary);
  assert.deepEqual(await events(), ['continue', 'next'], 'each clicked exactly once');
});

e2e('options that arrive late are waited for', async () => {
  await open();
  const r = await call('select_option', { target: { label: 'Country' }, option: { label: 'Portugal' } });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.waitedForTargetMs > 300);
  assert.equal(await stack.pageEval('slow.html', `document.getElementById('country').value`), 'pt');
});

/** Let the page's own load-time changes finish, so they are not mistaken for a click's effect. */
async function openSettled() {
  await open();
  const ready = await call('wait_for_state', { target: { name: 'Save profile' }, timeoutMs: 8000 });
  assert.equal(ready.ok, true, ready.summary);
}

e2e('a slow effect: the default window reports "no change yet"; timeoutMs watches longer and sees it', async () => {
  await openSettled();
  const quick = await call('element_click', { target: { name: 'Load results' } });
  assert.equal(quick.ok, true);
  assert.equal(quick.evidence.noObservableChange, true, 'nothing visible within the default 1.5 s');

  await openSettled();
  const patient = await call('element_click', { target: { name: 'Load results' }, timeoutMs: 6000 });
  assert.equal(patient.ok, true, patient.summary);
  assert.equal(patient.evidence.domChanged, true);
  assert.ok(patient.evidence.elapsedMs < 5500, `returned at ${patient.evidence.elapsedMs} ms, as soon as it changed`);
  assert.deepEqual(await events(), ['load-results', 'results-shown']);
});

e2e('something that never comes fails clearly, within the bound', async () => {
  await open();
  let started = Date.now();
  const missing = await call('element_click', { target: { name: 'Delete everything' } });
  let took = Date.now() - started;
  assert.equal(missing.error.code, 'TARGET_NOT_FOUND');
  assert.match(missing.summary, /waited \d+ ms/);
  assert.ok(took >= 4500 && took < 7000, `default bound ~5 s, took ${took} ms`);

  started = Date.now();
  const fast = await call('field_fill', { target: { label: 'Never here' }, value: 'x', timeoutMs: 400 });
  took = Date.now() - started;
  assert.equal(fast.error.code, 'TARGET_NOT_FOUND');
  assert.ok(took < 1500, `timeoutMs: 400 failed after ${took} ms`);
  assert.deepEqual(await events(), [], 'nothing was clicked');
});

e2e('ambiguity is never waited on: it is answered at once', async () => {
  await call('browser_navigate', { url: `${base}/ambiguous.html` });
  const started = Date.now();
  const r = await call('element_click', { target: { name: 'Continue' } });
  assert.equal(r.error.code, 'TARGET_AMBIGUOUS');
  assert.ok(Date.now() - started < 1000);
});
