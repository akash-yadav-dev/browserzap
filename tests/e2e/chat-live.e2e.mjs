/**
 * The panel is already open when the agent answers: the reply must appear in it live, without a reopen.
 * (chat-history.e2e.mjs opens the panel after the reply, which only proves the stored copy.)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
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

test('an open panel shows the agent reply as it arrives', async (t) => {
  if (skipReason) return t.skip(skipReason);
  attachFailureBundle(t, () => stack, { mcp: () => mcp });
  const nav = await call('browser_navigate', { url: `${stack.fixtures.base}/index.html?live=1` });
  assert.equal(nav.ok, true, nav.summary);
  const tab = (await call('browser_list_tabs', {})).tabs.find((x) => x.active);

  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tab.id}'), active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${panelTab}).then((t) => t.status)`)) === 'complete', { what: 'the panel to load' });
  const page = `sidepanel.html?tab=${tab.id}`;
  const text = () => stack.pageEval(page, `document.getElementById('action-log')?.innerText ?? ''`);

  // Typed in the panel's own message box, exactly as the person does.
  await stack.pageEval(page, `(() => { const box = document.getElementById('message-input'); box.value = 'live question'; box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await stack.pageEval(page, `(() => { document.getElementById('message-send-btn').click(); return true; })()`);
  await until(async () => (await text()).includes('live question'), { timeout: 5000, what: 'the sent message in the panel' });

  const waited = await call('feedback_wait', { waitMs: 5000 });
  assert.match(JSON.stringify(waited), /live question/);
  const t0 = Date.now();
  assert.equal((await call('chat_reply', { message: 'live answer' })).ok, true);
  await until(async () => (await text()).includes('live answer'), { timeout: 5000, what: 'the reply to render live' });
  assert.ok(Date.now() - t0 < 2000, `reply rendered ${Date.now() - t0} ms after chat_reply`);
  const shown = await text();
  // Connection plumbing is in the header, not in the conversation.
  assert.ok(!/Connected to bridge|Paired with the bridge|Native messaging host|Session renamed/.test(shown), shown);
  await stack.panelEval(`chrome.tabs.remove(${panelTab})`);
});

/** A side-panel message to the background, exactly as Dock.tsx sends it. */
const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
const loaded = (id) => until(async () => (await stack.panelEval(`chrome.tabs.get(${id}).then((t) => t.status)`)) === 'complete', { what: 'the tab to load' });

test('a conversation lives with its tab: back after a reopen, never in a new tab on the same site', async (t) => {
  if (skipReason) return t.skip(skipReason);
  attachFailureBundle(t, () => stack, { mcp: () => mcp });
  const url = `${stack.fixtures.base}/about.html?life=1`;
  const first = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: false }).then((t) => t.id)`);
  await loaded(first);
  assert.equal((await bg('send_message', { text: 'remember me', page: { url }, tabId: first }))?.ok, true);
  await until(async () => ((await bg('get_transcript', { tabId: first })) ?? []).some((e) => e.text === 'remember me'), { what: 'the message to be stored' });

  // Closed: the conversation is put aside, not shown for any tab.
  await stack.panelEval(`chrome.tabs.remove(${first})`);
  await until(() => stack.panelEval(`chrome.storage.local.get(null).then((all) => Object.keys(all).some((k) => k.startsWith('bz_txc_')))`), {
    what: 'the closed conversation to be put aside',
  });

  // A new tab that opens the same site (blank first, then the address, as typing it does) starts fresh.
  const fresh = await stack.panelEval(`chrome.tabs.create({ url: 'about:blank', active: false }).then((t) => t.id)`);
  await stack.panelEval(`chrome.tabs.update(${fresh}, { url: ${JSON.stringify(url)} }).then(() => true)`);
  await loaded(fresh);
  assert.deepEqual(await bg('get_transcript', { tabId: fresh }), [], 'a new tab on the same site has no history');

  // The closed tab coming back (Ctrl+Shift+T: no opener, already at its address) gets its conversation again.
  const back = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: false }).then((t) => t.id)`);
  await loaded(back);
  await until(async () => ((await bg('get_transcript', { tabId: back })) ?? []).some((e) => e.text === 'remember me'), {
    what: 'the reopened tab to get its conversation back',
  });
  await stack.panelEval(`chrome.tabs.remove([${fresh}, ${back}])`);
});
