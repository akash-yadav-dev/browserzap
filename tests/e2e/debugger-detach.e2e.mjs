/**
 * Chrome's "BrowserZap started debugging this browser" bar goes away (D-35).
 *
 *   npm run build && npm run test:e2e
 *
 * The bar is shown while chrome.debugger is attached to a tab. Before 0.5.0
 * nothing detached it: it stayed after the agent ended, while the person typed
 * a password, and on every tab the agent had ever clicked in. The bar itself
 * is not drawn headless; these tests check the attachment it stands for.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep, EFFECTIVE_LIMITS, E2E_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { });
    await fn(t);
  });
}

async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

/** Whether chrome.debugger is attached to the page whose URL contains `marker`. */
const attached = (marker) => stack.panelEval(
  `chrome.debugger.getTargets().then((ts) => ts.some((t) => t.type === 'page' && t.url.includes(${JSON.stringify(marker)}) && t.attached))`,
);

e2e('the agent ends its session: the debugger lets go of its tab', async () => {
  const mcp = await connect();
  try {
    const r = await mcp.call('browser_navigate', { url: `${base}/index.html?detach=end` });
    assert.equal(r.ok, true, r.summary);
    assert.equal(await attached('detach=end'), true, 'navigation attaches the debugger');
  } finally {
    await mcp.stop();
  }
  await until(async () => !(await attached('detach=end')), { what: 'the debugger to detach after the session ended' });
});

e2e('the person is handed the tab: no debugging bar while they work', async () => {
  const mcp = await connect();
  try {
    const r = await mcp.call('browser_navigate', { url: `${base}/index.html?detach=handoff` });
    assert.equal(r.ok, true, r.summary);
    assert.equal(await attached('detach=handoff'), true);
    const pause = await mcp.call('task_pause', { message: 'Please check this page.' });
    assert.equal(pause.ok, true, pause.summary);
    await until(async () => !(await attached('detach=handoff')), { what: 'the debugger to detach during the hand-off' });
  } finally {
    await mcp.stop();
  }
});

e2e('a tab the agent stopped using is let go of after DEBUGGER_IDLE_MS, and attached again on the next action', async () => {
  const mcp = await connect();
  try {
    const r = await mcp.call('browser_navigate', { url: `${base}/index.html?detach=idle` });
    assert.equal(r.ok, true, r.summary);
    assert.equal(await attached('detach=idle'), true);
    const started = Date.now();
    await until(async () => !(await attached('detach=idle')), {
      timeout: EFFECTIVE_LIMITS.DEBUGGER_IDLE_MS + 15000, interval: 1000, what: 'the idle detach',
    });
    assert.ok(Date.now() - started >= EFFECTIVE_LIMITS.DEBUGGER_IDLE_MS - 5000, 'not before the idle time');
    const again = await mcp.call('browser_navigate', { url: `${base}/index.html?detach=idle&again=1` });
    assert.equal(again.ok, true, again.summary);
    assert.equal(await attached('again=1'), true, 'the next action attaches again');
  } finally {
    await mcp.stop();
  }
});

// ─── Console capture survives an idle detach (A11, 0.9.3) ───────────────────────

{
async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

e2e('A11: page_console still captures after the debugger was let go of and attached again', async (t) => {
  if (!E2E_LIMITS) {
    t.skip('needs the E2E build: the production idle detach is 300 s (DEBUGGER_IDLE_MS)');
    return;
  }
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/console.html?t1=console');
    const first = await mcp.call('page_console', {});
    assert.equal(first.ok, true, first.summary);
    assert.ok(first.entries.some((e) => e.text.includes('t1-marker-on-load')), 'messages from before the first call are replayed');
    assert.equal((await mcp.call('element_click', { target: { name: 'Write a log line' } })).ok, true);
    await until(async () => (await mcp.call('page_console', { contains: 't1-marker-click-1' })).entries.length === 1, { what: 'click 1 logged' });
    // Let the debugger go (D-35 idle detach), then act again: the action attaches again.
    await sleep(EFFECTIVE_LIMITS.DEBUGGER_IDLE_MS + 2000);
    assert.equal((await mcp.call('element_click', { target: { name: 'Write a log line' } })).ok, true);
    const after = await until(async () => {
      const r = await mcp.call('page_console', { contains: 't1-marker-click-2' });
      return r.entries.length === 1 ? r : null;
    }, { what: 'click 2 captured after the reattach', timeout: 6000 });
    assert.equal(after.ok, true);
  } finally {
    await mcp.stop();
  }
});
}
