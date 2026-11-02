/**
 * Many open tabs (ROADMAP 0.5.3, B7). Other tools attach to every tab and can
 * hang Chrome when the person has dozens open (Chrome DevTools MCP, open issue,
 * 14 👍). BrowserZap attaches only to tabs a session acts on, so 50 tabs that
 * the agent never touches must not slow it down or be touched by it.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

const OTHER_TABS = 50;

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

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return JSON.parse(response.result.content.at(-1).text);
}

test(`${OTHER_TABS} open tabs the agent never touches do not slow it down, and stay untouched`, async (t) => {
  if (skipReason) {
    t.skip(skipReason);
    return;
  }
  attachFailureBundle(t, () => stack);
  // The person's own tabs, opened before the agent starts.
  await stack.panelEval(`Promise.all(Array.from({ length: ${OTHER_TABS} }, (_, i) =>
    chrome.tabs.create({ url: ${JSON.stringify(`${base}/about.html`)} + '?mine=' + i, active: false })))`);
  await until(async () => (await stack.panelEval(`chrome.tabs.query({ url: '*://*/about.html*' }).then((t) => t.filter((x) => x.status === 'complete').length)`)) >= OTHER_TABS,
    { what: `${OTHER_TABS} tabs loaded`, timeout: 60_000 });

  const started = Date.now();
  const nav = await call('browser_navigate', { url: `${base}/form.html` });
  assert.equal(nav.ok, true, nav.summary);
  const fill = await call('field_fill', { target: { label: 'Full name' }, value: 'Many Tabs' });
  assert.equal(fill.ok, true, fill.summary);
  const inspect = await call('page_inspect', {});
  assert.equal(inspect.ok, true, inspect.summary);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 15_000, `navigate + fill + inspect took ${elapsed} ms with ${OTHER_TABS} other tabs open`);

  // The session sees only its own tab; the person's tabs are not in its group.
  const tabs = await call('browser_list_tabs', {});
  assert.equal(tabs.ok, true);
  assert.equal(tabs.tabs.length, 1, 'the session lists its own tab only');

  // None of the person's tabs was grouped, moved or navigated.
  const mine = await stack.panelEval(`chrome.tabs.query({ url: '*://*/about.html*' }).then((t) => t.map((x) => ({ url: x.url, group: x.groupId })))`);
  assert.equal(mine.length, OTHER_TABS);
  assert.ok(mine.every((tab) => tab.group === -1), 'no person tab was put in the BrowserZap group');

  // Chrome stays responsive: a fresh page in one of the person's tabs still answers at once.
  assert.equal(await stack.pageEval('mine=49', 'document.readyState'), 'complete');
});
