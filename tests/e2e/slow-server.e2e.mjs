/**
 * Slow servers in real Chromium (audit AU-31; fixtures/site/slow-server.html, busy.html).
 *
 *   npm run build && npm run test:e2e
 *
 * The delays come from the fixture server (a slow first byte, an API that
 * answers after 50 s, a request that never finishes, an error status) or from
 * a page that blocks its own main thread. Before audit phase 2, each of these
 * failed: waits were capped at 20 s, every call at 45 s, navigation waited for
 * every subresource, error pages counted as success and a busy page failed
 * like a frozen one.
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

e2e('a server that answers after 3 s: navigation succeeds and reports the wait for the first byte', async () => {
  const r = await call('browser_navigate', { url: `${base}/__slow/3000/slow-server.html` });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.evidence.loaded, 'full');
  assert.equal(r.evidence.httpStatus, 200);
  assert.ok(r.evidence.ttfbMs >= 2500, `ttfbMs ${r.evidence.ttfbMs}`);
});

e2e('a server slower than timeoutMs: a clear TIMEOUT at the budget, never a hang', async () => {
  const started = Date.now();
  const r = await call('browser_navigate', { url: `${base}/__slow/60000/slow-server.html`, timeoutMs: 3000 });
  const took = Date.now() - started;
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'TIMEOUT');
  assert.match(r.summary, /did not answer|did not finish loading/);
  assert.ok(took < 10_000, `returned after ${took} ms`);
});

e2e('a request that never finishes does not fail navigation: the page is usable at DOMContentLoaded', async () => {
  const r = await call('browser_navigate', { url: `${base}/slow-server.html?hang=1` });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.evidence.loaded, 'dom', 'load never fired, the DOM was ready');
  const click = await call('element_click', { target: { name: 'Ready button' } });
  assert.equal(click.ok, true, click.summary);
});

e2e('HTTP error pages are NAVIGATION_FAILED with the status, not a successful navigation', async () => {
  const unavailable = await call('browser_navigate', { url: `${base}/__status/503` });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.error.code, 'NAVIGATION_FAILED');
  assert.equal(unavailable.evidence.httpStatus, 503);
  assert.equal(unavailable.evidence.retryable, true);
  const missing = await call('browser_navigate', { url: `${base}/__status/404` });
  assert.equal(missing.error.code, 'NAVIGATION_FAILED');
  assert.equal(missing.evidence.httpStatus, 404);
  assert.equal(missing.evidence.retryable, false);
});

e2e('data from an API that takes 50 s is waited for when the call allows it (old caps: 20 s wait, 45 s call)', async () => {
  const nav = await call('browser_navigate', { url: `${base}/slow-server.html?api=50000` });
  assert.equal(nav.ok, true, nav.summary);
  // This test client waits up to 150 s. Real MCP clients often give up at 60 s unless the server
  // reports progress (audit AU-04, phase 3).
  const started = Date.now();
  const r = await mcp.call('element_click', { target: { name: 'Open order' }, timeoutMs: 70_000 }, { timeoutMs: 150_000 });
  assert.equal(r.ok, true, r.summary);
  // Beyond both old caps: the target wait outlived 20 s, the whole call outlived 45 s. The wait itself
  // is 50 s minus the settle before the click (≤ 5 s), so it lands near 45 s and must not be held to that.
  assert.ok(r.evidence.waitedForTargetMs >= 40_000, `waited ${r.evidence.waitedForTargetMs} ms`);
  assert.ok(Date.now() - started >= 45_000, `the call took ${Date.now() - started} ms`);
  assert.equal(r.evidence.likelyCause, 'server_slow', 'the wait is explained');
  assert.match(r.evidence.slowestRequest.url, /__slow\/50000\/api-orders\.json$/);
  // timeoutMs is the click's whole budget: the 20 s left after finding the target, not another 70 s (AU-32).
  assert.ok(Date.now() - started < 85_000, `took ${Date.now() - started} ms`);
  assert.deepEqual(JSON.parse(await stack.pageEval('slow-server.html', 'JSON.stringify(window.__events)')), ['open-order']);
});

e2e('a page whose main thread is blocked for 12 s is waited on, not failed as frozen', async () => {
  const nav = await call('browser_navigate', { url: `${base}/busy.html?freeze=12000` });
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('field_fill', { target: { label: 'Late name' }, value: 'Patient Pat', timeoutMs: 30_000 });
  assert.equal(r.ok, true, r.summary);
  assert.equal(await stack.pageEval('busy.html', `document.getElementById('late').value`), 'Patient Pat');
});

e2e('a target held up by a slow API: the failure names the request it is waiting for (AU-12)', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/slow-server.html?api=30000` })).ok, true);
  const r = await call('element_click', { target: { name: 'Open order' }, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'TARGET_NOT_FOUND');
  assert.equal(r.evidence.likelyCause, 'server_slow');
  assert.match(r.evidence.slowestRequest.url, /api-orders\.json$/);
  assert.equal(r.evidence.slowestRequest.url.includes('?'), false, 'no query string');
  assert.match(r.summary, /server is slow \(still waiting for .*api-orders\.json/);
});

e2e('a target that is not on an idle page: likelyCause not_on_page', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/slow-server.html` })).ok, true);
  const r = await call('element_click', { target: { name: 'No such button' }, timeoutMs: 2000 });
  assert.equal(r.error.code, 'TARGET_NOT_FOUND');
  assert.equal(r.evidence.likelyCause, 'not_on_page');
  assert.equal(r.evidence.pendingRequests, 0);
});

e2e('a live ticker does not hide that a click did nothing, and the click is not slowed by it (AU-10)', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/slow-server.html?ticker=1` })).ok, true);
  // Telling a ticker from an effect needs the page watched for a moment first (an agent looks with
  // page_inspect before it clicks). In this background tab Chrome slows the ticker to once a second.
  assert.equal((await call('page_inspect', {})).ok, true);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const started = Date.now();
  const r = await call('element_click', { target: { name: 'Ready button' } });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.evidence.noObservableChange, true, 'the ticker is not the click\'s effect');
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});

e2e('a counter pressed again and again is a change every time, quickly or after a pause', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/slow-server.html` })).ok, true);
  for (const [n, pauseMs] of [[1, 0], [2, 0], [3, 0], [4, 2500], [5, 0]]) {
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const r = await call('element_click', { target: { name: 'Add one' } });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.noObservableChange, undefined, `press ${n}: ${r.summary}`);
  }
  assert.equal(await stack.pageEval('slow-server.html', `document.querySelector('output').textContent`), '5');
});
