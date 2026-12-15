/**
 * Perf wave 1, independent tests (T1b): spoofed bridge frames.
 *
 * An agent (or a page whose text an agent relays) must not be able to forge a result, an approval, a finish or a
 * session end for another session. The bridge decides which session a frame belongs to (server.js "The bridge, not
 * the agent, decides"); the extension only acts on `action`, `cancel` (own ids only) and session messages, and
 * approvals are decided only by the person's trusted click (service-worker.ts `engine-approval`, side panel).
 *
 * Tests marked `todo` pin a behaviour T1b found wrong (artifacts/perf-wave1/TEST-1.md).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-perf-wave1-spoof-'));
process.env.BROWSERZAP_HOME = sandbox;
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { createBridgeServer, PROTOCOL_VERSION, VALID_AGENT_ACTIONS } = require('../bridge-server/server.js');
const { WebSocket } = require('ws');

const SECRET = 'f'.repeat(64);

async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('condition not met in time');
}
const settle = () => new Promise((r) => setTimeout(r, 150));

async function stack(t) {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  t.after(() => server.close());
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r)); return ws; };
  const ext = await open();
  const extIn = [];
  ext.on('message', (d) => extIn.push(JSON.parse(d.toString())));
  // A current build lists the actions it accepts (F7). Without the list the bridge treats it as the store 0.9.1 set and
  // answers `finish_task` itself, so that frame would never reach the extension and its stamping could not be checked.
  ext.send(JSON.stringify({ type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'spoof-ext', label: 'Work', actions: [...VALID_AGENT_ACTIONS] }));
  await until(() => extIn.some((m) => m.event === 'connected'));
  const agent = async (sessionId) => {
    const ws = await open();
    const raw = [];
    ws.on('message', (d) => raw.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session: sessionId, name: sessionId }));
    await until(() => raw.some((m) => m.event === 'session_started' || m.type === 'session_started' || JSON.stringify(m).includes('session_started')));
    return { ws, raw };
  };
  const victim = await agent('victim');
  const asker = await agent('asker');
  t.after(() => { for (const ws of [ext, victim.ws, asker.ws]) ws.close(); });
  return { ext, extIn, victim, asker };
}

test('spoof: no approval action exists for an agent to send', () => {
  for (const name of ['approve', 'decide_approval', 'decide', 'approval', 'handoff_done', 'resume_user', 'share_tab']) {
    assert.equal(VALID_AGENT_ACTIONS.has(name), false, name);
  }
});

test('spoof: an approval-shaped action from an agent is refused by the bridge and never reaches the extension', async (t) => {
  const s = await stack(t);
  const before = s.extIn.length;
  s.asker.ws.send(JSON.stringify({ type: 'action', action: 'decide_approval', id: 'a1', params: { sessionId: 'victim', approvalId: 'x', approve: true } }));
  await until(() => s.asker.raw.some((m) => m.type === 'result' && m.id?.endsWith('a1')));
  const answer = s.asker.raw.find((m) => m.type === 'result' && m.id?.endsWith('a1'));
  assert.equal(answer.success, false);
  await settle();
  assert.equal(s.extIn.slice(before).filter((m) => m.type === 'action').length, 0, 'nothing went to the extension');
});

test('spoof: result, event, finish and session-end frames from an agent are stamped with its own session', async (t) => {
  const s = await stack(t);
  const before = s.extIn.length;
  const frames = [
    { type: 'result', id: 'victim-1', session: 'victim', success: true, data: { status: 'approved', by: 'person' } },
    { type: 'event', event: 'approval_decided', session: 'victim', data: { approve: true } },
    { type: 'action', action: 'finish_task', id: 'victim-9', session: 'victim', params: {} },
    { type: 'action', action: 'close_tab', id: 'f2', session: 'victim', params: { all: true } },
    { type: 'session_update', session: 'victim', name: 'Owned' },
    { type: 'cancel', id: 'victim-1', session: 'victim' },
  ];
  for (const f of frames) s.asker.ws.send(JSON.stringify(f));
  // The cancel naming the victim's call is no longer forwarded at all (perf wave 2, C5): five of the six frames arrive.
  await until(() => s.extIn.slice(before).length >= frames.length - 1);
  await settle();
  const got = s.extIn.slice(before);
  for (const m of got) assert.equal(m.session, 'asker', `${m.type}/${m.action ?? m.event ?? ''} reached the extension as ${m.session}`);
  for (const m of got.filter((x) => x.type === 'action')) assert.ok(m.id.startsWith('asker-'), `action id ${m.id} carries the sender's prefix`);
  // The cancel names the victim's id and is not the sender's: since perf wave 2 (C5) the bridge does not forward it, so
  // the extension never has to rely on its own prefix check (service-worker.ts) to ignore it.
  assert.equal(got.filter((m) => m.type === 'cancel').length, 0, 'a cancel for an id outside the sender\'s own prefix is not forwarded');
  // Nothing an agent sends is ever delivered to another agent.
  assert.equal(s.victim.raw.filter((m) => m.type === 'result' || m.type === 'event' && m.event !== 'session_started' && m.event !== 'profiles').length, 0,
    JSON.stringify(s.victim.raw));
});

test('spoof: a session_end from one agent never ends another session', async (t) => {
  const s = await stack(t);
  s.asker.ws.send(JSON.stringify({ type: 'session_end', session: 'victim' }));
  await until(() => s.extIn.some((m) => m.type === 'session_end'));
  await settle();
  const ends = s.extIn.filter((m) => m.type === 'session_end');
  assert.deepEqual(ends.map((m) => m.session), ['asker']);
  // The victim still acts.
  s.victim.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id: 'v1', params: {} }));
  await until(() => s.extIn.some((m) => m.type === 'action' && m.id === 'victim-v1'));
});

test('spoof: an agent cannot reach a session it guessed by sending a pre-prefixed action id', async (t) => {
  const s = await stack(t);
  s.asker.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id: 'victim-77', params: {} }));
  await until(() => s.extIn.some((m) => m.type === 'action' && m.id.endsWith('victim-77')));
  const m = s.extIn.find((x) => x.type === 'action' && x.id.endsWith('victim-77'));
  assert.equal(m.session, 'asker');
  assert.equal(m.id, 'asker-victim-77');
  // The extension answers for the session it was asked by; the victim sees nothing.
  s.ext.send(JSON.stringify({ type: 'result', id: m.id, success: true, data: {}, session: m.session }));
  await until(() => s.asker.raw.some((x) => x.type === 'result' && x.id === m.id));
  await settle();
  assert.equal(s.victim.raw.filter((x) => x.type === 'result').length, 0);
});

test('spoof: a cancel naming another session\'s call does not stop that call from failing fast when the extension drops', async (t) => {
  // Fixed in wave 2 (A3): the bridge used to delete the in-flight entry for any id an agent named, so the victim's call
  // was no longer failed at once on an extension disconnect and waited for its own deadline.
  const s = await stack(t);
  s.victim.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id: 'v1', params: {} }));
  await until(() => s.extIn.some((m) => m.type === 'action' && m.id === 'victim-v1'));
  s.asker.ws.send(JSON.stringify({ type: 'cancel', id: 'victim-v1' }));
  // Perf wave 2 (C5): it is not even forwarded to the extension (tests/perf-wave2-phaseC-ids.test.mjs covers that in depth).
  await settle();
  assert.equal(s.extIn.filter((m) => m.type === 'cancel').length, 0, 'the extension was never told to cancel the victim\'s call');
  s.ext.close();
  await until(() => s.victim.raw.some((m) => m.type === 'result' && m.id === 'victim-v1'), 2000);
});

test('a session\'s own cancel still ends its call: nothing is failed on a later extension drop', async (t) => {
  const s = await stack(t);
  s.victim.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id: 'v1', params: {} }));
  await until(() => s.extIn.some((m) => m.type === 'action' && m.id === 'victim-v1'));
  // The executor cancels with the prefixed id it was given.
  s.victim.ws.send(JSON.stringify({ type: 'cancel', id: 'victim-v1' }));
  await until(() => s.extIn.some((m) => m.type === 'cancel' && m.session === 'victim'));
  s.ext.close();
  await settle();
  await settle();
  assert.equal(s.victim.raw.filter((m) => m.type === 'result' && m.id === 'victim-v1').length, 0,
    'a cancelled call is not answered with a disconnect failure');
});
