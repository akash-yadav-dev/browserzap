/**
 * Bridge security-invariant tests.
 *
 * These cover the findings that made upstream unusable as shipped:
 *   SEC-01  unauthenticated listener bound to 0.0.0.0
 *   SEC-02  execute_js exposed as an agent action
 *   SEC-05  no bounds on frames, queues or rate
 *
 * Each test fails loudly rather than warning, because every one of these is a
 * "must never regress" property.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browsio-bridge-test-'));
process.env.BROWSIO_HOME = sandbox;

const { createBridgeServer, isLoopbackAddress, isValidMessage, VALID_AGENT_ACTIONS, MAX_FRAME_BYTES } =
  require('../bridge-server/server.js');
const { WebSocket } = require('ws');

const TEST_SECRET = 'a'.repeat(64);

/** Start a bridge on an ephemeral port and return it with its resolved port. */
async function startBridge(options = {}) {
  const server = createBridgeServer({
    port: 0,
    secret: TEST_SECRET,
    log: () => {},
    ...options,
  });
  const { address, port } = await server.ready;
  return { server, address, port };
}

/** Open a socket and resolve with the close code, or null if it stayed open. */
function closedWith(ws) {
  return new Promise((resolve) => {
    ws.on('close', (code) => resolve(code));
    setTimeout(() => resolve(null), 3000);
  });
}

/** Resolve with the first message received, or null on timeout. */
function firstMessage(ws, timeout = 3000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeout);
    ws.on('message', (data) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(data.toString()));
      } catch {
        resolve(null);
      }
    });
  });
}

function connect(port) {
  return new WebSocket(`ws://127.0.0.1:${port}`);
}

test.after(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

// ─── SEC-01: bind scope ──────────────────────────────────────────────────────

test('bridge binds to loopback only', async (t) => {
  const { server, address, port } = await startBridge();
  t.after(() => server.close());

  assert.equal(address, '127.0.0.1', 'the listener must bind the loopback address');
  assert.equal(server.wss.address().address, '127.0.0.1');
  assert.ok(port > 0, 'an ephemeral port should have been assigned');
});

test('isLoopbackAddress recognises loopback forms and rejects everything else', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('127.5.5.5'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);

  assert.equal(isLoopbackAddress('0.0.0.0'), false);
  assert.equal(isLoopbackAddress('192.168.1.10'), false);
  assert.equal(isLoopbackAddress('10.0.0.1'), false);
  assert.equal(isLoopbackAddress('::'), false);
  assert.equal(isLoopbackAddress('fe80::1'), false);
  assert.equal(isLoopbackAddress(''), false);
  assert.equal(isLoopbackAddress(undefined), false);
});

test('the bind host is never a wildcard', () => {
  const source = fs.readFileSync(
    path.join(import.meta.dirname, '..', 'bridge-server', 'server.js'),
    'utf8',
  );
  const withoutComments = source
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
    .join('\n');

  assert.doesNotMatch(withoutComments, /0\.0\.0\.0/, 'no wildcard bind in executable code');
  assert.match(withoutComments, /BIND_HOST = '127\.0\.0\.1'/);
});

// ─── SEC-01: authentication ──────────────────────────────────────────────────

test('a connection that does not open with hello is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'session_start', session: 's1', name: 'attacker' }));

  assert.equal(await closedWith(ws), 4003, 'unauthenticated first frame must close with 4003');
});

test('a connection with a wrong token is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: 'b'.repeat(64), protocolVersion: 1 }));

  assert.equal(await closedWith(ws), 4003, 'a bad token must close with 4003');
});

test('a connection with a truncated token is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET.slice(0, 32), protocolVersion: 1 }));

  assert.equal(await closedWith(ws), 4003);
});

test('a correct token authenticates an agent and starts a session', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({
    type: 'hello',
    role: 'agent',
    token: TEST_SECRET,
    protocolVersion: 1,
    session: 'test-session',
    name: 'unit-test',
  }));

  const message = await firstMessage(ws);
  assert.ok(message, 'the bridge should answer the handshake');
  assert.equal(message.type, 'session_started');
  assert.equal(message.session, 'test-session');
  assert.equal(message.name, 'unit-test');
  ws.close();
});

test('an unknown role is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'root', token: TEST_SECRET, protocolVersion: 1 }));

  assert.equal(await closedWith(ws), 4004, 'an unknown role must close with the protocol code');
});

test('a valid extension handshake is acknowledged', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({
    type: 'hello',
    role: 'extension',
    token: TEST_SECRET,
    protocolVersion: 1,
    browser: 'chrome',
    instanceId: 'instance-1',
  }));

  const message = await firstMessage(ws);
  assert.ok(message, 'the bridge should acknowledge the extension');
  assert.equal(message.type, 'event');
  assert.equal(message.event, 'connected');
  ws.close();
});

test('a second, different extension install is rejected instead of evicting the first', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const first = connect(port);
  await new Promise((resolve) => first.on('open', resolve));
  first.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: 1, browser: 'chrome', instanceId: 'instance-1',
  }));
  await firstMessage(first);

  const second = connect(port);
  await new Promise((resolve) => second.on('open', resolve));
  second.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: 1, browser: 'chrome', instanceId: 'instance-2',
  }));

  assert.equal(await closedWith(second), 4002, 'a conflicting install must be refused');
  assert.equal(first.readyState, WebSocket.OPEN, 'the incumbent must keep its connection');
  first.close();
});

test('the same extension install reconnecting replaces its own socket', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const first = connect(port);
  await new Promise((resolve) => first.on('open', resolve));
  first.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: 1, browser: 'chrome', instanceId: 'instance-1',
  }));
  await firstMessage(first);

  const second = connect(port);
  await new Promise((resolve) => second.on('open', resolve));
  second.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: 1, browser: 'chrome', instanceId: 'instance-1',
  }));

  const ack = await firstMessage(second);
  assert.ok(ack && ack.event === 'connected', 'a reconnect of the same install must succeed');
  assert.equal(await closedWith(first), 4001, 'the stale socket must be closed as replaced');
  second.close();
});

// ─── SEC-02: no arbitrary code execution ─────────────────────────────────────

test('execute_js is not an accepted agent action', () => {
  assert.equal(VALID_AGENT_ACTIONS.has('execute_js'), false);
  assert.equal(
    isValidMessage({ type: 'action', action: 'execute_js', id: 'x1' }),
    false,
    'an execute_js action must fail message validation',
  );
});

test('an execute_js action is dropped rather than forwarded', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  // Attach an extension so a forwarded action would be observable.
  const extension = connect(port);
  await new Promise((resolve) => extension.on('open', resolve));
  extension.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: 1, browser: 'chrome', instanceId: 'instance-1',
  }));
  await firstMessage(extension);

  const received = [];
  extension.on('message', (data) => received.push(data.toString()));

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({
    type: 'hello', role: 'agent', token: TEST_SECRET,
    protocolVersion: 1, session: 's1', name: 'unit-test',
  }));
  await firstMessage(agent);

  agent.send(JSON.stringify({ type: 'action', action: 'execute_js', id: 'evil-1', params: { expression: '1+1' } }));
  await new Promise((resolve) => setTimeout(resolve, 250));

  const forwarded = received.filter((raw) => raw.includes('evil-1'));
  assert.equal(forwarded.length, 0, 'execute_js must never reach the extension');

  agent.close();
  extension.close();
});

test('the known-good action set still works', () => {
  for (const action of ['click', 'type', 'navigate', 'get_dom', 'select_option', 'request_user']) {
    assert.equal(VALID_AGENT_ACTIONS.has(action), true, `${action} should remain allowed`);
  }
});

// ─── SEC-05: bounds ──────────────────────────────────────────────────────────

test('a frame larger than the cap is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({
    type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: 1, session: 'big', name: 'big',
  }));
  await firstMessage(ws);

  // oversized payload — well past MAX_FRAME_BYTES
  ws.send(JSON.stringify({ type: 'action', action: 'type', id: 'big-1', params: { text: 'x'.repeat(MAX_FRAME_BYTES + 1024) } }));

  assert.equal(await closedWith(ws), 1009, 'an oversized frame must close the socket');
});

test('the declared frame cap is not unbounded', () => {
  assert.ok(MAX_FRAME_BYTES > 0 && MAX_FRAME_BYTES <= 4 * 1024 * 1024);
});

test('malformed JSON and unknown message types do not crash the bridge', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: 1, session: 's', name: 'n' }));
  await firstMessage(ws);

  ws.send('{not json');
  ws.send(JSON.stringify({ type: 'definitely-not-a-type' }));
  ws.send(JSON.stringify(['an', 'array']));

  // The socket must still be usable afterwards.
  ws.send(JSON.stringify({ type: 'session_update', name: 'still-alive' }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(ws.readyState, WebSocket.OPEN, 'malformed input must not take the connection down');

  ws.close();
});

// ─── Message validation unit tests ───────────────────────────────────────────

test('isValidMessage accepts well-formed messages and rejects malformed ones', () => {
  assert.equal(isValidMessage({ type: 'action', action: 'click', id: 'a1' }), true);
  assert.equal(isValidMessage({ type: 'ping' }), true);
  assert.equal(isValidMessage({ type: 'session_start', session: 's', name: 'n' }), true);

  assert.equal(isValidMessage(null), false);
  assert.equal(isValidMessage('string'), false);
  assert.equal(isValidMessage({}), false);
  assert.equal(isValidMessage({ type: 42 }), false);
  assert.equal(isValidMessage({ type: 'nope' }), false);
  assert.equal(isValidMessage({ type: 'action', action: 'click' }), false, 'missing id');
  assert.equal(isValidMessage({ type: 'action', action: 'click', id: '' }), false, 'empty id');
  assert.equal(isValidMessage({ type: 'action', action: 'rm -rf /', id: 'a1' }), false);
  assert.equal(isValidMessage({ type: 'session_start', session: 's' }), false, 'missing name');
});
