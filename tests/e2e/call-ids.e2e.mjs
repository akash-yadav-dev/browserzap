/**
 * Call ids in the extension (0.9.3, security review finding S-4, d05e6bf): the extension refuses a call whose id is already in use by a
 * running call, and the running call's entry (and so its cancel) stays intact.
 *
 * src/background/calls.ts keeps the running calls in `inflight` (the handler is in service-worker.ts), keyed by call id. Before the fix a second `action` with
 * an id that was already running overwrote the entry; the first call's cleanup then deleted the second's, which could no longer be
 * cancelled, finished or taken over. Now the second action is answered INVALID_ARGUMENT ("already in use by a running call") before
 * anything is done, and the cleanup deletes the entry only if it is its own.
 *
 * The bridge refuses a cross-session duplicate itself (tests/bridge.test.mjs), so the extension's own check cannot be
 * reached through the real bridge. These tests replace the bridge with a stand-in (as tests/e2e/concurrent-agents.e2e.mjs
 * does for the extension's `cancel` check): a WebSocket server on the bridge port that answers the extension's hello and sends it the
 * frames the real bridge would never send, here two `action` frames with one id. Real extension, real Chromium. A wait_for on
 * phaseC/late-text.html completes only when the test runs window.reveal(), so "still running" is a state the test controls.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e call-ids.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, not by the implementer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startStack, until, sleep } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');

let stack;
let base;
let skipReason = null;
let server = null;
let conn = null;
const frames = [];
let restored = false;

/** For this long after an operation a call must not have been answered at all. */
const STILL_RUNNING_MS = 1800;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  // The stand-in takes the real bridge's place on its port.
  await stack.stopBridge();
  server = new WebSocketServer({ host: '127.0.0.1', port: stack.bridgePort });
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
  await until(() => frames.some((f) => f.type === 'hello' && f.role === 'extension'), { what: 'the extension to connect to the stand-in', timeout: 30000, interval: 100 });
  await sleep(300);
});

async function restoreBridge() {
  if (restored) return;
  restored = true;
  if (server) {
    for (const ws of server.clients) ws.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
  if (stack && !stack.skip) await stack.restartBridge();
}

test.after(async () => {
  try { await restoreBridge(); } finally {
    if (stack && !stack.skip) await stack.stop();
  }
});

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

const send = (frame) => conn.send(JSON.stringify(frame));
const results = (id) => frames.filter((f) => f.type === 'result' && f.id === id);
const resultWhere = (id, predicate, what, timeout = 10000) => until(() => results(id).find(predicate), { what, timeout, interval: 25 });
const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);

/** Start a session in the extension and give it its own tab on the late-text page. */
async function openSession(session, marker) {
  send({ type: 'session_start', session, name: session });
  await sleep(300);
  const id = `${session}-n1`;
  send({ type: 'action', action: 'navigate', id, session, params: { url: `${base}/phaseC/late-text.html?${marker}` } });
  const nav = await resultWhere(id, () => true, `${session} navigate`);
  assert.equal(nav.success, true, `${session} navigate: ${JSON.stringify(nav.error ?? nav.data?.summary)}`);
  assert.equal(await tabsWith(marker), 1, `${session} has its own tab`);
}

const waitFor = (id, session, text, timeoutMs = 20000) => send({ type: 'action', action: 'wait_for', id, session, params: { text, timeoutMs } });
const REVEALED = 'Late arrival ready';
const NEVER = 'Never on this page';

async function endSessions(...sessions) {
  for (const session of sessions) { try { send({ type: 'session_end', session }); } catch { /* the stand-in is gone */ } }
  await sleep(400);
}

function assertRefusal(frame, session, label) {
  assert.equal(frame.success, false, `${label}: not done`);
  assert.equal(frame.code, 'INVALID_ARGUMENT', `${label}: INVALID_ARGUMENT, got ${frame.code}: ${frame.error}`);
  assert.match(String(frame.error), /already in use by a running call/, `${label}: says why`);
  assert.equal(frame.session, session, `${label}: the refusal goes to the session that sent the duplicate`);
}

e2e('S-4: a second action with the id of a running call is refused INVALID_ARGUMENT and does nothing; the first call completes normally; the id is free again afterwards', async () => {
  const session = 'dup';
  await openSession(session, 's=dup1-first');
  try {
    waitFor('dup-w1', session, REVEALED);
    await sleep(600);
    assert.equal(results('dup-w1').length, 0, 'the first call is running');

    // The duplicate would navigate the session's tab away (and so end the first call) if it were run.
    send({ type: 'action', action: 'navigate', id: 'dup-w1', session, params: { url: `${base}/phaseC/late-text.html?s=dup1-hijack` } });
    const refusal = await resultWhere('dup-w1', (f) => f.code === 'INVALID_ARGUMENT', 'a refusal of the duplicate', 5000);
    assertRefusal(refusal, session, 'duplicate');
    assert.match(String(refusal.error), /nothing was done/i);

    await sleep(STILL_RUNNING_MS);
    assert.equal(results('dup-w1').length, 1, 'the refusal is the only answer so far: the running call was not ended or answered');
    assert.equal(await tabsWith('dup1-hijack'), 0, 'the duplicate navigation was never run');
    assert.equal(await tabsWith('dup1-first'), 1, 'the session\'s tab is where it was');

    // The first call is unharmed: it completes with its real result once the text is there.
    assert.equal(await stack.pageEval('s=dup1-first', 'window.reveal()'), true);
    const done = await resultWhere('dup-w1', (f) => f.success === true, 'the first call to complete', 8000);
    assert.equal(done.data?.state, 'completed');
    assert.equal(done.session, session);
    assert.equal(results('dup-w1').length, 2, 'exactly the refusal and the real result');

    // Once the first call ended, the id is free: the same id runs again.
    waitFor('dup-w1', session, REVEALED);
    await resultWhere('dup-w1', (f) => f.success === true && results('dup-w1').indexOf(f) === 2, 'the id to be usable again', 8000);
    assert.equal(results('dup-w1').length, 3);
  } finally {
    await endSessions(session);
  }
});

e2e('S-4: after a duplicate was refused, the running call is still cancellable by its own cancel frame; its id is free afterwards', async () => {
  const session = 'dc';
  await openSession(session, 's=dc-page');
  try {
    waitFor('dc-w1', session, NEVER);
    await sleep(600);
    waitFor('dc-w1', session, NEVER);
    assertRefusal(await resultWhere('dc-w1', (f) => f.code === 'INVALID_ARGUMENT', 'a refusal of the duplicate', 5000), session, 'duplicate');
    await sleep(STILL_RUNNING_MS / 2);
    assert.equal(results('dc-w1').length, 1, 'the first wait is still running after the refusal');

    send({ type: 'cancel', id: 'dc-w1', session });
    const cancelled = await resultWhere('dc-w1', (f) => f.code === 'CANCELLED', 'the first call to end CANCELLED (not after its 20 s timeout)', 6000);
    assert.equal(cancelled.session, session);
    await sleep(600);
    assert.equal(results('dc-w1').length, 2, 'one refusal and one CANCELLED, nothing else (no second run was started by the duplicate)');

    // The id is free again.
    assert.equal(await stack.pageEval('s=dc-page', 'window.reveal()'), true);
    waitFor('dc-w1', session, REVEALED);
    await resultWhere('dc-w1', (f) => f.success === true, 'the id to be usable again after the cancel', 8000);
  } finally {
    await endSessions(session);
  }
});

e2e('S-4: a duplicate from ANOTHER session (same id string) is refused and answered to that session; only the owning session can cancel the running call', async () => {
  const owner = 'xs';
  const other = 'xs-b';
  await openSession(owner, 's=xs-owner');
  await openSession(other, 's=xs-other');
  try {
    // One id, two senders (the extension keys its table on the id alone). The owner runs it first.
    waitFor('xs-b-w1', owner, REVEALED);
    await sleep(600);
    waitFor('xs-b-w1', other, NEVER);
    const refusal = await resultWhere('xs-b-w1', (f) => f.code === 'INVALID_ARGUMENT', 'a refusal for the second session', 5000);
    assertRefusal(refusal, other, 'cross-session duplicate');

    // The refused session cannot cancel the owner's call: the entry still belongs to the owner.
    send({ type: 'cancel', id: 'xs-b-w1', session: other });
    await sleep(STILL_RUNNING_MS);
    assert.equal(results('xs-b-w1').length, 1, 'the refused session\'s cancel ended nothing');
    assert.equal(await stack.pageEval('s=xs-owner', 'window.reveal()'), true);
    const done = await resultWhere('xs-b-w1', (f) => f.success === true, 'the owner\'s call to complete', 8000);
    assert.equal(done.session, owner, 'completed for the owner');
    assert.equal(results('xs-b-w1').length, 2);

    // And the owner's own cancel works on a second such call.
    waitFor('xs-b-w2', owner, NEVER);
    await sleep(600);
    waitFor('xs-b-w2', other, NEVER);
    assertRefusal(await resultWhere('xs-b-w2', (f) => f.code === 'INVALID_ARGUMENT', 'a second refusal', 5000), other, 'second cross-session duplicate');
    send({ type: 'cancel', id: 'xs-b-w2', session: owner });
    const cancelled = await resultWhere('xs-b-w2', (f) => f.code === 'CANCELLED', 'the owner\'s cancel to end its call', 6000);
    assert.equal(cancelled.session, owner);
  } finally {
    await endSessions(owner, other);
  }
});

e2e('S-4 (control): two actions with DIFFERENT ids from one session both run, and each is answered with its own result', async () => {
  const session = 'ok';
  await openSession(session, 's=ok-page');
  try {
    waitFor('ok-w1', session, REVEALED);
    waitFor('ok-w2', session, REVEALED);
    await sleep(900);
    assert.equal(results('ok-w1').length + results('ok-w2').length, 0, 'both are running; neither was refused');
    assert.equal(await stack.pageEval('s=ok-page', 'window.reveal()'), true);
    const one = await resultWhere('ok-w1', () => true, 'ok-w1', 8000);
    const two = await resultWhere('ok-w2', () => true, 'ok-w2', 8000);
    assert.equal(one.success, true);
    assert.equal(two.success, true);
  } finally {
    await endSessions(session);
  }
});
