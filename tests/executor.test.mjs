/**
 * The shared action client (bridge-server/executor.js createActionClient):
 * one implementation for the MCP server and the side-panel runner.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createActionClient } = require('../bridge-server/executor.js');

function client(options = {}) {
  const sent = [];
  const c = createActionClient({ session: 's1', send: (msg) => { sent.push(msg); return options.send?.(msg) ?? true; }, deadlineMs: 200, ...options.extra });
  return { c, sent };
}

test('a result is matched to its call by id', async () => {
  const { c, sent } = client();
  const call = c.start('inspect', { a: 1 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent[0], { type: 'action', action: 'inspect', id: 's1-1', session: 's1', params: { a: 1 } });
  assert.equal(c.deliver({ type: 'result', id: 'other' }), false);
  assert.equal(c.deliver({ type: 'result', id: call.id, success: true }), true);
  assert.equal((await call.promise).success, true);
  assert.equal(c.deliver({ type: 'result', id: call.id }), false, 'a result is delivered once');
});

test('no answer in time: TIMEOUT, and the extension is told to cancel', async () => {
  const { c, sent } = client();
  const call = c.start('click', {}, 50);
  await assert.rejects(call.promise, (err) => err.code === 'TIMEOUT' && /0 s|within/.test(err.message));
  assert.deepEqual(sent.at(-1), { type: 'cancel', id: call.id, session: 's1' });
});

test('cancel rejects with CANCELLED and sends a cancel; failAll fails what is left', async () => {
  const { c, sent } = client({ extra: { cancelMessage: 'Stopped.' } });
  const a = c.start('click', {});
  const b = c.start('fill', {});
  await new Promise((r) => setImmediate(r));
  a.cancel();
  await assert.rejects(a.promise, (err) => err.code === 'CANCELLED' && err.message === 'Stopped.');
  assert.equal(sent.at(-1).type, 'cancel');
  c.failAll('BRIDGE_DISCONNECTED', 'gone', 'BRIDGE_UNAUTHORIZED');
  await assert.rejects(b.promise, (err) => err.code === 'BRIDGE_DISCONNECTED' && err.detail === 'BRIDGE_UNAUTHORIZED');
});

test('nothing to send to: BRIDGE_DISCONNECTED at once', async () => {
  const { c } = client({ send: () => false });
  await assert.rejects(c.start('click', {}).promise, (err) => err.code === 'BRIDGE_DISCONNECTED');
});

test('a cancel before the call could be sent stops it from being sent (AU-14)', async () => {
  let open;
  const sent = [];
  const c = createActionClient({ session: 's1', send: (msg) => { sent.push(msg); return true; }, ready: () => new Promise((r) => { open = r; }), deadlineMs: 1000 });
  const call = c.start('click', {});
  call.cancel();
  open();
  await assert.rejects(call.promise, (err) => err.code === 'CANCELLED');
  assert.equal(sent.length, 0, 'nothing reached the extension');
});

test('call deadlines cover every wait the call asks for (AU-03)', () => {
  const { callDeadlineMs, CALL_DEADLINE_MS, LIMITS } = require('../bridge-server/limits.js');
  assert.equal(callDeadlineMs('page_inspect', {}), CALL_DEADLINE_MS);
  assert.equal(callDeadlineMs('browser_navigate', { timeoutMs: 90_000 }), 105_000);
  // target wait + approval hold + watching the result, plus margin
  assert.equal(callDeadlineMs('element_click', { timeoutMs: 70_000 }),
    70_000 + LIMITS.APPROVAL_HOLD_MS + 70_000 + LIMITS.NAVIGATION_FOLLOW_MS + 15_000);
  assert.equal(callDeadlineMs('element_click', { timeoutMs: 10 ** 9 }),
    2 * LIMITS.MAX_WAIT_MS + LIMITS.APPROVAL_HOLD_MS + LIMITS.NAVIGATION_FOLLOW_MS + 15_000);
  assert.equal(callDeadlineMs('wait_for_state', { timeoutMs: 100_000 }), 115_000);
});
