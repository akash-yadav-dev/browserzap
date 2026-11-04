/**
 * Two agent sessions in two tabs at the same time (B-04).
 *
 * Each MCP client (bridge-server/index.js) is its own session. The two are
 * driven concurrently — navigate, fill, chat_reply, approval and click — and
 * every result, page and side panel must stay in its own tab. Nothing here is
 * mocked: two real MCP servers, the real bridge, the real extension, Chromium.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep } from './harness.mjs';

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) skipReason = stack.skip;
  else base = stack.fixtures.base;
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
    await fn(t);
  });
}

async function connect() {
  // chat_reply is internal (BROWSERZAP_EXPERIMENTAL=chat) until the 0.8 chat ships.
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_EXPERIMENTAL: 'chat' } });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

/** Only tab this session lists (it must not see the other session's). */
async function ownTab(mcp, fragment) {
  const list = await mcp.call('browser_list_tabs', {});
  assert.equal(list.ok, true, list.summary);
  assert.equal(list.tabs.length, 1, `the session sees its own tab only: ${JSON.stringify(list.tabs)}`);
  assert.match(list.tabs[0].url, new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return list.tabs[0].id;
}

async function openPanel(tabId) {
  const panelTab = await stack.panelEval(
    `chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`,
  );
  await until(() => stack.pageEval(`?tab=${tabId}`, `!!document.getElementById('action-log')`), {
    what: `the side panel of tab ${tabId}`,
  });
  return panelTab;
}

e2e('two sessions in two tabs never mix: every call, page, approval and panel stays in its own tab', async () => {
  const a = await connect();
  const b = await connect();
  const panels = [];
  try {
    // Both sessions open their own tab at the same time.
    const [navA, navB] = await Promise.all([
      a.call('browser_navigate', { url: `${base}/form.html?agent=alpha` }),
      b.call('browser_navigate', { url: `${base}/form.html?agent=bravo` }),
    ]);
    assert.equal(navA.ok, true, navA.summary);
    assert.equal(navB.ok, true, navB.summary);
    const tabA = await ownTab(a, 'agent=alpha');
    const tabB = await ownTab(b, 'agent=bravo');
    assert.notEqual(tabA, tabB, 'the sessions are in different tabs');

    // Interleaved fills: each tab gets its own value and only its own.
    const [fillA, fillB] = await Promise.all([
      a.call('field_fill', { target: { label: 'Full name' }, value: 'Alpha Person' }),
      b.call('field_fill', { target: { label: 'Full name' }, value: 'Bravo Person' }),
    ]);
    assert.equal(fillA.ok, true, fillA.summary);
    assert.equal(fillB.ok, true, fillB.summary);
    const valueA = await stack.pageEval('agent=alpha', `document.getElementById('full-name').value`);
    const valueB = await stack.pageEval('agent=bravo', `document.getElementById('full-name').value`);
    assert.equal(valueA, 'Alpha Person');
    assert.equal(valueB, 'Bravo Person');

    // Each agent says something in the chat; each panel shows only its own.
    await Promise.all([
      a.call('chat_reply', { message: 'Only alpha sees this.' }),
      b.call('chat_reply', { message: 'Only bravo sees this.' }),
    ]);
    const panelA = await openPanel(tabA);
    const panelB = await openPanel(tabB);
    panels.push(panelA, panelB);
    await until(() => stack.pageEval(`?tab=${tabA}`, `document.getElementById('action-log').innerText.includes('Only alpha sees this.')`), {
      what: 'alpha message in alpha panel',
    });
    await until(() => stack.pageEval(`?tab=${tabB}`, `document.getElementById('action-log').innerText.includes('Only bravo sees this.')`), {
      what: 'bravo message in bravo panel',
    });
    const logA = await stack.pageEval(`?tab=${tabA}`, `document.getElementById('action-log').innerText`);
    const logB = await stack.pageEval(`?tab=${tabB}`, `document.getElementById('action-log').innerText`);
    assert.equal(logA.includes('Only bravo sees this.'), false, 'alpha panel does not show bravo');
    assert.equal(logB.includes('Only alpha sees this.'), false, 'bravo panel does not show alpha');
    // Neither panel shows the other session's name.
    assert.equal(logA.includes('MCP-') && logB.includes('MCP-') && logA === logB, false);

    // Both ask for approval at the same time, in their own tabs.
    const [askA, askB] = await Promise.all([
      a.call('element_click', { target: { name: 'Submit Registration' } }),
      b.call('element_click', { target: { name: 'Submit Registration' } }),
    ]);
    assert.equal(askA.error?.code, 'USER_CONFIRMATION_REQUIRED');
    assert.equal(askB.error?.code, 'USER_CONFIRMATION_REQUIRED');
    assert.notEqual(askA.approvalId, askB.approvalId);

    const approveSelector = (id) => `.approval-btn[data-decision="approve"][data-approval="${id}"]`;
    await until(() => stack.pageEval(`?tab=${tabA}`, `!!document.querySelector('${approveSelector(askA.approvalId)}')`), {
      what: 'alpha approval card in alpha panel',
    });
    await until(() => stack.pageEval(`?tab=${tabB}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`), {
      what: 'bravo approval card in bravo panel',
    });
    assert.equal(
      await stack.pageEval(`?tab=${tabA}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`),
      false,
      'alpha panel never shows bravo\'s approval',
    );

    // Approving alpha does not decide bravo's question.
    await stack.pageEval(`?tab=${tabA}`, `document.querySelector('${approveSelector(askA.approvalId)}').click()`);
    await until(() => stack.pageEval(`?tab=${tabA}`, `!document.querySelector('${approveSelector(askA.approvalId)}')`), {
      what: 'alpha approval to be decided',
    });
    assert.equal(
      await stack.pageEval(`?tab=${tabB}`, `!!document.querySelector('${approveSelector(askB.approvalId)}')`),
      true,
      'bravo approval is still waiting',
    );

    // Bravo's question is answered in bravo's own panel; then both proceed, concurrently, each in its own tab.
    await stack.pageEval(`?tab=${tabB}`, `document.querySelector('${approveSelector(askB.approvalId)}').click()`);
    await until(() => stack.pageEval(`?tab=${tabB}`, `!document.querySelector('${approveSelector(askB.approvalId)}')`), {
      what: 'bravo approval to be decided',
    });
    const [doneA, doneB] = await Promise.all([
      a.call('element_click', { target: { name: 'Submit Registration' }, approvalId: askA.approvalId }),
      b.call('element_click', { target: { name: 'Submit Registration' }, approvalId: askB.approvalId }),
    ]);
    assert.equal(doneA.ok, true, doneA.summary);
    assert.equal(doneB.ok, true, doneB.summary);
    assert.match(doneA.page.url, /submit-result\.html/);
    assert.match(doneB.page.url, /submit-result\.html/);

    // Each session still lists exactly its own tab, and they are still different.
    const afterA = await a.call('browser_list_tabs', {});
    const afterB = await b.call('browser_list_tabs', {});
    assert.equal(afterA.tabs.length, 1);
    assert.equal(afterB.tabs.length, 1);
    assert.notEqual(afterA.tabs[0].id, afterB.tabs[0].id, 'the tabs did not merge');
    assert.match(afterA.tabs[0].url, /submit-result\.html/);
    assert.match(afterB.tabs[0].url, /submit-result\.html/);
  } finally {
    for (const panelTab of panels) await stack.panelEval(`chrome.tabs.remove(${panelTab}).catch(() => {})`).catch(() => {});
    await a.stop();
    await b.stop();
  }
});

// ─── Workspaces: one agent, several tab groups; several agents, each its own (0.8) ───

const openPanelOn = async (tabId) => {
  const panelTab = await stack.panelEval(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`);
  await until(() => stack.pageEval(`?tab=${tabId}`, `!!document.getElementById('action-log')`), { what: `the panel of tab ${tabId}` });
  return panelTab;
};
const personTab = async (marker) => {
  const id = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?${marker}`)}, active: false }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${id}).then((t) => t.status)`)) === 'complete', { what: marker });
  return id;
};
const groupOf = (tabId) => stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`);
const groupTitle = (groupId) => stack.panelEval(`chrome.tabGroups.get(${groupId}).then((g) => g.title)`);

e2e('one agent, several workspaces: opening the panel on two more tabs gives the agent two more labelled groups', async () => {
  const agent = await connect();
  const panels = [];
  try {
    await agent.call('browser_set_session_name', { name: 'Solo' });
    assert.equal((await agent.call('browser_navigate', { url: `${base}/index.html?ws=own` })).ok, true);
    const ownGroup = await groupOf((await agent.call('browser_list_tabs', {})).tabs[0].id);

    const first = await personTab('ws=one');
    const second = await personTab('ws=two');
    panels.push(await openPanelOn(first), await openPanelOn(second));
    await until(async () => (await groupOf(first)) !== -1 && (await groupOf(second)) !== -1, { what: 'both tabs to join a group' });

    const groups = new Set([ownGroup, await groupOf(first), await groupOf(second)]);
    assert.equal(groups.size, 3, 'each joined tab is its own group, apart from the agent\'s own');
    assert.match(await groupTitle(await groupOf(first)), /^BrowserZap · Solo · /, 'labelled with the agent and the site');

    const list = await agent.call('browser_list_tabs', {});
    assert.match(list.summary, /3 tab/);
    const joined = list.tabs.filter((t) => t.role === 'workspace');
    assert.equal(joined.length, 2, JSON.stringify(list.tabs));
    assert.ok(joined.every((t) => /^BrowserZap · Solo · /.test(t.workspace)));
    // The agent is told, then works in a workspace by switching to it.
    assert.match(JSON.stringify(list), /added it to your session as workspace/);
    assert.equal((await agent.call('browser_switch_tab', { tabId: first })).ok, true);
    assert.match((await agent.call('page_inspect', {})).page.url, /ws=one/);
  } finally {
    for (const p of panels) await stack.panelEval(`chrome.tabs.remove(${p}).catch(() => {})`).catch(() => {});
    await agent.stop();
  }
  // Joined tabs are the person's: kept when the agent ends; the agent's own tab closes.
  await sleep(1500);
  assert.equal(await stack.panelEval(`chrome.tabs.query({}).then((ts) => ts.filter((t) => /ws=(one|two)/.test(t.url ?? '')).length)`), 2);
  await stack.panelEval(`chrome.tabs.query({}).then((ts) => chrome.tabs.remove(ts.filter((t) => /ws=/.test(t.url ?? '')).map((t) => t.id)))`).catch(() => {});
});

e2e('several agents: the panel asks which one a tab is for, and the other can never take it', async () => {
  const a = await connect();
  const b = await connect();
  const panels = [];
  try {
    await a.call('browser_set_session_name', { name: 'Agent A' });
    await b.call('browser_set_session_name', { name: 'Agent B' });
    await Promise.all([
      a.call('browser_navigate', { url: `${base}/index.html?ws=a` }),
      b.call('browser_navigate', { url: `${base}/index.html?ws=b` }),
    ]);
    const tab = await personTab('ws=pick');
    panels.push(await openPanelOn(tab));
    // Nothing joins on its own when two agents are connected.
    await until(() => stack.pageEval(`?tab=${tab}`, `document.querySelectorAll('#pick-agent .join-agent').length === 2`), { what: 'the agent picker' });
    assert.equal(await groupOf(tab), -1, 'not joined until the person picks');

    const sessionB = (await stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' })`)).sessions.find((s) => s.name === 'Agent B').id;
    await stack.pageEval(`?tab=${tab}`, `document.querySelector('.join-agent[data-session="${sessionB}"]').click()`);
    await until(async () => (await groupOf(tab)) !== -1, { what: 'the tab to join Agent B' });
    assert.match(await groupTitle(await groupOf(tab)), /^BrowserZap · Agent B · /);

    assert.ok((await b.call('browser_list_tabs', {})).tabs.some((t) => t.id === tab && t.role === 'workspace'));
    assert.equal((await a.call('browser_list_tabs', {})).tabs.some((t) => t.id === tab), false, 'Agent A does not see it');
    const taken = await a.call('browser_switch_tab', { tabId: tab });
    assert.equal(taken.error?.code, 'PERMISSION_REQUIRED', 'Agent A can never take Agent B\'s workspace');
  } finally {
    for (const p of panels) await stack.panelEval(`chrome.tabs.remove(${p}).catch(() => {})`).catch(() => {});
    await a.stop();
    await b.stop();
  }
  await stack.panelEval(`chrome.tabs.query({}).then((ts) => chrome.tabs.remove(ts.filter((t) => /ws=/.test(t.url ?? '')).map((t) => t.id)))`).catch(() => {});
});

e2e('chat: a message from a tab reaches only its agent, which listens, answers in that tab, and the panel says it is listening', async () => {
  const a = await connect();
  const b = await connect();
  const panels = [];
  try {
    await Promise.all([
      a.call('browser_navigate', { url: `${base}/index.html?chat=alpha` }),
      b.call('browser_navigate', { url: `${base}/index.html?chat=bravo` }),
    ]);
    const tabA = await ownTab(a, 'chat=alpha');
    const tabB = await ownTab(b, 'chat=bravo');
    panels.push(await openPanel(tabA), await openPanel(tabB));

    const waiting = a.call('feedback_wait', { waitMs: 20000 });
    await until(() => stack.pageEval(`?tab=${tabA}`, `!!document.getElementById('listening-hint')`), { what: 'the listening hint in tab A' });
    assert.equal(await stack.pageEval(`?tab=${tabB}`, `!!document.getElementById('listening-hint')`), false, 'B is not listening');

    await stack.pageEval(`?tab=${tabA}`, `chrome.runtime.sendMessage({ source: 'sidepanel', type: 'send_message', text: 'Is the footer right?', tabId: ${tabA}, page: null })`);
    const heard = await waiting;
    assert.equal(heard.ok, true, heard.summary);
    assert.equal(heard.batch.comments[0].text, 'Is the footer right?');
    const other = await b.call('feedback_wait', { waitMs: 1000 });
    assert.equal(other.batch, null, "agent B never gets agent A's message");

    assert.equal((await a.call('chat_reply', { message: 'Yes, the footer is right.' })).ok, true);
    await until(() => stack.pageEval(`?tab=${tabA}`, `document.getElementById('action-log').innerText.includes('Yes, the footer is right.')`), { what: 'the reply in tab A' });
    assert.equal(await stack.pageEval(`?tab=${tabB}`, `document.getElementById('action-log').innerText.includes('Yes, the footer is right.')`), false);
    await until(() => stack.pageEval(`?tab=${tabA}`, `!document.getElementById('listening-hint')`), { what: 'the listening hint to go' });
  } finally {
    for (const p of panels) await stack.panelEval(`chrome.tabs.remove(${p}).catch(() => {})`).catch(() => {});
    await a.stop();
    await b.stop();
  }
});
