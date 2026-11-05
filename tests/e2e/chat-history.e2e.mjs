/**
 * The conversation stays with the tab (0.8.0, docs/DECISIONS.md D-0.8-7): what the
 * person typed and what the agent answered are stored per tab, compressed, reachable
 * after the panel is gone, cleared on demand, and dropped when history is turned off.
 *
 * The panel's rendering of the restored list is src/sidepanel/Chat.tsx merging
 * `get_transcript`; the unit tests in tests/transcript.test.mjs cover the codec.
 *
 *   npm run build && npm run build:e2e && npm run test:e2e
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

/** A side-panel message to the background, exactly as Dock.tsx sends it. */
const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return { envelope: JSON.parse(response.result.content.at(-1).text), content: response.result.content };
}

async function openTab(fragment) {
  const nav = await call('browser_navigate', { url: `${base}/${fragment}` });
  assert.equal(nav.envelope.ok, true, nav.envelope.summary);
  const tabs = await call('browser_list_tabs', {});
  return tabs.envelope.tabs.find((t) => t.active) ?? tabs.envelope.tabs.at(-1);
}

e2e('a message and the agent reply are stored for the tab, and survive the panel going away', async () => {
  const tab = await openTab('index.html?hist=1');
  const sent = await bg('send_message', { text: 'remember this line', page: { url: tab.url, title: tab.title }, tabId: tab.id });
  assert.equal(sent?.ok, true, JSON.stringify(sent));

  const got = await call('feedback_get', {});
  assert.equal(got.envelope.ok, true);
  assert.match(JSON.stringify(got.envelope), /remember this line/);

  await call('chat_reply', { message: 'kept your line' });
  await until(async () => {
    const entries = (await bg('get_transcript', { tabId: tab.id })) ?? [];
    return entries.some((e) => e.kind === 'person' && e.text === 'remember this line')
      && entries.some((e) => e.kind === 'agent' && e.details === 'kept your line');
  }, { what: 'the exchange to be stored for the tab' });

  const entries = await bg('get_transcript', { tabId: tab.id });
  assert.ok(entries.length >= 2);
  // Stored compressed, not as readable JSON: the text is not in the raw value. The write is debounced (~1 s).
  const rawKey = () => stack.panelEval(`chrome.storage.local.get('bz_tx_${tab.id}').then((s) => JSON.stringify(s['bz_tx_${tab.id}'] ?? null))`);
  await until(async () => (await rawKey()) !== 'null', { what: 'the transcript to reach storage' });
  const raw = await rawKey();
  assert.match(raw, /"gz"/);
  assert.ok(!raw.includes('remember this line'), 'the transcript is compressed on disk');

  const cleared = await bg('clear_transcript', { tabId: tab.id });
  assert.equal(cleared?.ok, true);
  assert.deepEqual(await bg('get_transcript', { tabId: tab.id }), []);
  assert.equal(await stack.panelEval(`chrome.storage.local.get('bz_tx_${tab.id}').then((s) => s['bz_tx_${tab.id}'] === undefined)`), true);
});

e2e('history turned off keeps nothing; turning it back on stores again', async () => {
  const tab = await openTab('index.html?hist=2');
  await bg('set_history_days', { days: 0 });
  const sent = await bg('send_message', { text: 'this must not be kept', page: { url: tab.url, title: tab.title }, tabId: tab.id });
  assert.equal(sent?.ok, true, JSON.stringify(sent));
  await until(async () => ((await bg('get_transcript', { tabId: tab.id })) ?? []).length === 0, {
    what: 'the transcript to be dropped when history is off',
  });
  assert.equal(await stack.panelEval(`chrome.storage.local.get('bz_tx_${tab.id}').then((s) => s['bz_tx_${tab.id}'] === undefined)`), true);

  await bg('set_history_days', { days: 7 });
  const again = await bg('send_message', { text: 'now it is kept', page: { url: tab.url, title: tab.title }, tabId: tab.id });
  assert.equal(again?.ok, true, JSON.stringify(again));
  await until(async () => ((await bg('get_transcript', { tabId: tab.id })) ?? []).some((e) => e.text === 'now it is kept'), {
    what: 'the transcript to be stored again',
  });
});

e2e('the panel reads this tab\'s stored conversation when it opens', async () => {
  const tab = await openTab('index.html?hist=3');
  await bg('send_message', { text: 'restored for the panel', page: { url: tab.url, title: tab.title }, tabId: tab.id });
  await until(async () => ((await bg('get_transcript', { tabId: tab.id })) ?? []).length > 0, { what: 'the message to be stored' });

  // Open the tab's own panel page (?tab=<id>, as panel-scope.ts does) and let it finish rendering.
  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tab.id}'), active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${panelTab}).then((t) => t.status)`)) === 'complete', { what: 'the panel page to load' });
  await until(() => stack.pageEval(`sidepanel.html?tab=${tab.id}`, `document.getElementById('action-log')?.innerText?.includes('restored for the panel') ?? false`), {
    timeout: 8000, what: 'the restored conversation to render in the panel',
  });
  await stack.panelEval(`chrome.tabs.remove(${panelTab})`);
});

e2e('closing and reopening the panel gives the tab back to the same agent (B-14)', async () => {
  const groupOf = (tabId) => stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`);
  // The same port the real side panel holds (panel-scope.ts / api.ts): its name is the tab it belongs to.
  const port = (tabId, n) => stack.panelEval(`(() => { window.__pz${n} = chrome.runtime.connect({ name: 'sidepanel-tab:${tabId}' }); return true; })()`);
  const hangUp = (n) => stack.panelEval(`(window.__pz${n}.disconnect(), true)`);

  const tab = await openTab('index.html?hist=4');
  assert.notEqual(await groupOf(tab.id), -1, 'the agent groups the tab it works in');

  // A tab the person shared is theirs: closing its panel hands it back (D-0.8-11 (b)). An agent-owned tab
  // would keep its agent instead (session-tabs.e2e.mjs pins that case).
  await stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'share_tab', tabId: ${tab.id}, share: true })`);
  await port(tab.id, 1);
  // The release only happens for the tab in front (panelClosed ignores a panel hidden by a tab switch).
  await stack.panelEval(`chrome.tabs.update(${tab.id}, { active: true })`);
  await hangUp(1);
  // Closing the panel hands a shared tab back: out of the group, kept (K-7, D-0.8-11 (b)).
  await until(async () => (await groupOf(tab.id)) === -1, { what: 'the tab to be released when the panel closes' });

  // Reopening gives it to the agent that had it, not to nobody and not to whichever agent was last.
  await port(tab.id, 2);
  await until(async () => (await groupOf(tab.id)) !== -1, { what: 'the tab to rejoin its agent when the panel reopens' });

  const sent = await bg('send_message', { text: 'after reopening', page: { url: tab.url, title: tab.title }, tabId: tab.id });
  assert.equal(sent?.live, true, 'a message now reaches the agent that had the tab');
  assert.ok(sent?.session, 'and is addressed to it');
  await hangUp(2);
});

e2e('a message from a tab no agent owns joins it to that agent, and the reply is shown there (B-15, B-16)', async () => {
  // The person's own tab: never navigated to by the agent, so no session owns it before the message.
  const url = `${base}/about.html?hist=5`;
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab to load" });
  assert.equal(await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`), -1, 'not in any group yet');

  const sent = await bg('send_message', { text: 'question from an unowned tab', page: { url, title: 'About' }, tabId });
  assert.equal(sent?.ok, true, JSON.stringify(sent));
  assert.equal(sent?.live, true, 'the only connected agent takes it');
  assert.ok(sent?.session, 'addressed to that agent');
  // Writing here asked for the agent to work here: the tab joined its session and group.
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`)) !== -1, { what: 'the tab to join the agent’s group' });

  const got = await call('feedback_get', { id: sent.batchId });
  assert.equal(got.envelope.batch?.tabId, tabId, 'the batch names the tab it was written from');

  await call('chat_reply', { message: 'answer to an unowned tab' });

  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${panelTab}).then((t) => t.status)`)) === 'complete', { what: 'the panel page to load' });
  await until(() => stack.pageEval(`sidepanel.html?tab=${tabId}`, `document.getElementById('action-log')?.innerText?.includes('answer to an unowned tab') ?? false`), {
    timeout: 8000, what: 'the reply to render in the tab it was written from',
  });
  await stack.panelEval(`chrome.tabs.remove(${panelTab})`);
  await stack.panelEval(`chrome.tabs.remove(${tabId})`);
});
