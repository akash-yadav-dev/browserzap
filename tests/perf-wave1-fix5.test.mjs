/**
 * Perf wave 1, fix round 5 (independent tests): the bridge's actions gate (F7).
 *
 * The store 0.9.1 extension drops an action it does not know WITHOUT answering, so forwarding `finish_task`
 * (browser_close_tab { all: true }) to it cost the agent its whole 45 s deadline (REALBROWSER-FINDINGS F7). A current
 * build lists the actions it accepts in its hello (`actions`); the bridge answers UNSUPPORTED at once for any other
 * action, and treats a build that sends no list as the 0.9.1 set. On that answer, the MCP server closes only the
 * helper tabs the old build can close itself (artifacts/perf-wave1/FIXES-5.md).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-perf-wave1-fix5-'));
process.env.BROWSERZAP_HOME = sandbox;
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { createBridgeServer, PROTOCOL_VERSION, VALID_AGENT_ACTIONS } = require('../bridge-server/server.js');
const { WebSocket } = require('ws');
const { startStdioStack } = await import('./helpers/stdio-stack.mjs');

const SECRET = 'e'.repeat(64);
const STORE_ID = 'bbnmhaonicbmljhbahimpgfafbjoijpe';

async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('condition not met in time');
}
const settle = () => new Promise((r) => setTimeout(r, 200));

/** A bridge, one fake extension with the given hello fields, and one agent. */
async function gateStack(t, hello) {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  t.after(() => server.close());
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r)); return ws; };
  const ext = await open();
  const extIn = [];
  ext.on('message', (d) => {
    const m = JSON.parse(d.toString());
    extIn.push(m);
    // A real extension answers what it is sent; an answer proves the frame was forwarded.
    if (m.type === 'action') ext.send(JSON.stringify({ type: 'result', id: m.id, session: m.session, success: true, data: { state: 'completed', summary: 'done', evidence: {} } }));
  });
  ext.send(JSON.stringify({ type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'fix5-ext', label: 'Private', ...hello }));
  await until(() => extIn.some((m) => m.event === 'connected'));
  const ws = await open();
  const raw = [];
  ws.on('message', (d) => raw.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session: 'agent1', name: 'agent1' }));
  await until(() => raw.some((m) => m.type === 'session_started'));
  t.after(() => { ext.close(); ws.close(); });
  const ask = async (action, id, params = {}) => {
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: 'action', action, id, params }));
    const answer = await until(() => raw.find((m) => m.type === 'result' && m.id?.endsWith(id)));
    return { answer, ms: Date.now() - t0 };
  };
  const forwarded = (action) => extIn.filter((m) => m.type === 'action' && m.action === action);
  return { ask, forwarded, extIn };
}

test('actions gate: a hello without `actions` (store 0.9.1) gets UNSUPPORTED for finish_task at once, and it is not forwarded', async (t) => {
  const s = await gateStack(t, { extensionId: STORE_ID, extensionVersion: '0.9.1' });
  const { answer, ms } = await s.ask('finish_task', 'f1');
  assert.equal(answer.success, false);
  assert.equal(answer.code, 'UNSUPPORTED');
  assert.equal(answer.data?.state, 'needs_user');
  assert.equal(answer.data?.evidence?.unsupportedAction, 'finish_task');
  assert.equal(answer.data?.evidence?.extensionVersion, '0.9.1');
  assert.match(answer.error, /0\.9\.1/);
  assert.match(answer.error, /does not support finish_task; nothing was done/);
  assert.ok(ms < 1000, `answered in ${ms} ms`);
  await settle();
  assert.equal(s.forwarded('finish_task').length, 0, 'finish_task never reached the extension');
  // Every 0.9.1 action is still forwarded to that build.
  for (const action of ['navigate', 'click', 'fill', 'dialogs', 'list_tabs', 'close_tab']) {
    const r = await s.ask(action, `ok-${action}`);
    assert.equal(r.answer.success, true, action);
    assert.equal(s.forwarded(action).length, 1, `${action} forwarded`);
  }
});

test('actions gate: a hello whose `actions` lists finish_task gets it forwarded', async (t) => {
  const s = await gateStack(t, { extensionVersion: '0.9.1', actions: [...VALID_AGENT_ACTIONS] });
  const { answer } = await s.ask('finish_task', 'f1');
  assert.equal(answer.success, true);
  assert.equal(s.forwarded('finish_task').length, 1);
});

test('actions gate: the listed actions are what counts, not the version; unknown names in the list are ignored', async (t) => {
  // A build that lists actions but not finish_task is refused it, whatever version it reports.
  const s = await gateStack(t, { extensionVersion: '9.9.9', actions: ['status', 'navigate', 'decide_approval', 42] });
  const refused = await s.ask('finish_task', 'f1');
  assert.equal(refused.answer.code, 'UNSUPPORTED');
  assert.equal(refused.answer.data?.evidence?.unsupportedAction, 'finish_task');
  // An action in the 0.9.1 set but missing from this build's own list is refused too (its list wins).
  const click = await s.ask('click', 'c1');
  assert.equal(click.answer.code, 'UNSUPPORTED');
  const nav = await s.ask('navigate', 'n1');
  assert.equal(nav.answer.success, true);
  await settle();
  assert.deepEqual(s.extIn.filter((m) => m.type === 'action').map((m) => m.action), ['navigate']);
});

test('actions gate: a 0.9.0 build still gets the NEEDS_0_9_1 message for har, and finish_task is refused too', async (t) => {
  const s = await gateStack(t, { extensionId: STORE_ID, extensionVersion: '0.9.0' });
  const har = await s.ask('har', 'h1');
  assert.equal(har.answer.code, 'UNSUPPORTED');
  assert.match(har.answer.error, /har needs BrowserZap 0\.9\.1 in Chrome/);
  const fin = await s.ask('finish_task', 'f1');
  assert.equal(fin.answer.code, 'UNSUPPORTED');
  await settle();
  assert.equal(s.extIn.filter((m) => m.type === 'action').length, 0);
});

test('actions gate: a reconnect without `actions` does not keep the list of the earlier connection', async (t) => {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  t.after(() => server.close());
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r)); return ws; };
  const connectExt = async (extra) => {
    const ws = await open();
    const inbox = [];
    ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({ type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'same-profile', label: 'Work', ...extra }));
    await until(() => inbox.some((m) => m.event === 'connected'));
    return { ws, inbox };
  };
  const first = await connectExt({ extensionVersion: '0.9.1', actions: [...VALID_AGENT_ACTIONS] });
  first.ws.close();
  await settle();
  const second = await connectExt({ extensionVersion: '0.9.1' });
  t.after(() => second.ws.close());
  const agent = await open();
  t.after(() => agent.close());
  const raw = [];
  agent.on('message', (d) => raw.push(JSON.parse(d.toString())));
  agent.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session: 'a2', name: 'a2' }));
  await until(() => raw.some((m) => m.type === 'session_started'));
  agent.send(JSON.stringify({ type: 'action', action: 'finish_task', id: 'f1', params: {} }));
  const answer = await until(() => raw.find((m) => m.type === 'result' && m.id?.endsWith('f1')));
  assert.equal(answer.code, 'UNSUPPORTED');
  await settle();
  assert.equal(second.inbox.filter((m) => m.type === 'action').length, 0);
});

// ─── browser_close_tab { all: true } through the real MCP server on an old build ─────────────────────────────────

const TABS = [
  { id: 11, url: 'http://127.0.0.1:8788/a.html', title: 'A', active: true, role: 'main' },
  { id: 12, url: 'http://127.0.0.1:8788/b.html', title: 'B', active: false, role: 'helper' },
  { id: 13, url: 'http://127.0.0.1:8788/c.html', title: 'C', active: false, role: 'shared' },
  { id: 14, url: 'http://127.0.0.1:8788/d.html', title: 'D', active: false, role: 'workspace', workspace: 'Mine' },
  { id: 15, url: 'http://127.0.0.1:8788/e.html', title: 'E', active: false, role: 'shared-available' },
];

/** A fake 0.9.1 extension: answers list_tabs with TABS and close_tab with ok (or every action with `fail`). */
function oldBuild({ fail } = {}) {
  return (msg, reply) => {
    if (fail) return reply({ success: false, code: fail, error: 'The user currently has control of this session.', data: { state: 'needs_user', summary: 'The user currently has control of this session.', evidence: {} } });
    if (msg.action === 'list_tabs') return reply({ success: true, data: { state: 'completed', summary: `${TABS.length} tab(s)`, evidence: {}, tabs: TABS } });
    if (msg.action === 'close_tab') return reply({ success: true, data: { state: 'completed', summary: 'Closed the tab.', evidence: {} } });
    return reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} } });
  };
}

test('close-all on a build without `actions`: one close_tab per helper only, UNSUPPORTED/needs_user, fast', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: oldBuild(), hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' } });
  t.after(() => s.stop());
  const t0 = Date.now();
  const { envelope } = await s.call('browser_close_tab', { all: true });
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `answered in ${ms} ms`);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'UNSUPPORTED');
  assert.equal(envelope.state, 'needs_user');
  assert.equal(envelope.evidence.finished, false);
  assert.equal(envelope.evidence.closed, 1);
  assert.deepEqual(envelope.evidence.closedTabIds, [12]);
  // Main, shared and workspace stay; a tab only offered to the session is not one of its tabs.
  assert.deepEqual(envelope.evidence.keptTabIds, [11, 13, 14]);
  assert.equal(envelope.evidence.kept, 3);
  assert.equal(envelope.evidence.unsupportedAction, 'finish_task');
  assert.equal(envelope.evidence.extensionVersion, '0.9.1');
  // C1 (perf wave 2): the release counts sit at the TOP LEVEL of the envelope, where a current extension's answer puts
  // them, and a copy stays in `evidence` for agents that read it there. The two are the same values.
  assert.equal(envelope.finished, false);
  assert.equal(envelope.closed, 1);
  assert.equal(envelope.kept, 3);
  assert.deepEqual(envelope.closedTabIds, [12]);
  assert.deepEqual(envelope.keptTabIds, [11, 13, 14]);
  for (const key of ['finished', 'closed', 'kept', 'closedTabIds', 'keptTabIds']) {
    assert.deepEqual(envelope[key], envelope.evidence[key], `top-level ${key} equals the copy in evidence`);
  }
  assert.match(envelope.summary, /^Closed 1 helper tab\(s\)\. The BrowserZap extension in Chrome \(0\.9\.1\) is too old to close the main tab/);
  assert.match(envelope.nextAction, /Do not repeat this call/);
  const actions = s.received.filter((m) => m.type === 'action');
  assert.equal(actions.filter((m) => m.action === 'finish_task').length, 0, 'finish_task never reached the old build');
  assert.deepEqual(actions.filter((m) => m.action === 'close_tab').map((m) => m.params?.tabId), [12]);
});

test('close-all on a build without `actions` while the person has control: refused, nothing closed', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: oldBuild({ fail: 'USER_ACTION_REQUIRED' }), hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' } });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'USER_ACTION_REQUIRED');
  assert.equal(s.received.filter((m) => m.type === 'action' && m.action === 'close_tab').length, 0);
});

test('close-all on a build with no helper tab to close: closed 0, the main tab kept, counts at the top level and in evidence', async (t) => {
  const onlyMain = [{ id: 11, url: 'http://127.0.0.1:8788/a.html', title: 'A', active: true, role: 'main' }];
  const s = await startStdioStack({
    sandbox, hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' },
    onAction: (msg, reply) => reply(msg.action === 'list_tabs'
      ? { success: true, data: { state: 'completed', summary: '1 tab(s)', evidence: {}, tabs: onlyMain } }
      : { success: true, data: { state: 'completed', summary: 'ok', evidence: {} } }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.error.code, 'UNSUPPORTED');
  assert.deepEqual([envelope.finished, envelope.closed, envelope.kept, envelope.closedTabIds, envelope.keptTabIds], [false, 0, 1, [], [11]]);
  assert.deepEqual([envelope.evidence.finished, envelope.evidence.closed, envelope.evidence.kept, envelope.evidence.closedTabIds, envelope.evidence.keptTabIds], [false, 0, 1, [], [11]]);
  assert.doesNotMatch(envelope.summary, /^Closed 0/);
});

test('close-all on a current extension: finished, closed, kept and the tab ids are at the top level of the envelope (docs/TOOL_CONTRACT.md)', async (t) => {
  // The shape the real service worker sends: the release counts are the answer's own fields, next to `state` and `summary`.
  const s = await startStdioStack({
    sandbox, hello: { extensionVersion: '0.9.3', actions: [...VALID_AGENT_ACTIONS] },
    onAction: (msg, reply) => reply({
      success: true,
      data: { state: 'completed', summary: 'Task finished: closed 2 tab(s), kept 1 for the person (ungrouped, with a note).', evidence: {}, finished: true, closed: 2, kept: 1, closedTabIds: [21, 22], keptTabIds: [23] },
    }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, true);
  assert.equal(envelope.finished, true);
  assert.equal(envelope.closed, 2);
  assert.equal(envelope.kept, 1);
  assert.deepEqual(envelope.closedTabIds, [21, 22]);
  assert.deepEqual(envelope.keptTabIds, [23]);
  // The old-extension answer has the same top-level shape, so an agent reads one place for both.
  assert.deepEqual(Object.keys(envelope).filter((k) => ['finished', 'closed', 'kept', 'closedTabIds', 'keptTabIds'].includes(k)).sort(), ['closed', 'closedTabIds', 'finished', 'kept', 'keptTabIds']);
});

test('close-all on a build that lists finish_task: finish_task is sent, no helper-only path', async (t) => {
  const s = await startStdioStack({
    sandbox, hello: { extensionVersion: '0.9.1', actions: [...VALID_AGENT_ACTIONS] },
    onAction: (msg, reply) => reply({ success: true, data: { state: 'completed', summary: 'Finished: closed 2 tab(s).', evidence: { finished: true, closed: 2, kept: 0 } } }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, true);
  assert.equal(envelope.evidence.finished, true);
  assert.deepEqual(s.received.filter((m) => m.type === 'action').map((m) => m.action), ['finish_task']);
});
