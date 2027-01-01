import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Cdp } from './e2e/harness.mjs';

function client() {
  const ws = Object.assign(new EventEmitter(), { readyState: 1, send() {} });
  return { ws, cdp: new Cdp(ws) };
}

test('a popup closing mid-click releases its command and leaves the panel session alone', async () => {
  const { ws, cdp } = client();
  const click = cdp.send('Input.dispatchMouseEvent', {}, 'popup');
  const panel = cdp.send('Runtime.evaluate', {}, 'panel');
  ws.emit('message', JSON.stringify({ method: 'Target.detachedFromTarget', params: { sessionId: 'popup' } }));
  ws.emit('message', JSON.stringify({ id: 2, result: 'ok' }));
  await assert.rejects(click, /Target detached/);
  assert.equal(await panel, 'ok');
  assert.equal(cdp.pending.size, 0);
});

test('the harness clears pending calls on timeout, send failure and socket close', async () => {
  const { ws, cdp } = client();
  await assert.rejects(cdp.send('Test.noReply', {}, 'session', 5), /Timed out/);
  const call = cdp.send('Target.getTargets');
  ws.send = () => { throw new Error('send failed'); };
  await assert.rejects(cdp.send('Test.send'), /send failed/);
  assert.equal(cdp.pending.size, 1);
  ws.emit('close');
  await assert.rejects(call, /socket closed/);
  assert.equal(cdp.pending.size, 0);
});
