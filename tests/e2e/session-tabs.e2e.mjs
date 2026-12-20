/**
 * Session tabs: one main tab, short-lived helpers, nothing left behind (D-36, D-38).
 *
 *   npm run build && npm run test:e2e
 *
 * Before 0.5.0 every tab an agent opened stayed open after it ended, a side
 * trip's tab was never closed (there was no tool to close one), and tabs the
 * site opened were not tracked. The person found a pile of tabs after every
 * conversation.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep, EFFECTIVE_LIMITS } from './harness.mjs';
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

/** How many open tabs have `marker` in their URL. */
const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);

/** Agent sessions still registered (the built-in panel runner is always there). */
const agentSessionCount = () => stack.panelEval(
  `chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => s.sessions.filter((x) => x.name !== 'BrowserZap workflows').length)`,
);

/** The "agent finished" note, read inside its closed shadow root (K-10). */
const finishedNote = (fragment) => stack.overlays(fragment, ({ tree }) => {
  let found = null;
  const walk = (node) => {
    if (found) return;
    if (node.nodeType === 1 && Object.hasOwn(node.attrs, 'data-browserzap-note')) { found = node; return; }
    for (const child of node.children) walk(child);
  };
  walk(tree);
  if (!found) return null;
  const text = (function collect(node) {
    if (node.nodeType === 3) return node.value;
    return node.children.map(collect).join(' ');
  })(found).replace(/\s+/g, ' ').trim();
  return text;
});

e2e('a helper tab: opened for a side trip, closed with browser_close_tab, and the agent is back on the main tab', async () => {
  const mcp = await connect();
  try {
    const nav = await mcp.call('browser_navigate', { url: `${base}/index.html?st=main1` });
    assert.equal(nav.ok, true, nav.summary);

    const helper = await mcp.call('browser_new_tab', { url: `${base}/about.html?st=helper1` });
    assert.equal(helper.ok, true, helper.summary);
    assert.equal(helper.role, 'helper');

    const list = await mcp.call('browser_list_tabs', {});
    const roles = Object.fromEntries(list.tabs.map((t) => [t.url.includes('main1') ? 'main' : 'other', t.role]));
    assert.deepEqual(roles, { main: 'main', other: 'helper' });
    const mainId = list.tabs.find((t) => t.role === 'main').id;

    const closed = await mcp.call('browser_close_tab', {});
    assert.equal(closed.ok, true, closed.summary);
    assert.match(closed.summary, /Back on the main tab/);
    await until(async () => (await tabsWith('st=helper1')) === 0, { what: 'the helper tab to close' });

    // The next call works on the main tab: no "the session tab changed" refusal.
    const inspect = await mcp.call('page_inspect', {});
    assert.equal(inspect.ok, true, inspect.summary);
    assert.match(inspect.page.url, /st=main1/);

    // Closing the main tab no longer refuses: it finishes the task (perf wave 1, owner decision 2026-12-09 in
    // artifacts/perf-wave1/PLAN.md, "FINAL owner decision"). Updated by T1b as an intended change.
    const finished = await mcp.call('browser_close_tab', { tabId: mainId });
    assert.equal(finished.ok, true, finished.summary);
    assert.equal(finished.finished, true);
    assert.equal(finished.closed, 1, finished.summary);
  } finally {
    await mcp.stop();
  }
  await until(async () => (await tabsWith('st=main1')) === 0, { what: 'the main tab to close when the agent ended' });
});

e2e('at 5 tabs a new helper closes the least recently used one; the main tab always stays', async () => {
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=main2` })).ok, true);
    for (let i = 1; i <= EFFECTIVE_LIMITS.MAX_SESSION_TABS - 1; i++) {
      const r = await mcp.call('browser_new_tab', { url: `${base}/about.html?st=h2-${i}` });
      assert.equal(r.ok, true, r.summary);
    }
    const sixth = await mcp.call('browser_new_tab', { url: `${base}/about.html?st=h2-new` });
    assert.equal(sixth.ok, true, sixth.summary);
    assert.match(sixth.summary, /Closed 1 unused helper tab/);
    await until(async () => (await tabsWith('st=h2-1')) === 0, { what: 'the oldest helper to close' });
    assert.equal(await tabsWith('st=main2'), 1, 'the main tab stays');
    const list = await mcp.call('browser_list_tabs', {});
    assert.equal(list.tabs.length, EFFECTIVE_LIMITS.MAX_SESSION_TABS);
  } finally {
    await mcp.stop();
  }
  await until(async () => (await tabsWith('st=h2-') + await tabsWith('st=main2')) === 0, {
    what: 'every tab of the session to close when the agent ended',
  });
});

e2e('a tab the site opens from the session\'s tab is a helper the agent can close', async () => {
  const mcp = await connect();
  try {
    const nav = await mcp.call('browser_navigate', { url: `${base}/opens-tab.html?st=main3` });
    assert.equal(nav.ok, true, nav.summary);
    // A trusted click needs the tab on screen (a background tab gets an in-page click, which Chrome's popup rule blocks).
    const list0 = await mcp.call('browser_list_tabs', {});
    await mcp.call('browser_switch_tab', { tabId: list0.tabs[0].id });
    const click = await mcp.call('element_click', { target: { role: 'link', name: 'Open the about page in a new tab' } });
    assert.equal(click.ok, true, click.summary);
    await until(async () => (await tabsWith('from=opens-tab')) === 1, { what: 'the site to open its tab' });

    const list = await mcp.call('browser_list_tabs', {});
    const popup = list.tabs.find((t) => t.url.includes('from=opens-tab'));
    assert.ok(popup, 'the tab the site opened is listed in the session');
    assert.equal(popup.role, 'helper');
    const closed = await mcp.call('browser_close_tab', { tabId: popup.id });
    assert.equal(closed.ok, true, closed.summary);
    await until(async () => (await tabsWith('from=opens-tab')) === 0, { what: 'the site\'s tab to close' });
  } finally {
    await mcp.stop();
  }
});

e2e('a dropped connection: the tabs wait SESSION_GRACE_MS for the agent, then close', async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=drop` })).ok, true);
  // No goodbye: the process is killed, as when a client crashes or a remote session is lost.
  mcp.child.kill();
  // Halfway through the grace period (30 s in production, 2 s in the E2E build).
  await sleep(Math.min(5000, EFFECTIVE_LIMITS.SESSION_GRACE_MS / 2));
  assert.equal(await tabsWith('st=drop'), 1, 'kept during the grace period');
  await until(async () => (await tabsWith('st=drop')) === 0, {
    timeout: EFFECTIVE_LIMITS.SESSION_GRACE_MS + 15000, interval: 1000, what: 'the tabs to close after the grace period',
  });
});

e2e('a bridge restart within the grace period: the same session keeps its tab', async () => {
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=restart` })).ok, true);
    await stack.restartBridge();
    await until(() => mcp.stderr().split('session_registered').length > 2, { timeout: 20000, what: 'the MCP server to reconnect' });
    await sleep(EFFECTIVE_LIMITS.SESSION_GRACE_MS + 5000);
    assert.equal(await tabsWith('st=restart'), 1, 'the tab outlived the grace period because the session came back');
    const inspect = await until(async () => {
      const r = await mcp.call('page_inspect', {});
      return r.ok ? r : null;
    }, { timeout: 20000, what: 'the session to act again' });
    assert.match(inspect.page.url, /st=restart/);
  } finally {
    await mcp.stop();
  }
  await until(async () => (await tabsWith('st=restart')) === 0, { what: 'the tab to close when the agent ended' });
});

e2e('after a task (no action for TAB_TRIM_IDLE_MS) a session keeps at most 3 tabs, and says so once', async () => {
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=main6` })).ok, true);
    for (let i = 1; i <= 4; i++) {
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/about.html?st=h6-${i}` })).ok, true);
    }
    await mcp.call('browser_close_tab', {}); // back on main; 4 tabs: main + h6-1..h6-3
    // Counted from the side panel: an agent call would count as activity and restart the idle countdown.
    await until(async () => (await tabsWith('st=main6')) + (await tabsWith('st=h6-')) === EFFECTIVE_LIMITS.MAX_IDLE_TABS, {
      timeout: EFFECTIVE_LIMITS.TAB_TRIM_IDLE_MS + 30000, interval: 5000, what: 'the idle trim',
    });
    assert.equal(await tabsWith('st=main6'), 1, 'the main tab stays');
    assert.equal(await tabsWith('st=h6-1'), 0, 'the least recently used helper went first');
    const next = await mcp.call('page_inspect', {});
    assert.match(next.summary, /Closed 1 helper tab\(s\) you had not used/);
  } finally {
    await mcp.stop();
  }
});

e2e('K-7: the tab on screen closes with the rest — the group is the contract', async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=onscreen` })).ok, true);
  const list = await mcp.call('browser_list_tabs', {});
  const tab = list.tabs[0];
  assert.equal((await mcp.call('browser_switch_tab', { tabId: tab.id })).ok, true);
  await until(() => stack.panelEval(`chrome.tabs.get(${tab.id}).then((t) => t.active === true)`), {
    what: 'the session tab on screen',
  });
  // Before 0.6.1 the active tab of the focused window was kept and ungrouped at
  // session end, so every run left a duplicate tab behind (the owner saw a pile).
  await mcp.stop();
  await until(async () => (await tabsWith('st=onscreen')) === 0, {
    what: 'the tab on screen to close when the agent ended',
  });
});

e2e('K-7/K-10: a tab the person dragged out of the group stays, and says the agent finished', async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=keep1` })).ok, true);
  const list = await mcp.call('browser_list_tabs', {});
  const tab = list.tabs[0];
  assert.equal((await mcp.call('browser_switch_tab', { tabId: tab.id })).ok, true);
  // Taking it out of the group is what dragging it out means: it is the person's.
  await stack.panelEval(`chrome.tabs.ungroup(${tab.id})`);
  await mcp.stop();
  const note = await until(() => finishedNote('st=keep1'), { what: 'the "agent finished" note' });
  assert.match(note, /agent finished/i);
  assert.match(note, /this tab is yours/i);
  assert.equal(await tabsWith('st=keep1'), 1, 'a tab the person took is never closed');
  await stack.closePage('st=keep1');
});

e2e("closing the side panel on an agent-owned tab changes nothing (rule c)", async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=panel1` })).ok, true);
  const tab = (await mcp.call('browser_list_tabs', {})).tabs[0];
  await stack.panelEval(`chrome.tabs.update(${tab.id}, { active: true })`);
  const groupOf = () => stack.panelEval(`chrome.tabs.get(${tab.id}).then((t) => t.groupId)`);
  assert.notEqual(await groupOf(), -1, "the agent's tab starts in its group");

  // The tab's own panel (sidepanel.html?tab=<id>, as panel-scope.ts opens it), then closed while the tab is in front.
  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tab.id}'), active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${panelTab}).then((t) => t.status)`)) === 'complete', { what: 'the tab panel to load' });
  await stack.panelEval(`chrome.tabs.update(${tab.id}, { active: true }).then(() => chrome.tabs.remove(${panelTab}))`);

  // The panel is the person's tool; opening or closing it does not take an agent-owned tab away (D-0.8-11 (c)).
  await sleep(1500);
  assert.notEqual(await groupOf(), -1, "an agent-owned tab keeps its group when the panel closes");
  const next = await mcp.call('page_inspect', {});
  assert.equal(next.ok, true, 'the agent keeps acting on its own tab');
  assert.match(next.page.url, /st=panel1/);

  await mcp.stop();
  await until(async () => (await agentSessionCount()) === 0, { what: 'the session to end' });
  assert.equal(await tabsWith('st=panel1'), 0, 'an agent-owned tab closes when the session ends');
});

e2e("a tab the person shares is the agent's next tab instead of a new one, and it stays when the session ends", async () => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?st=share1`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);

  const tabCount = () => stack.panelEval(`chrome.tabs.query({}).then((ts) => ts.length)`);
  const before = await tabCount();
  // chat_reply is internal (0.8): this agent turns the experiment on.
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_EXPERIMENTAL: 'chat' } });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  const seen = await mcp.call('page_inspect', {});
  assert.equal(seen.ok, true, seen.summary);
  assert.match(seen.page.url, /st=share1/, 'the agent works in the shared tab');
  assert.equal(await tabCount(), before, 'no new tab was opened');
  assert.notEqual(await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`), -1, 'it joins the session group while the agent works');

  // The agent can also speak in the panel's chat.
  const said = await mcp.call('chat_reply', { message: 'pong' });
  assert.equal(said.ok, true, said.summary);
  await until(() => stack.panelEval(`document.getElementById('action-log').innerText.includes('pong')`), { what: 'the reply in the chat' });

  await mcp.stop();
  await until(async () => (await agentSessionCount()) === 0, { what: 'the session to end' });
  assert.equal(await tabsWith('st=share1'), 1, "a shared tab is the person's: kept when the session ends");
  await stack.closePage('st=share1');
});

e2e("a zoom the agent set is undone when the session ends, even after BrowserZap's service worker restarted", async () => {
  // The person's own tab, shared with the agent, so it is kept when the session ends.
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?st=zoomkept`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const zoomOf = () => stack.panelEval(`chrome.tabs.getZoom(${tabId})`);

  const mcp = await connect();
  try {
    const zoomed = await mcp.call('page_viewport', { zoom: 1.5 });
    assert.equal(zoomed.ok, true, zoomed.summary);
    await until(async () => Math.abs((await zoomOf()) - 1.5) < 0.01, { what: 'the agent zoom' });
    // Chrome suspends an idle worker: every in-memory record of that zoom is gone.
    await stack.suspendServiceWorker();
    await until(() => stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => !!s && s.sessions.some((x) => x.name !== 'BrowserZap workflows'))`), {
      timeout: 20000, what: 'the agent session to come back',
    });
  } finally {
    await mcp.stop();
  }
  await until(async () => (await agentSessionCount()) === 0, { what: 'the session to end' });
  assert.equal(await tabsWith('st=zoomkept'), 1, 'the shared tab is kept');
  // Before 0.9.1 the reset found no record and left the person's tab at 150 %.
  await until(async () => Math.abs((await zoomOf()) - 1) < 0.01, { what: "the person's tab back at 100 %" });
  await stack.closePage('st=zoomkept');
});

e2e('sharing a tab with the one agent at work moves it there: told once, its own tab kept', async () => {
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=own1` })).ok, true);
    const ownTab = (await mcp.call('browser_list_tabs', {})).tabs[0].id;
    const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/about.html?st=share2`)}, active: false }).then((t) => t.id)`);
    // Loaded before it is shared: under production timers an unloaded tab was read with an empty url (flake, 0.8.0).
    await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: 'the tab to load' });
    const refused = await mcp.call('browser_switch_tab', { tabId });
    assert.equal(refused.error?.code, 'PERMISSION_REQUIRED', 'never a tab nobody shared');

    // (Opening this tab's panel would join it as a workspace: concurrent-agents.e2e.mjs. Here the
    // person shares it without a panel, so the one agent at work moves to it.)
    const reply = await stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'share_tab', tabId: ${tabId}, share: true })`);
    assert.equal(reply.moved, true, 'the only agent is moved to the shared tab');
    assert.notEqual(await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`), -1, 'the tab joined the agent group');
    // Told once, so it never acts somewhere it did not expect (D-21) …
    const told = await mcp.call('page_inspect', {});
    assert.equal(told.ok, false);
    assert.match(JSON.stringify(told), /gave you the tab/);
    // … then it works there, and its first tab is still its own.
    assert.match((await mcp.call('page_inspect', {})).page.url, /st=share2/);
    assert.ok((await mcp.call('browser_list_tabs', {})).tabs.some((t) => t.id === ownTab), 'its previous tab is still in the session');
  } finally {
    await mcp.stop();
  }
  await until(async () => (await agentSessionCount()) === 0, { what: 'the session to end' });
  assert.equal(await tabsWith('st=share2'), 1, 'the shared tab is kept');
  assert.equal(await tabsWith('st=own1'), 0, "the agent's own tab closes as before");
  await stack.closePage('st=share2');
});

e2e("after BrowserZap's service worker restarts, the same agent takes back its own tab and group: no duplicate tab", async () => {
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/index.html?st=reclaim` })).ok, true);
    const before = (await mcp.call('browser_list_tabs', {})).tabs;
    assert.equal(before.length, 1);
    const groupBefore = await stack.panelEval(`chrome.tabs.get(${before[0].id}).then((t) => t.groupId)`);

    // What an extension reload or Chrome's idle shutdown does to the background worker.
    await stack.suspendServiceWorker();
    await until(() => stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => !!s && s.sessions.some((x) => x.name !== 'BrowserZap workflows'))`), {
      timeout: 20000, what: 'the agent session to come back',
    });

    const after = await until(async () => {
      const r = await mcp.call('browser_list_tabs', {});
      return r.ok && r.tabs.length === 1 ? r.tabs : null;
    }, { timeout: 15000, what: 'the agent to see its tab again' });
    assert.equal(after[0].id, before[0].id, 'the same tab, not a new one');
    assert.equal(await stack.panelEval(`chrome.tabs.get(${after[0].id}).then((t) => t.groupId)`), groupBefore, 'the same group');
    const nav = await mcp.call('browser_navigate', { url: `${base}/about.html?st=reclaim2` });
    assert.equal(nav.ok, true, JSON.stringify(nav.error ?? nav.summary));
    assert.equal(await tabsWith('st=reclaim'), 1, 'navigating reused the tab instead of opening a duplicate');
  } finally {
    await mcp.stop();
  }
});

e2e('K-7: a hand-off the person was typing in is kept, not closed', async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/form.html?st=typed` })).ok, true);
  const refused = await mcp.call('field_fill', { target: { label: 'Password' }, value: 'never-typed' });
  assert.equal(refused.state, 'needs_user', refused.summary);
  await until(() => stack.tabActive('st=typed'), {
    what: 'the hand-off tab in front',
  });
  await until(() => stack.pageEval('st=typed', `document.querySelector('[data-browserzap-handoff]') !== null`), {
    what: 'the "Your turn" card',
  });
  // The person types; the session then ends without Done. Closing a page
  // someone is working in would lose it, so this one is kept and told so.
  await stack.userInput('st=typed', [{ type: 'typed-by-the-person' }]);
  await mcp.stop();
  const note = await until(() => finishedNote('st=typed'), { what: 'the "agent finished" note' });
  assert.match(note, /agent finished/i);
  assert.equal(await tabsWith('st=typed'), 1, 'the tab the person was typing in stays');
  assert.equal(await stack.pageEval('st=typed', `document.querySelectorAll('[data-browserzap-handoff]').length`), 0,
    'the agent is gone, so its prompt goes too');
  await stack.closePage('st=typed');
});

e2e('K-7: a hand-off nobody typed in closes with the rest', async () => {
  const mcp = await connect();
  assert.equal((await mcp.call('browser_navigate', { url: `${base}/captcha.html?st=idle-handoff` })).ok, true);
  const pause = await mcp.call('task_pause', { message: 'Please complete the verification on this page.' });
  assert.equal(pause.state, 'needs_user', pause.summary);
  await mcp.stop();
  await until(async () => (await tabsWith('st=idle-handoff')) === 0, {
    what: 'the untouched hand-off tab to close',
  });
});

// ─── Close-all on the current build (F7, 0.9.3) ─────────────────────────────────

{
async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

e2e('F7: on the current build close-all still finishes the task: main and helper closed', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?fix5=close');
    const helper = await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?fix5=helper` });
    assert.equal(helper.ok, true, helper.summary);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.finished ?? r.evidence?.finished, true, JSON.stringify(r));
    assert.equal(r.closed ?? r.evidence?.closed, 2, JSON.stringify(r));
    const after = await mcp.call('browser_list_tabs', {});
    assert.equal((after.tabs ?? []).length, 0, after.summary);
  } finally {
    await mcp.stop();
  }
});
}

// ─── Helper tabs from modified clicks, background screenshots and close-all (0.9.3) ───

{
async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

const tabOf = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => (x.url || x.pendingUrl || '').includes(${JSON.stringify(marker)})); return t ? { id: t.id, groupId: t.groupId, active: t.active } : null; })`,
);

e2e('A10/D-36: a ctrl-click and a middle click on a link open helper tabs; the agent stays on its main tab', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/variants.html?t1=newtab');
    const ctrl = await mcp.call('element_click', { target: { role: 'link', name: 'Helper page' }, modifiers: ['Control'] });
    assert.equal(ctrl.ok, true, ctrl.summary);
    assert.match(ctrl.page.url, /t1=newtab/, 'the main tab did not navigate');
    await until(async () => (await tabsWith('from=variants')) === 1, { what: 'the helper tab from ctrl-click' });
    const mid = await mcp.call('element_click', { target: { role: 'link', name: 'Helper page' }, button: 'middle' });
    assert.equal(mid.ok, true, mid.summary);
    await until(async () => (await tabsWith('from=variants')) === 2, { what: 'the helper tab from middle click' });
    const list = await mcp.call('browser_list_tabs', {});
    const helpers = list.tabs.filter((tb) => /from=variants/.test(tb.url));
    assert.equal(helpers.length, 2, JSON.stringify(list.tabs));
    assert.ok(helpers.every((tb) => tb.role === 'helper'), 'site-opened tabs are helpers (D-36)');
    const status = await mcp.call('page_inspect', {});
    assert.match(status.page.url, /t1=newtab/, 'the agent is still on its main tab');
    const done = await mcp.call('browser_close_tab', { all: true });
    assert.equal(done.ok, true, done.summary);
    await until(async () => (await tabsWith('from=variants')) === 0 && (await tabsWith('t1=newtab')) === 0, { what: 'all closed' });
  } finally {
    await mcp.stop();
  }
});

e2e('A14: a screenshot of a background session tab does not bring it to the front', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=shot');
    await stack.background('t1=shot');
    const r = await mcp.call('screenshot_capture', {});
    assert.equal(r.ok, true, r.summary);
    assert.equal(await stack.tabActive('t1=shot'), false, `the person's tab stayed in front (${r.summary})`);
    assert.doesNotMatch(r.summary, /front/i);
    const image = r._content.find((c) => c.type === 'image');
    assert.ok(image && image.data.length > 1000, 'an image came back');
  } finally {
    await mcp.stop();
  }
});

e2e('close-all: nothing open succeeds with zeros, and it is idempotent', async () => {
  const mcp = await connect();
  try {
    const empty = await mcp.call('browser_close_tab', { all: true });
    assert.equal(empty.ok, true, empty.summary);
    assert.equal(empty.finished, true);
    assert.equal(empty.closed, 0);
    await go(mcp, 'bench2/click.html?t1=idem');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?t1=idem-helper` })).ok, true);
    const first = await mcp.call('browser_close_tab', { all: true });
    assert.equal(first.closed, 2, first.summary);
    const again = await mcp.call('browser_close_tab', { all: true });
    assert.equal(again.ok, true);
    assert.equal(again.closed, 0);
    assert.equal(again.kept, 0);
    await until(async () => (await tabsWith('t1=idem')) === 0, { what: 'both tabs closed' });
  } finally {
    await mcp.stop();
  }
});

e2e('close-all: the main tab with no tabId finishes the task, and the next call opens a fresh group', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=main1');
    const before = await tabOf('t1=main1');
    const status1 = await mcp.call('browser_status', {});
    const r = await mcp.call('browser_close_tab', {});
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.finished, true, 'closing the main tab ends the task');
    await until(async () => (await tabsWith('t1=main1')) === 0, { what: 'main tab closed' });
    await go(mcp, 'bench2/click.html?t1=main2');
    const after = await tabOf('t1=main2');
    assert.notEqual(after.id, before.id);
    assert.ok(after.groupId !== -1 && after.groupId !== before.groupId, 'a new group');
    const status2 = await mcp.call('browser_status', {});
    assert.equal(status2.ok, true);
    assert.equal(JSON.stringify(status2.session?.name ?? status2.sessionName ?? null), JSON.stringify(status1.session?.name ?? status1.sessionName ?? null), 'same session name');
  } finally {
    await mcp.stop();
  }
});

e2e("close-all: another session's tabs are never closed", async () => {
  const a = await connect();
  const b = await connect();
  try {
    await go(a, 'bench2/click.html?t1=sess-a');
    await go(b, 'bench2/click.html?t1=sess-b');
    const r = await b.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    await until(async () => (await tabsWith('t1=sess-b')) === 0, { what: "b's tab closed" });
    assert.equal(await tabsWith('t1=sess-a'), 1, "a's tab is untouched");
    const still = await a.call('element_click', { target: { name: 'Add item' } });
    assert.equal(still.ok, true, 'session a keeps working in its tab');
  } finally {
    await Promise.all([a.stop(), b.stop()]);
  }
});

e2e("close-all: the person's own unrelated tab, and a tab of theirs the agent named, stay open", async () => {
  const personTab = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?t1=persons-own`)}, active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${personTab}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?t1=own-main');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?t1=own-helper` })).ok, true);
    // An agent that names the person's tab by id is refused, by close and by close-all alike.
    const named = await mcp.call('browser_close_tab', { tabId: personTab });
    assert.equal(named.ok, false, named.summary);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.closed, 2, r.summary);
    assert.equal(r.kept, 0, r.summary);
    await until(async () => (await tabsWith('t1=own-main')) === 0 && (await tabsWith('t1=own-helper')) === 0, { what: 'session tabs closed' });
    assert.equal(await tabsWith('t1=persons-own'), 1, "the person's tab is still open");
    assert.equal(await stack.panelEval(`chrome.tabs.get(${personTab}).then((t) => t.groupId)`), -1, 'and not grouped');
  } finally {
    await mcp.stop();
    await stack.closePage('t1=persons-own').catch(() => {});
  }
});

e2e('close: a plain browser_close_tab while working in a tab the person shared does not close it', async () => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?t1=shared-plain`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    const seen = await mcp.call('page_inspect', {});
    assert.match(seen.page.url, /t1=shared-plain/);
    const r = await mcp.call('browser_close_tab', {});
    await sleep(500);
    assert.equal(await tabsWith('t1=shared-plain'), 1, `the person's shared tab was closed: ${r.summary}`);
  } finally {
    await mcp.stop();
    await stack.closePage('t1=shared-plain').catch(() => {});
  }
});
}
