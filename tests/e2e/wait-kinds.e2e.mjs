/**
 * The resolver engine's wait kinds, in real Chromium (0.6.0).
 *
 *   npm run build && npm run test:e2e
 *
 * Every kind waits on evidence, not on a sleep: a spinner going away, a target
 * becoming usable, a request answering, the page going quiet — including a page
 * that polls forever. The page is checked independently after each result.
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
const open = (page) => call('browser_navigate', { url: `${base}/${page}` });

e2e('networkQuiet: a page that polls forever is not "busy", and the wait still ends', async () => {
  const nav = await open('polling-dashboard.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { networkQuiet: true, timeoutMs: 8000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs < 6000, `took ${r.evidence.elapsedMs} ms`);
});

e2e('networkQuiet: one slow request is waited for, not abandoned after STALL_MS', async () => {
  const nav = await open('slow-row.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { networkQuiet: true, timeoutMs: 12000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 5000, `returned at ${r.evidence.elapsedMs} ms, with the request still in flight`);
  assert.equal(r.evidence.stalled, undefined);
});

e2e('indicatorGone: waits until the spinner is gone', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { indicatorGone: true, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 500, `returned at ${r.evidence.elapsedMs} ms, before the spinner went away`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('spinner') === null`), true);
});

e2e('actionable: waits until a disabled button is enabled', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { actionable: { name: 'Late enabled' }, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 800, `returned at ${r.evidence.elapsedMs} ms, before the button was usable`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('late').disabled`), false);
});

e2e('actionable: waits until a covered button is uncovered', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { actionable: { name: 'Covered action' }, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 500, `returned at ${r.evidence.elapsedMs} ms, while still covered`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('cover').classList.contains('hidden')`), true);
});

e2e('requestDone: a request that answered 2xx satisfies the wait', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const click = await call('element_click', { target: { name: 'Load row' } });
  assert.equal(click.ok, true, click.summary);
  const r = await call('wait_for_state', { requestDone: { method: 'GET', pathContains: 'api-orders' }, timeoutMs: 5000 });
  assert.equal(r.ok, true, r.summary);
  // The request has answered; the page's own handler runs a moment later.
  const state = await until(async () => {
    const text = await stack.pageEval('wait-kinds.html', `document.getElementById('state').textContent`);
    return /^loaded /.test(text) ? text : null;
  }, { what: 'the page to show the loaded rows' });
  assert.match(state, /^loaded /);
});

e2e('requestDone: a 500 answers at once with the status, instead of waiting', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const click = await call('element_click', { target: { name: 'Load failing' } });
  assert.equal(click.ok, true, click.summary);
  const started = Date.now();
  const r = await call('wait_for_state', { requestDone: { pathContains: '/__status/500' }, timeoutMs: 5000 });
  assert.equal(r.ok, false, r.summary);
  assert.equal(r.error.code, 'POSTCONDITION_NOT_MET');
  assert.equal(r.evidence.requestStatus, 500);
  assert.ok(Date.now() - started < 3000, 'a failed request is not waited on');
});

e2e('the original kinds still work', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { text: 'Wait kinds', timeoutMs: 3000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs < 1000, `already there, but took ${r.evidence.elapsedMs} ms`);
});
