/**
 * Perf wave 2, Phase C5 (0.9.3): independent tests for call ids and cancels across sessions in bridge-server/server.js.
 *
 * Written from the contract, not from the code:
 *  (i)  a `cancel` is forwarded to the extension only for an id that starts with `${sender's session}-` and is not the id
 *       of another session's in-flight or queued call. The extension matches a cancel on the id's prefix, so session `a`
 *       naming `a-b-1` (a call of session `a-b`) would otherwise stop another session's call;
 *  (ii) an `action` whose final id is already used by ANOTHER session's in-flight or queued call is refused with
 *       INVALID_ARGUMENT, and the call that was there first is unharmed. Session `a` + id `b-1` and session `a-b` + id `1`
 *       both become `a-b-1`.
 *
 * A scripted extension holds every call until the test answers it, so "in flight" is a state the test controls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-perf-wave2-phaseC-ids-'));
process.env.BROWSERZAP_HOME = sandbox;
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { createBridgeServer, PROTOCOL_VERSION, VALID_AGENT_ACTIONS } = require('../bridge-server/server.js');
const { WebSocket } = require('ws');

const SECRET = 'c'.repeat(64);

async function until(fn, ms = 3000, what = 'condition') {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`${what} not met in time`);
}
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

/** A bridge; `connectExtension` is separate so a test can queue calls before any extension exists. */
async function bridge(t) {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  const sockets = [];
  t.after(() => { for (const ws of sockets) ws.close(); server.close(); });
  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    sockets.push(ws);
    await new Promise((resolve) => ws.on('open', resolve));
    return ws;
  };

  /** A scripted extension: records every frame and answers nothing until `answer` is called. */
  async function connectExtension() {
    const ws = await open();
    const inbox = [];
    ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({
      type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome',
      instanceId: 'c5-ext', label: 'Work', actions: [...VALID_AGENT_ACTIONS],
    }));
    await until(() => inbox.some((m) => m.event === 'connected'), 3000, 'extension connected');
    return {
      ws,
      inbox,
      actions: () => inbox.filter((m) => m.type === 'action'),
      cancels: () => inbox.filter((m) => m.type === 'cancel'),
      /** Answer a call the way the real extension does: the result carries the session the action was stamped with. */
      answer(id) {
        const call = inbox.find((m) => m.type === 'action' && m.id === id);
        assert.ok(call, `the extension was sent ${id}`);
        ws.send(JSON.stringify({ type: 'result', id, session: call.session, success: true, data: { state: 'completed', summary: `done ${id}`, evidence: {} } }));
      },
    };
  }

  async function connectAgent(session) {
    const ws = await open();
    const raw = [];
    ws.on('message', (d) => raw.push(JSON.parse(d.toString())));
    ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session, name: session }));
    const started = await until(() => raw.find((m) => m.type === 'session_started'), 3000, `session ${session} started`);
    assert.equal(started.session, session, 'the bridge gave the session the id that was asked for');
    return {
      ws,
      raw,
      send: (frame) => ws.send(JSON.stringify(frame)),
      action: (id, action = 'click') => ws.send(JSON.stringify({ type: 'action', action, id, params: {} })),
      cancel: (id) => ws.send(JSON.stringify({ type: 'cancel', id })),
      results: (id) => raw.filter((m) => m.type === 'result' && m.id === id),
    };
  }

  return { connectExtension, connectAgent, open };
}

// ─── (ii) the id collision ───────────────────────────────────────────────────────────────────────────────────────

test('C5(ii): `a` + `b-1` against an in-flight `a-b` + `1`: refused INVALID_ARGUMENT, the first call is unharmed and still answered', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');

  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'), 3000, 'a-b-1 reached the extension');

  a.action('b-1');
  const refused = await until(() => a.results('a-b-1')[0], 3000, 'a refusal for session a');
  assert.equal(refused.success, false);
  assert.equal(refused.code, 'INVALID_ARGUMENT');
  assert.equal(refused.session, 'a');
  assert.match(refused.error, /already in use by another session/);

  await settle();
  assert.equal(ext.actions().filter((m) => m.id === 'a-b-1').length, 1, 'the colliding call was never sent to the extension');
  assert.equal(ab.results('a-b-1').length, 0, 'the first call has not been answered or failed by the refusal');

  // The first call is unharmed: its answer goes to ITS agent, not to the refused one.
  ext.answer('a-b-1');
  const done = await until(() => ab.results('a-b-1')[0], 3000, 'the first call answered');
  assert.equal(done.success, true);
  assert.equal(done.data.summary, 'done a-b-1');
  assert.equal(a.results('a-b-1').length, 1, 'session a only ever saw its own refusal');
});

test('C5(ii): the other order (`a` + `b-1` in flight first, then `a-b` + `1`): the later call is refused, the first is unharmed', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  const ab = await b.connectAgent('a-b');

  a.action('b-1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'), 3000, 'a-b-1 reached the extension');
  assert.equal(ext.actions().find((m) => m.id === 'a-b-1').session, 'a', 'it is session a\'s call');

  ab.action('1');
  const refused = await until(() => ab.results('a-b-1')[0], 3000, 'a refusal for session a-b');
  assert.equal(refused.code, 'INVALID_ARGUMENT');
  assert.equal(refused.session, 'a-b');
  await settle();
  assert.equal(ext.actions().filter((m) => m.id === 'a-b-1').length, 1);

  ext.answer('a-b-1');
  const done = await until(() => a.results('a-b-1')[0], 3000, 'the first call answered');
  assert.equal(done.success, true);
  assert.equal(ab.results('a-b-1').length, 1, 'session a-b only ever saw its own refusal');
});

test('C5(ii): an agent that names the colliding id in full (`a` + `a-b-1`) is refused the same way', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'));
  a.action('a-b-1');
  const refused = await until(() => a.results('a-b-1')[0]);
  assert.equal(refused.code, 'INVALID_ARGUMENT');
  await settle();
  assert.equal(ext.actions().filter((m) => m.id === 'a-b-1').length, 1);
});

test('C5(ii): a collision with a call still QUEUED for the extension is refused too, and the queued call is delivered once, intact', async (t) => {
  const b = await bridge(t);
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  // No extension yet: both sessions are unbound, so the calls wait in the bridge's queue.
  ab.action('1');
  await settle(150);
  a.action('b-1');
  const refused = await until(() => a.results('a-b-1')[0], 3000, 'a refusal while the first call is queued');
  assert.equal(refused.code, 'INVALID_ARGUMENT');
  assert.equal(refused.session, 'a');

  const ext = await b.connectExtension();
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'), 3000, 'the queued call was delivered');
  await settle();
  const delivered = ext.actions().filter((m) => m.id === 'a-b-1');
  assert.equal(delivered.length, 1, 'delivered once');
  assert.equal(delivered[0].session, 'a-b', 'as session a-b\'s call');
  ext.answer('a-b-1');
  assert.equal((await until(() => ab.results('a-b-1')[0])).success, true);
});

test('C5(ii): the same session may reuse its own id (that is not another session\'s call), and a finished id is free again', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');

  ab.action('1');
  await until(() => ext.actions().filter((m) => m.id === 'a-b-1').length === 1);
  ab.action('1'); // the same session again: not refused by the cross-session rule
  await until(() => ext.actions().filter((m) => m.id === 'a-b-1').length === 2, 3000, 'own repeat forwarded');
  assert.equal(ab.results('a-b-1').filter((m) => m.code === 'INVALID_ARGUMENT').length, 0);

  // Once answered, nobody holds the id: another session can use it.
  ext.answer('a-b-1');
  await until(() => ab.results('a-b-1').length >= 1);
  ext.answer('a-b-1');
  await until(() => ab.results('a-b-1').length >= 2);
  a.action('b-1');
  await until(() => ext.actions().filter((m) => m.id === 'a-b-1').length === 3, 3000, 'the freed id was forwarded for session a');
  assert.equal(a.results('a-b-1').filter((m) => m.code === 'INVALID_ARGUMENT').length, 0);
});

test('C5(ii): two sessions with unrelated ids behave as before (both forwarded, each answered to its own agent)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const one = await b.connectAgent('alpha');
  const two = await b.connectAgent('beta');
  one.action('1');
  two.action('1');
  await until(() => ext.actions().length === 2, 3000, 'both calls forwarded');
  assert.deepEqual(ext.actions().map((m) => [m.id, m.session]).sort(), [['alpha-1', 'alpha'], ['beta-1', 'beta']]);
  ext.answer('beta-1');
  ext.answer('alpha-1');
  assert.equal((await until(() => one.results('alpha-1')[0])).data.summary, 'done alpha-1');
  assert.equal((await until(() => two.results('beta-1')[0])).data.summary, 'done beta-1');
  assert.equal(one.results('beta-1').length + two.results('alpha-1').length, 0, 'no answer crossed over');
});

// ─── (i) cancel ──────────────────────────────────────────────────────────────────────────────────────────────────

test('C5(i): a session\'s own cancel is forwarded to the extension, and the call is no longer failed when the extension drops', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  a.action('x');
  await until(() => ext.actions().some((m) => m.id === 'a-x'));
  a.cancel('a-x');
  const frame = await until(() => ext.cancels()[0], 3000, 'the cancel reached the extension');
  assert.equal(frame.id, 'a-x');
  assert.equal(frame.session, 'a');
  // The call is over for the agent: an extension drop must not report a disconnect for it.
  ext.ws.close();
  await settle(400);
  assert.equal(a.results('a-x').length, 0, 'a cancelled call is not answered with a disconnect failure');
});

test('C5(i): a session whose id contains "-" cancels its own call (`a-b` cancels `a-b-1`): forwarded', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'));
  ab.cancel('a-b-1');
  const frame = await until(() => ext.cancels()[0]);
  assert.equal(frame.id, 'a-b-1');
  assert.equal(frame.session, 'a-b');
});

test('C5(i): session `a` naming `a-b-1` while `a-b`\'s call is in flight: not forwarded, and the in-flight entry stays (a drop still fails it fast)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'));

  a.cancel('a-b-1');
  a.cancel('a-b-1');
  await settle(400);
  assert.equal(ext.cancels().length, 0, 'the extension was never told to cancel a-b-1 (it would match it on the prefix "a-")');
  // A bystander session that prefixes nothing is not forwarded either.
  const other = await b.connectAgent('zed');
  other.cancel('a-b-1');
  await settle(250);
  assert.equal(ext.cancels().length, 0);

  // The entry was not deleted: when the extension drops, a-b is told its call cannot be answered, at once.
  ext.ws.close();
  const failure = await until(() => ab.results('a-b-1')[0], 3000, 'a-b\'s call failed fast on the drop');
  assert.equal(failure.success, false);
  assert.equal(failure.code, 'BRIDGE_DISCONNECTED');
});

test('C5(i): the same holds for a cancel naming a call of another session that has nothing to do with its prefix (`zed` names `a-1`)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  const zed = await b.connectAgent('zed');
  a.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-1'));
  zed.cancel('a-1');
  zed.cancel('1');
  zed.cancel('zed-1'); // its own prefix, but it has no such call: harmless, forwarded or not
  await settle(300);
  assert.equal(ext.cancels().filter((m) => m.id === 'a-1' || m.id === '1').length, 0);
  ext.ws.close();
  assert.equal((await until(() => a.results('a-1')[0])).code, 'BRIDGE_DISCONNECTED');
});

test('C5(i): the one-sided check is on the sender\'s own prefix: `a-b` cancelling `a-1` (a call of `a`) is not forwarded', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  const ab = await b.connectAgent('a-b');
  a.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-1'));
  ab.cancel('a-1');
  await settle(300);
  assert.equal(ext.cancels().length, 0);
});

test('C5(i): a cancel for a call still QUEUED (no extension yet) never throws and never blocks the queued call; the other session\'s queued call is not touched', async (t) => {
  const b = await bridge(t);
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  ab.action('1');
  await settle(150);
  // Another session names the queued call, and the owner cancels it: both are harmless to the bridge.
  a.cancel('a-b-1');
  ab.cancel('a-b-1');
  await settle(200);

  const ext = await b.connectExtension();
  // The extension never receives a cancel from `a` for a-b's call (and the owner's own cancel had nothing to go to: there
  // was no extension when it was sent, so it is not replayed). Whatever is delivered, the extension and the bridge work.
  await settle(300);
  assert.equal(ext.cancels().filter((m) => m.session === 'a').length, 0, 'no cancel is ever forwarded on session a\'s behalf for a-b-1');
  // The bridge is healthy after the cancels: a new call goes through and is answered.
  const fresh = await b.connectAgent('fresh');
  fresh.action('n');
  await until(() => ext.actions().some((m) => m.id === 'fresh-n'));
  ext.answer('fresh-n');
  assert.equal((await until(() => fresh.results('fresh-n')[0])).success, true);
});

test('C5(i): a cancel with a malformed, foreign, empty, overlong or non-string id never throws; the bridge keeps working', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  const frames = [
    { type: 'cancel' },
    { type: 'cancel', id: '' },
    { type: 'cancel', id: 123 },
    { type: 'cancel', id: null },
    { type: 'cancel', id: { startsWith: 'a-' } },
    { type: 'cancel', id: ['a-1'] },
    { type: 'cancel', id: 'zzz' },
    { type: 'cancel', id: '-' },
    { type: 'cancel', id: 'a-' + 'x'.repeat(5000) },
    { type: 'cancel', id: '\u0000a-1' },
    { type: 'cancel', id: 'a-1', session: { nope: true } },
    { type: 'cancel', id: 'toString' },
    { type: 'cancel', id: '__proto__' },
  ];
  for (const frame of frames) a.send(frame);
  a.ws.send('not json at all');
  await settle(400);
  assert.equal(a.ws.readyState, WebSocket.OPEN, 'the agent connection survived');
  assert.equal(ext.ws.readyState, WebSocket.OPEN, 'the extension connection survived');
  // A cancel of a well-formed id of its own that is not in flight is forwarded or dropped, but harmless; the point is that
  // no forged session or foreign id ever reaches the extension.
  for (const m of ext.cancels()) assert.ok(m.id.startsWith('a-') && m.session === 'a', `only own-prefix cancels may be forwarded: ${JSON.stringify(m).slice(0, 120)}`);
  a.action('ok');
  await until(() => ext.actions().some((m) => m.id === 'a-ok'), 3000, 'a normal call still goes through');
  ext.answer('a-ok');
  assert.equal((await until(() => a.results('a-ok')[0])).success, true);
});

test('C5(i): a forged `session` in a cancel frame is overwritten by the bridge (the cancel is judged on the real sender)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'));
  a.send({ type: 'cancel', id: 'a-b-1', session: 'a-b' });
  await settle(300);
  assert.equal(ext.cancels().length, 0, 'claiming to be a-b does not make the cancel a-b\'s');
});

// ─── C5 follow-up (dca672e): a legitimate own cancel is still forwarded when another live session's id collides on the prefix ──

test('C5(i): with `a` and `a-b` both live, each session\'s own cancel is forwarded, stamped with its own session, and only its own entry is dropped', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  a.action('1');
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-1') && ext.actions().some((m) => m.id === 'a-b-1'));

  // `a` cancels its own call: a legitimate cancel that the guard must not swallow because "a-b" also exists.
  a.cancel('a-1');
  const first = await until(() => ext.cancels().find((m) => m.id === 'a-1'), 3000, 'a\'s own cancel reached the extension');
  assert.equal(first.session, 'a');
  assert.equal(ext.cancels().filter((m) => m.id === 'a-b-1').length, 0, 'a-b\'s call was not named');

  // `a-b` cancels its own call (its id also starts with "a-").
  ab.cancel('a-b-1');
  const second = await until(() => ext.cancels().find((m) => m.id === 'a-b-1'), 3000, 'a-b\'s own cancel reached the extension');
  assert.equal(second.session, 'a-b');
  assert.equal(ext.cancels().length, 2, 'exactly the two legitimate cancels');

  // Both were removed from the bridge's in-flight table by their owners: a drop fails neither call.
  ext.ws.close();
  await settle(400);
  assert.equal(a.results('a-1').length, 0);
  assert.equal(ab.results('a-b-1').length, 0);
});

test('C5(i): `a` that owns a call whose final id is `a-b-9` (its own id `b-9`) cancels it: forwarded as `a`\'s, while the live session `a-b` naming it is not', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b'); // a live session whose prefix `a-b-` the id carries
  const a = await b.connectAgent('a');
  a.action('b-9');
  await until(() => ext.actions().some((m) => m.id === 'a-b-9' && m.session === 'a'), 3000, 'the call reached the extension as a\'s');

  // The owner of the id is `a`, not the session whose name happens to prefix it: `a-b` may not cancel it ...
  ab.cancel('a-b-9');
  await settle(300);
  assert.equal(ext.cancels().length, 0, 'a-b naming a\'s call is not forwarded');
  // ... and the entry was not dropped, so an extension drop still fails it fast, to `a`.
  // (Checked after the owner's own cancel below, so first the owner cancels.)
  a.cancel('a-b-9');
  const frame = await until(() => ext.cancels()[0], 3000, 'a\'s own cancel of a-b-9 reached the extension');
  assert.equal(frame.id, 'a-b-9');
  assert.equal(frame.session, 'a', 'stamped with the real owner, never with a-b');
  assert.equal(ext.cancels().length, 1);
});

test('C5(i): the refused cancel of a prefix-colliding id leaves the owner\'s call failing fast on a drop (the owner is `a`, the sender `a-b`)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const ab = await b.connectAgent('a-b');
  const a = await b.connectAgent('a');
  a.action('b-9');
  await until(() => ext.actions().some((m) => m.id === 'a-b-9'));
  ab.cancel('a-b-9');
  await settle(300);
  assert.equal(ext.cancels().length, 0);
  ext.ws.close();
  const failure = await until(() => a.results('a-b-9')[0], 3000, 'a\'s call failed fast on the drop');
  assert.equal(failure.code, 'BRIDGE_DISCONNECTED');
  assert.equal(ab.results('a-b-9').length, 0, 'and a-b was not told anything about it');
});
