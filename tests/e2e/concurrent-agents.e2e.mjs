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
import { createRequire } from 'node:module';
import { startStack, startMcp, until, sleep, EFFECTIVE_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let skipReason = null;
/** Every raw agent socket a test opened, closed at the end whatever happened (the session-ownership tests at the end). */
const sockets = new Set();

test.before(async () => {
  stack = await startStack();
  if (stack.skip) skipReason = stack.skip;
  else base = stack.fixtures.base;
});

test.after(async () => {
  for (const ws of sockets) { try { ws.close(); } catch { /* closing anyway */ } }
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
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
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

/**
 * Close every `ws=` tab a test left. One call per tab: `chrome.tabs.remove([ids])` gives up at the first id that is already
 * closing (an agent's own tab, just after its stop) and leaves the rest open. A shared tab left that way joins the next
 * agent, whose finish then keeps it, and later tests in this file wait for a tab that never closes.
 */
const closeWorkspaceTabs = () => until(async () => (await stack.panelEval(`chrome.tabs.query({}).then(async (ts) => {
  const left = ts.filter((t) => /ws=/.test(t.url || t.pendingUrl || ''));
  await Promise.all(left.map((t) => chrome.tabs.remove(t.id).catch(() => {})));
  return left.length;
})`)) === 0, { what: 'the workspace tabs to close' });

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
  await closeWorkspaceTabs();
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
  await closeWorkspaceTabs();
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

// ─── Whose call is it: the session that sent it, never an id prefix (0.9.3, Phase C review fix dca672e) ───
/*
 * The extension decides whose call it is by the SESSION that sent it, never
 * by the "<session>-" prefix of the call id.
 *
 * Session ids may contain "-". Session `p` is a prefix of session `p-b`'s call ids (`p-b-w1` starts with `p-`), so before the
 * fix `p` finishing its task (browser_close_tab { all: true }), `p` ending, the person taking control of `p`, or a cancel
 * naming `p-b-w1` stopped `p-b`'s call. The four sites are finishTask, cleanupSession and the `cancel` message in
 * src/background/service-worker.ts, and takeControl in src/background/handoff.ts.
 *
 * Real bridge, real extension, real Chromium. The two agents are raw WebSocket clients with the pairing token, because an MCP
 * server always has a random session id and only a custom agent can pick `p` and `p-b` (the bridge accepts ids that match
 * [A-Za-z0-9_-]{1,64}). Each session has its own tab on phaseC/late-text.html and a wait_for_state in flight for text that
 * appears only when the test calls window.reveal() in that page, so "in flight" and "completes with its real result" are
 * states the test controls, not timings.
 */

{

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const { PROTOCOL_VERSION } = require('../../bridge-server/server.js');

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, {});
    await fn(t);
  });
}

/**
 * A custom agent: a WebSocket client that says hello with the pairing token and the session id it wants. The bridge turns a
 * call id `w1` into `<session>-w1`; `call()` returns that final id, which is what every result frame carries.
 */
async function agent(sessionId) {
  const ws = new WebSocket(`ws://127.0.0.1:${stack.bridgePort}`);
  sockets.add(ws);
  const frames = [];
  ws.on('message', (data) => frames.push(JSON.parse(data.toString())));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: stack.secret, protocolVersion: PROTOCOL_VERSION, session: sessionId, name: `agent ${sessionId}` }));
  const started = await until(() => frames.find((f) => f.type === 'session_started'), { what: `session ${sessionId} to start`, timeout: 5000 });
  assert.equal(started.session, sessionId, 'the bridge gave the session the id that was asked for');
  const self = {
    id: sessionId,
    frames,
    ws,
    call(action, id, params = {}) {
      ws.send(JSON.stringify({ type: 'action', action, id, params }));
      return `${sessionId}-${id}`;
    },
    cancel: (fullId) => ws.send(JSON.stringify({ type: 'cancel', id: fullId })),
    end: () => ws.send(JSON.stringify({ type: 'session_end' })),
    results: (fullId) => frames.filter((f) => f.type === 'result' && f.id === fullId),
    async result(fullId, timeout = 15000) {
      return until(() => frames.find((f) => f.type === 'result' && f.id === fullId), { what: `the result of ${fullId}`, timeout, interval: 25 });
    },
  };
  return self;
}

const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);
const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);

/**
 * Two sessions whose ids are one a dash-prefix of the other, each with its own tab and a wait in flight:
 * `outer` (the short id, `p`) and `inner` (`p-b`). The waits are for text that appears only on reveal().
 */
async function pair(tag, { waitMs = 20000 } = {}) {
  const outerId = tag;
  const innerId = `${tag}-b`;
  const inner = await agent(innerId);
  const outer = await agent(outerId);
  const pages = { outer: `s=${tag}-outer`, inner: `s=${tag}-inner` };
  for (const [who, session] of [['inner', inner], ['outer', outer]]) {
    const navId = session.call('navigate', 'n1', { url: `${base}/phaseC/late-text.html?${pages[who]}` });
    const nav = await session.result(navId);
    assert.equal(nav.success, true, `${who} navigate: ${JSON.stringify(nav.error ?? nav.data?.summary)}`);
    assert.equal(await tabsWith(pages[who]), 1, `${who} has its own tab`);
  }
  const innerWait = inner.call('wait_for', 'w1', { text: 'Late arrival ready', timeoutMs: waitMs });
  const outerWait = outer.call('wait_for', 'w1', { text: 'Late arrival ready', timeoutMs: waitMs });
  // Both calls are in the extension's in-flight table before the test acts: the bridge relays at once, and a wait_for on a
  // loaded page starts polling in the first few ms. 600 ms is margin, not a synchronisation.
  await sleep(600);
  assert.equal(inner.results(innerWait).length + outer.results(outerWait).length, 0, 'both waits are still running');
  return { inner, outer, innerWait, outerWait, innerId, outerId, pages };
}

/** The wait of `session` completes with its real result once its own page shows the text. */
async function completesNormally(session, fullId, page, label) {
  assert.equal(await stack.pageEval(page, 'window.reveal()'), true, `${label}: the awaited text was revealed`);
  const result = await session.result(fullId, 8000);
  assert.equal(result.success, true, `${label}: the call completed with its own result, got ${JSON.stringify({ code: result.code, error: result.error, summary: result.data?.summary })}`);
  assert.equal(result.data?.state, 'completed', `${label}: state completed`);
  assert.equal(result.session, session.id, `${label}: the result is stamped with its own session`);
  assert.match(JSON.stringify(result.data), /Late arrival ready|completed|condition/i, `${label}: a real wait_for result`);
}

/** The call ended with CANCELLED, promptly. */
async function endsCancelled(session, fullId, label) {
  const result = await session.result(fullId, 6000);
  assert.equal(result.success, false, `${label}: the call did not complete`);
  assert.equal(result.code, 'CANCELLED', `${label}: ended CANCELLED, got ${result.code}: ${result.error}`);
}

/** For this long after the operation the call must not have been answered at all. */
const STILL_RUNNING_MS = 1800;

async function endSessions(...sessions) {
  for (const session of sessions) {
    try { session.end(); } catch { /* socket already closed */ }
  }
  await sleep(300);
  for (const session of sessions) { try { session.ws.close(); } catch { /* closing anyway */ } }
}

// ─── finishTask ──────────────────────────────────────────────────────────────

e2e('finishTask: `p` finishing its task (close-all) ends its own call with CANCELLED, and does NOT cancel the running call of session `p-b`, which then completes with its real result', async (t) => {
  const { inner, outer, innerWait, outerWait, pages } = await pair('fa');
  try {
    const finish = outer.call('finish_task', 'f1');
    const done = await outer.result(finish);
    assert.equal(done.success, true, `finish_task: ${JSON.stringify(done.error ?? done.data?.summary)}`);
    await endsCancelled(outer, outerWait, 'p\'s own wait');
    await until(async () => (await tabsWith(pages.outer)) === 0, { what: 'p\'s tab closed by its finish' });

    // The decisive part: p-b's call, whose id starts with "p-", is untouched.
    await sleep(STILL_RUNNING_MS);
    assert.deepEqual(inner.results(innerWait).map((r) => r.code ?? 'ok'), [], `p-b's call was answered after p's finish: ${JSON.stringify(inner.results(innerWait))}`);
    assert.equal(await tabsWith(pages.inner), 1, 'p-b\'s tab is still open');
    await completesNormally(inner, innerWait, pages.inner, 'p-b after p finished');
    t.diagnostic('p finished; p-b\'s wait ran on and completed');
  } finally {
    await endSessions(inner, outer);
  }
});

e2e('finishTask (control): the same close-all from `p-b` itself DOES cancel its own call, and `p`\'s call is not touched', async () => {
  const { inner, outer, innerWait, outerWait, pages } = await pair('fb');
  try {
    const finish = inner.call('finish_task', 'f1');
    assert.equal((await inner.result(finish)).success, true);
    await endsCancelled(inner, innerWait, 'p-b\'s own wait');
    await until(async () => (await tabsWith(pages.inner)) === 0, { what: 'p-b\'s tab closed by its finish' });
    await sleep(STILL_RUNNING_MS / 2);
    assert.equal(outer.results(outerWait).length, 0, 'p\'s call is still running');
    assert.equal(await tabsWith(pages.outer), 1, 'p\'s tab is still open');
    await completesNormally(outer, outerWait, pages.outer, 'p after p-b finished');
  } finally {
    await endSessions(inner, outer);
  }
});

// ─── cleanupSession ──────────────────────────────────────────────────────────

e2e('cleanupSession: session `p` ending (session_end) does NOT cancel the running call of session `p-b`, which then completes with its real result', async () => {
  const { inner, outer, innerWait, pages } = await pair('ca');
  try {
    outer.end();
    // p's tab is released by its end ...
    await until(async () => (await tabsWith(pages.outer)) === 0, { what: 'p\'s tab closed when p ended' });
    // ... and p-b's call keeps running.
    await sleep(STILL_RUNNING_MS);
    assert.deepEqual(inner.results(innerWait).map((r) => r.code ?? 'ok'), [], `p-b's call was answered after p ended: ${JSON.stringify(inner.results(innerWait))}`);
    assert.equal(await tabsWith(pages.inner), 1, 'p-b\'s tab is still open');
    await completesNormally(inner, innerWait, pages.inner, 'p-b after p ended');
  } finally {
    await endSessions(inner, outer);
  }
});

e2e('cleanupSession: `p` ending because its socket dropped (after the grace period) leaves `p-b`\'s running call alone too', async () => {
  // The lane's own grace period (2 s in the e2e build, 30 s on production timers, read from the harness, which reads
  // bridge-server/limits.js): p-b's wait must outlive it, so it runs for the grace period plus the usual 20 s.
  const graceMs = EFFECTIVE_LIMITS.SESSION_GRACE_MS;
  const { inner, outer, innerWait, pages } = await pair('cb', { waitMs: graceMs + 20000 });
  try {
    // No session_end: the connection just goes, and the bridge ends the session when the lane's grace period is over.
    outer.ws.terminate();
    await until(async () => (await tabsWith(pages.outer)) === 0, { what: 'p\'s tab closed when its grace period ran out', timeout: graceMs + 15000 });
    await sleep(STILL_RUNNING_MS / 2);
    assert.equal(inner.results(innerWait).length, 0, `p-b's call was answered after p's connection dropped: ${JSON.stringify(inner.results(innerWait))}`);
    await completesNormally(inner, innerWait, pages.inner, 'p-b after p dropped');
  } finally {
    await endSessions(inner, outer);
  }
});

// ─── takeControl ─────────────────────────────────────────────────────────────

const takeControlOf = async (sessionId) => {
  const answer = await bg('set_control_mode', { sessionId, data: 'user' });
  assert.equal(answer?.ok, true, `set_control_mode: ${JSON.stringify(answer)}`);
};

e2e('takeControl: the person taking control of `p` cancels p\'s own call and does NOT cancel the running call of session `p-b`, which then completes with its real result', async () => {
  const { inner, outer, innerWait, outerWait, pages } = await pair('ta');
  try {
    await takeControlOf('ta');
    await endsCancelled(outer, outerWait, 'p\'s own wait');
    await sleep(STILL_RUNNING_MS);
    assert.deepEqual(inner.results(innerWait).map((r) => r.code ?? 'ok'), [], `p-b's call was answered after the person took control of p: ${JSON.stringify(inner.results(innerWait))}`);
    assert.equal(await tabsWith(pages.inner), 1, 'p-b\'s tab is still open');
    await completesNormally(inner, innerWait, pages.inner, 'p-b after control of p was taken');
  } finally {
    await endSessions(inner, outer);
  }
});

e2e('takeControl (control): the person taking control of `p-b` DOES cancel its call, and `p`\'s call is not touched', async () => {
  const { inner, outer, innerWait, outerWait, pages } = await pair('tb');
  try {
    await takeControlOf('tb-b');
    await endsCancelled(inner, innerWait, 'p-b\'s own wait');
    await sleep(STILL_RUNNING_MS / 2);
    assert.equal(outer.results(outerWait).length, 0, 'p\'s call is still running');
    await completesNormally(outer, outerWait, pages.outer, 'p after control of p-b was taken');
  } finally {
    await endSessions(inner, outer);
  }
});

// ─── the cancel message ──────────────────────────────────────────────────────

e2e('cancel message: each session cancels only its own call; `p` naming `p-b`\'s call changes nothing (the bridge does not forward it), `p-b` cancelling its own call does', async () => {
  const { inner, outer, innerWait, outerWait, pages } = await pair('xa');
  try {
    outer.cancel(innerWait);
    outer.cancel(innerWait);
    await sleep(STILL_RUNNING_MS);
    assert.equal(inner.results(innerWait).length, 0, 'p naming p-b\'s call: p-b\'s call is untouched');
    assert.equal(outer.results(outerWait).length, 0, 'and p\'s own call too');
    // The legitimate cancels still work, with both sessions live.
    inner.cancel(innerWait);
    await endsCancelled(inner, innerWait, 'p-b cancelling its own call');
    await sleep(500);
    assert.equal(outer.results(outerWait).length, 0, 'p\'s call is still running after p-b cancelled its own');
    outer.cancel(outerWait);
    await endsCancelled(outer, outerWait, 'p cancelling its own call');
    assert.equal(await tabsWith(pages.inner), 1, 'a cancel does not close a tab');
  } finally {
    await endSessions(inner, outer);
  }
});

// ─── the cancel site, reached without the bridge ─────────────────────────────

/**
 * The bridge never forwards a cancel for another session's call (the C5 guard, tests/bridge.test.mjs), so
 * through the real bridge the extension's own owner check on a `cancel` frame cannot be reached: the test above passes
 * with that check reverted to the id prefix (measured, see artifacts/perf-wave2/log/TESTS-C2.md). This test removes the
 * bridge. A stand-in listens on the bridge port, accepts the extension's hello like the bridge does, starts two sessions
 * and sends the extension frames the real bridge would refuse to send: a cancel stamped `session: "q"` for `q-b`'s call.
 */
e2e('cancel (the extension alone, behind a stand-in bridge): a cancel stamped with session `q` naming `q-b`\'s call does NOT cancel it; one stamped `q-b` does', async () => {
  const { WebSocketServer } = require('ws');
  await stack.stopBridge();
  const server = new WebSocketServer({ host: '127.0.0.1', port: stack.bridgePort });
  const frames = [];
  let conn = null;
  server.on('connection', (ws) => {
    conn = ws;
    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      frames.push(frame);
      if (frame.type === 'hello') {
        ws.send(JSON.stringify({ type: 'event', event: 'connected', data: { profile: { id: 'stand-in', label: 'Stand-in' }, profiles: 1, profilesList: [] } }));
      }
    });
  });
  const send = (frame) => conn.send(JSON.stringify(frame));
  const result = (id, timeout = 10000) => until(() => frames.find((f) => f.type === 'result' && f.id === id), { what: `the result of ${id}`, timeout, interval: 25 });
  try {
    await until(() => frames.some((f) => f.type === 'hello' && f.role === 'extension'), { what: 'the extension to connect to the stand-in', timeout: 30000, interval: 100 });
    await sleep(300);
    for (const session of ['q', 'q-b']) send({ type: 'session_start', session, name: session });
    await sleep(300);
    const pages = { q: 's=cx-q', 'q-b': 's=cx-qb' };
    for (const session of ['q-b', 'q']) {
      const id = `${session}-n1`;
      send({ type: 'action', action: 'navigate', id, session, params: { url: `${base}/phaseC/late-text.html?${pages[session]}` } });
      const nav = await result(id);
      assert.equal(nav.success, true, `${session} navigate: ${JSON.stringify(nav.error ?? nav.data?.summary)}`);
    }

    // A wait of q-b's is running; q "cancels" it: the frame says session q, the id starts with "q-".
    send({ type: 'action', action: 'wait_for', id: 'q-b-w1', session: 'q-b', params: { text: 'Late arrival ready', timeoutMs: 20000 } });
    await sleep(600);
    send({ type: 'cancel', id: 'q-b-w1', session: 'q' });
    send({ type: 'cancel', id: 'q-b-w1', session: 'q' });
    await sleep(STILL_RUNNING_MS);
    assert.equal(frames.filter((f) => f.type === 'result' && f.id === 'q-b-w1').length, 0, 'q cannot cancel q-b\'s call, whatever the id looks like');
    assert.equal(await stack.pageEval(pages['q-b'], 'window.reveal()'), true);
    const finished = await result('q-b-w1');
    assert.equal(finished.success, true, `the wait completed: ${JSON.stringify({ code: finished.code, error: finished.error })}`);
    assert.equal(finished.session, 'q-b');

    // The owner's own cancel, same frame shape, does cancel.
    send({ type: 'action', action: 'wait_for', id: 'q-b-w2', session: 'q-b', params: { text: 'Never on this page', timeoutMs: 20000 } });
    await sleep(600);
    assert.equal(frames.filter((f) => f.type === 'result' && f.id === 'q-b-w2').length, 0, 'the second wait is running');
    send({ type: 'cancel', id: 'q-b-w2', session: 'q-b' });
    const cancelled = await result('q-b-w2', 6000);
    assert.equal(cancelled.code, 'CANCELLED', `the owner's cancel ended it: ${JSON.stringify({ code: cancelled.code, error: cancelled.error })}`);
    assert.equal(cancelled.session, 'q-b');

    // A cancel for an id nobody is running, or another session's finished id, is harmless.
    send({ type: 'cancel', id: 'q-b-w1', session: 'q' });
    send({ type: 'cancel', id: 'q-zzz', session: 'q' });
    send({ type: 'cancel', id: 'q-b-w2', session: 'nobody' });
    await sleep(300);
    for (const session of ['q', 'q-b']) send({ type: 'session_end', session });
    await sleep(500);
  } finally {
    for (const ws of server.clients) ws.terminate();
    await new Promise((resolve) => server.close(resolve));
    await stack.restartBridge();
  }
});

// ─── navigation: a cancelled call whose tab is gone says CANCELLED ───────────

/**
 * src/actions/navigation.ts: when the tab is gone after the navigation (no page state) and the call's signal was aborted,
 * the result is CANCELLED, not NO_ACTIVE_TAB. That branch is reached when the finish lands AFTER the load wait ended and
 * while the call reads the page's load info: the page (phaseC/block-after-load.html) keeps its main thread busy for 1.6 s
 * right after the load event, so the call sits in that read for about a second, and the finish closes the tab under it.
 */
e2e('navigation: close-all while browser_navigate reads the load info of a page that blocks after load ends CANCELLED, not NO_ACTIVE_TAB', async (t) => {
  const outcomes = [];
  const wrong = [];
  const session = await agent('nv');
  try {
    let round = 0;
    for (const delay of [450, 650, 850, 1050]) {
      const marker = `s=nv-r${round}`;
      const first = session.call('navigate', `n${round}a`, { url: `${base}/phaseC/late-text.html?${marker}-first` });
      assert.equal((await session.result(first)).success, true);
      const slow = session.call('navigate', `n${round}b`, { url: `${base}/phaseC/block-after-load.html?${marker}&ms=1600` });
      const started = Date.now();
      await sleep(delay);
      const finish = session.call('finish_task', `f${round}`);
      const [result, done] = await Promise.all([session.result(slow), session.result(finish)]);
      const code = result.success ? 'ok' : result.code;
      outcomes.push(`@${delay} ms: ${code} after ${Date.now() - started} ms`);
      assert.equal(done.success, true, `finish_task: ${JSON.stringify(done.error)}`);
      if (code !== 'CANCELLED') wrong.push(`@${delay} ms: ${code}: ${result.data?.summary ?? result.error}`);
      await until(async () => (await tabsWith(marker)) === 0, { what: 'the session\'s tabs closed' });
      round += 1;
    }
    t.diagnostic(outcomes.join(' | '));
    assert.deepEqual(wrong, [], `${wrong.length} of ${round} navigations did not end CANCELLED`);
  } finally {
    await endSessions(session);
  }
});
}
