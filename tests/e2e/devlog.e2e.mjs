/**
 * page_console and page_network in real Chromium: what a page logged and
 * requested reaches the agent, filtered and bounded, with no headers or bodies.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let mcp;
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
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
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

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return JSON.parse(response.result.content.at(-1).text);
}

e2e('page_network: the page\'s requests with status, failures filtered, query kept only for its own origin', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/devlog.html` })).ok, true);
  await until(async () => (await call('page_network', { types: ['Fetch'] })).total >= 3, { what: 'three fetches recorded' });

  const all = await call('page_network', {});
  assert.equal(all.ok, true);
  const doc = all.requests.find((r) => r.type === 'Document');
  assert.ok(doc, 'the document request is recorded');
  assert.equal(doc.status, 200);
  assert.equal(doc.method, 'GET');

  const failed = await call('page_network', { failedOnly: true, types: ['Fetch'] });
  const statuses = failed.requests.map((r) => r.status).sort();
  assert.deepEqual(statuses, [404, 500]);
  const missing = failed.requests.find((r) => r.status === 404);
  assert.match(missing.url, /\/__status\/404\?reason=missing$/, 'same-origin query string kept');
  assert.equal(typeof missing.durationMs, 'number');
  assert.ok(!('headers' in missing) && !('body' in missing));
  assert.match(failed.summary, /2 request\(s\); 2 failed or 4xx\/5xx/);

  const filtered = await call('page_network', { urlContains: '/__health' });
  assert.equal(filtered.requests.length, 1);
  assert.equal(filtered.requests[0].status, 200);

  const cleared = await call('page_network', { clear: true, limit: 1 });
  assert.equal(cleared.requests.length, 1);
  assert.ok(cleared.total >= 4);
  assert.equal((await call('page_network', {})).total, 0, 'clear empties the buffer');
});

e2e('page_console: logs, warnings, errors and uncaught exceptions, replayed from before the first call', async () => {
  // The page logged on load, before anyone asked: the first call replays it.
  const first = await call('page_console', {});
  assert.equal(first.ok, true);
  assert.equal(first.evidence.captureStarted, true);
  const texts = first.entries.map((e) => `${e.level}:${e.source}:${e.text}`);
  assert.ok(texts.some((t) => t === 'log:console:fixture loaded 42'), texts.join('\n'));
  assert.ok(texts.some((t) => t === 'warning:console:deprecated widget used'));
  assert.ok(texts.some((t) => t === 'error:console:could not render chart: data is undefined'));
  assert.ok(texts.some((t) => /^error:exception:.*boom from a timer/.test(t)), 'uncaught exception');
  assert.ok(first.untrusted, 'page text is labelled untrusted');

  const errors = await call('page_console', { level: 'error' });
  assert.ok(errors.entries.every((e) => e.level === 'error'));
  assert.ok(errors.entries.some((e) => e.source === 'browser' && /404|500/.test(e.text)), 'the browser reports the failed loads');

  const warnings = await call('page_console', { level: 'warning', contains: 'deprecated' });
  assert.equal(warnings.entries.length, 1);

  // New messages after a click arrive too.
  await call('element_click', { target: { role: 'button', name: 'Reload data' } });
  await until(async () => (await call('page_console', { level: 'error' })).total > errors.total, { what: 'new failed-load messages' });
  assert.equal((await call('page_console', {})).evidence.captureStarted, false, 'capture stays on');
});
