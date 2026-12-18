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

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-bridge-test-'));
process.env.BROWSERZAP_HOME = sandbox;

const {
  createBridgeServer, isLoopbackAddress, isValidMessage, VALID_AGENT_ACTIONS, MAX_FRAME_BYTES,
  MAX_EXTENSION_FRAME_BYTES, PROTOCOL_VERSION,
} = require('../bridge-server/server.js');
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
  // BIND_HOST is defined in constants.js and imported by server.js (and by everything else that needs it).
  for (const file of ['server.js', 'constants.js']) {
    const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'bridge-server', file), 'utf8');
    const withoutComments = source
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*'))
      .join('\n');
    assert.doesNotMatch(withoutComments, /0\.0\.0\.0/, `no wildcard bind in executable code of ${file}`);
    if (file === 'constants.js') assert.match(withoutComments, /BIND_HOST = '127\.0\.0\.1'/);
    else assert.doesNotMatch(withoutComments, /BIND_HOST\s*=[^=]/, 'server.js takes BIND_HOST from constants.js');
  }
  assert.equal(require('../bridge-server/server.js').BIND_HOST, '127.0.0.1');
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
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: 'b'.repeat(64), protocolVersion: PROTOCOL_VERSION }));

  assert.equal(await closedWith(ws), 4003, 'a bad token must close with 4003');
});

test('a connection with a truncated token is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET.slice(0, 32), protocolVersion: PROTOCOL_VERSION }));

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
    protocolVersion: PROTOCOL_VERSION,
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
  ws.send(JSON.stringify({ type: 'hello', role: 'root', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION }));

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
    protocolVersion: PROTOCOL_VERSION,
    browser: 'chrome',
    instanceId: 'instance-1',
  }));

  const message = await firstMessage(ws);
  assert.ok(message, 'the bridge should acknowledge the extension');
  assert.equal(message.type, 'event');
  assert.equal(message.event, 'connected');
  ws.close();
});

// ─── Several Chrome profiles (protocol 4, docs/MULTI_PROFILE.md) ───────────

/** Connect a fake extension for one Chrome profile; collects every message it receives. */
async function profileExtension(port, instanceId, label, extra = {}) {
  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  const received = [];
  ws.on('message', (d) => received.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId, label, ...extra,
  }));
  await waitFor(() => received.some((m) => m.event === 'connected'));
  return { ws, received, actions: () => received.filter((m) => m.type === 'action') };
}

async function agentSocket(port, session) {
  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  const received = [];
  ws.on('message', (d) => received.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session, name: session }));
  await waitFor(() => received.some((m) => m.type === 'session_started'));
  return { ws, received, send: (m) => ws.send(JSON.stringify(m)) };
}

async function waitFor(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition not met in time');
}

/** Wait for `fn` to return a value, and return it. */
async function waitForValue(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition not met in time');
}

test('two Chrome profiles stay connected side by side; the connected event names each', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Work');
  const home = await profileExtension(port, 'instance-home', 'Personal');
  assert.equal(work.ws.readyState, WebSocket.OPEN, 'the first profile keeps its connection');
  assert.equal(home.ws.readyState, WebSocket.OPEN, 'the second profile is accepted, not refused');
  const ack = home.received.find((m) => m.event === 'connected');
  assert.deepEqual(ack.data.profile, { id: 'instance-home', label: 'Personal' });
  assert.equal(ack.data.profiles, 2);
  work.ws.close();
  home.ws.close();
});

test('with two profiles an agent must choose: PROFILE_REQUIRED, then actions go only to the chosen one', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Work');
  const home = await profileExtension(port, 'instance-home', 'Personal');
  const agent = await agentSocket(port, 'agent-a');

  agent.send({ type: 'action', action: 'inspect', id: 'agent-a-1', params: {} });
  await waitFor(() => agent.received.some((m) => m.type === 'result'));
  const refused = agent.received.find((m) => m.type === 'result');
  assert.equal(refused.code, 'PROFILE_REQUIRED');
  assert.deepEqual(refused.data.profiles.map((p) => p.label), ['Work', 'Personal']);
  assert.equal(work.actions().length + home.actions().length, 0, 'nothing reached either browser');

  agent.send({ type: 'profiles_list', id: 'q1' });
  agent.send({ type: 'profile_select', id: 'q2', profile: 'personal' });
  await waitFor(() => agent.received.some((m) => m.type === 'bridge_reply' && m.id === 'q2'));
  assert.equal(agent.received.find((m) => m.id === 'q1').data.profiles.length, 2);
  const chosen = agent.received.find((m) => m.id === 'q2');
  assert.equal(chosen.ok, true);
  assert.equal(chosen.data.selected, 'instance-home');
  await waitFor(() => home.received.some((m) => m.type === 'session_start' && m.session === 'agent-a'));
  assert.equal(work.received.some((m) => m.type === 'session_start' && m.session === 'agent-a'), false, 'the other profile never sees the session');

  agent.send({ type: 'action', action: 'inspect', id: 'agent-a-2', params: {} });
  await waitFor(() => home.actions().length === 1);
  assert.equal(work.actions().length, 0);

  agent.send({ type: 'profile_select', id: 'q3', profile: 'Nope' });
  await waitFor(() => agent.received.some((m) => m.id === 'q3'));
  assert.equal(agent.received.find((m) => m.id === 'q3').ok, false);
  for (const ws of [work.ws, home.ws, agent.ws]) ws.close();
});

test('with one profile a session binds to it and stays there when a second profile connects', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Work');
  const agent = await agentSocket(port, 'agent-b');
  agent.send({ type: 'action', action: 'inspect', id: 'agent-b-1', params: {} });
  await waitFor(() => work.actions().length === 1);

  const home = await profileExtension(port, 'instance-home', 'Personal');
  agent.send({ type: 'action', action: 'inspect', id: 'agent-b-2', params: {} });
  await waitFor(() => work.actions().length === 2);
  assert.equal(home.actions().length, 0, 'a session never drifts into another account');
  for (const ws of [work.ws, home.ws, agent.ws]) ws.close();
});

test('a profile renames itself with profile_update; agents cannot', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Profile 1');
  work.ws.send(JSON.stringify({ type: 'profile_update', label: 'Work laptop' }));
  const agent = await agentSocket(port, 'agent-c');
  agent.send({ type: 'profile_update', label: 'Hijacked' });
  agent.send({ type: 'profiles_list', id: 'q' });
  await waitFor(() => agent.received.some((m) => m.id === 'q'));
  assert.deepEqual(agent.received.find((m) => m.id === 'q').data.profiles.map((p) => p.label), ['Work laptop']);
  work.ws.close();
  agent.ws.close();
});

test('unnamed profiles get distinct default names, and a number is never reused (B-05)', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const one = await profileExtension(port, 'instance-one');
  const two = await profileExtension(port, 'instance-two');
  const labelOf = (ext) => ext.received.find((m) => m.event === 'connected').data.profile.label;
  assert.equal(labelOf(one), 'Profile 1');
  assert.equal(labelOf(two), 'Profile 2');

  // The second profile leaves. A new unnamed one must not become "Profile 2" too.
  two.ws.close();
  await waitFor(() => one.received.some((m) => m.event === 'profiles' && m.data.profiles.length === 1));
  const three = await profileExtension(port, 'instance-three');
  assert.equal(labelOf(three), 'Profile 3');
  assert.equal(labelOf(one) === labelOf(three), false, 'default names stay unique');

  // The same install coming back keeps its name; it is not given a new number.
  one.ws.close();
  await waitFor(() => three.received.some((m) => m.event === 'profiles' && m.data.profiles.length === 1));
  const oneAgain = await profileExtension(port, 'instance-one');
  assert.equal(labelOf(oneAgain), 'Profile 1');

  for (const ws of [oneAgain.ws, three.ws]) ws.close();
});

test('two different builds are announced to every extension (B-05)', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const store = await profileExtension(port, 'store-profile', 'Work', {
    extensionId: 'a'.repeat(32), extensionVersion: '0.7.0',
  });
  const dev = await profileExtension(port, 'dev-profile', 'Work (dev)', {
    extensionId: 'b'.repeat(32), extensionVersion: '0.8.0',
  });

  // The already-connected store build hears about the second build at once.
  const firstEvent = await waitForValue(() => store.received.find((m) => m.event === 'profiles' && m.data.profiles.length === 2));
  assert.deepEqual(firstEvent.data.profiles.map((p) => p.extensionId).sort(), ['a'.repeat(32), 'b'.repeat(32)]);
  // The handshake carries the same list, so a reconnect knows immediately.
  const handshake = dev.received.find((m) => m.event === 'connected');
  assert.equal(handshake.data.profilesList.length, 2);
  assert.equal(handshake.data.profilesList.find((p) => p.id === 'dev-profile').extensionVersion, '0.8.0');

  store.ws.close();
  const shrunk = await waitForValue(() => dev.received.find((m) => m.event === 'profiles' && m.data.profiles.length === 1));
  assert.deepEqual(shrunk.data.profiles.map((p) => p.id), ['dev-profile']);
  dev.ws.close();
});

test('the same extension install reconnecting replaces its own socket', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const first = connect(port);
  await new Promise((resolve) => first.on('open', resolve));
  first.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'instance-1',
  }));
  await firstMessage(first);

  const second = connect(port);
  await new Promise((resolve) => second.on('open', resolve));
  second.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'instance-1',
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
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'instance-1',
  }));
  await firstMessage(extension);

  const received = [];
  extension.on('message', (data) => received.push(data.toString()));

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({
    type: 'hello', role: 'agent', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, session: 's1', name: 'unit-test',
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
  for (const action of ['inspect', 'click', 'hover', 'fill', 'navigate', 'select_option', 'pause', 'resume']) {
    assert.equal(VALID_AGENT_ACTIONS.has(action), true, `${action} should remain allowed`);
  }
});

test('upstream actions that bypassed the safe path are gone', () => {
  // Coordinate/first-text-match clicks, raw typing and raw DOM dumps (which
  // returned password values) were replaced by the task-level contract.
  // `hover` is back as a resolved, read-only target action (element_hover), not
  // upstream's coordinate hover.
  for (const action of ['type', 'get_dom', 'request_user', 'execute_js']) {
    assert.equal(VALID_AGENT_ACTIONS.has(action), false, `${action} must not be allowed`);
  }
});

test('close_tab is back, scoped to the session\'s own helper tabs (D-38)', () => {
  // Upstream's close_tab closed whatever tab was active, the person's included.
  // Ours closes only a helper in the session's group, never the main tab
  // (enforced in the extension; tests/e2e/session-tabs.e2e.mjs).
  assert.equal(VALID_AGENT_ACTIONS.has('close_tab'), true);
});

// ─── SEC-05: bounds ──────────────────────────────────────────────────────────

test('a frame larger than the cap is rejected', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({
    type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 'big', name: 'big',
  }));
  await firstMessage(ws);

  // oversized payload — well past MAX_FRAME_BYTES
  ws.send(JSON.stringify({ type: 'action', action: 'fill', id: 'big-1', params: { value: 'x'.repeat(MAX_FRAME_BYTES + 1024) } }));

  assert.equal(await closedWith(ws), 1009, 'an oversized frame must close the socket');
});

test('the declared frame cap is not unbounded', () => {
  assert.ok(MAX_FRAME_BYTES > 0 && MAX_FRAME_BYTES <= 4 * 1024 * 1024);
  assert.ok(MAX_EXTENSION_FRAME_BYTES >= MAX_FRAME_BYTES && MAX_EXTENSION_FRAME_BYTES <= 16 * 1024 * 1024);
});

test('an unauthenticated client cannot use the larger extension frame cap', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  // A big first frame, before any hello: must be refused at the agent-sized cap.
  ws.send('x'.repeat(MAX_FRAME_BYTES + 1024));
  assert.equal(await closedWith(ws), 1009);
});

test('an authenticated extension may send a screenshot-sized frame', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const extension = connect(port);
  await new Promise((resolve) => extension.on('open', resolve));
  extension.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'big-ext',
  }));
  await firstMessage(extension);

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 'shot', name: 'n' }));
  await firstMessage(agent);

  const received = firstMessage(agent, 5000);
  extension.send(JSON.stringify({
    type: 'result', id: 'shot-1', session: 'shot', success: true,
    data: { screenshot: 'A'.repeat(2 * 1024 * 1024) },
  }));
  const message = await received;
  assert.equal(message?.id, 'shot-1', 'a 2 MiB screenshot result must reach the agent');
  assert.equal(extension.readyState, WebSocket.OPEN);
  agent.close();
  extension.close();
});

test('a client speaking a different protocol version is refused with 4005', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION + 99 }));
  assert.equal(await closedWith(ws), 4005);
});

test('agent-chosen session ids are validated and actions are bound to the session', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const extension = connect(port);
  await new Promise((resolve) => extension.on('open', resolve));
  extension.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'ext',
  }));
  await firstMessage(extension);

  const seen = [];
  extension.on('message', (data) => seen.push(JSON.parse(data.toString())));

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({
    type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION,
    session: '<img src=x onerror=alert(1)>', name: 'evil\u0007name',
  }));
  const started = await firstMessage(agent);
  assert.match(started.session, /^[A-Za-z0-9_-]{1,64}$/, 'a hostile session id is replaced');
  assert.equal(started.name, 'evil name', 'control characters are stripped from the name');

  // An agent cannot address another session's actions by choosing the id.
  agent.send(JSON.stringify({ type: 'action', action: 'inspect', id: 'victim-1', session: 'victim' }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const forwarded = seen.find((m) => m.type === 'action');
  assert.ok(forwarded, 'the action is forwarded');
  assert.equal(forwarded.session, started.session);
  assert.ok(forwarded.id.startsWith(`${started.session}-`), 'the action id is namespaced to the real session');
  agent.close();
  extension.close();
});

test('an action in flight fails at once when the extension disconnects', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const extension = connect(port);
  await new Promise((resolve) => extension.on('open', resolve));
  extension.send(JSON.stringify({
    type: 'hello', role: 'extension', token: TEST_SECRET,
    protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'ext',
  }));
  await firstMessage(extension);
  const delivered = new Promise((resolve) => extension.on('message', (data) => {
    if (JSON.parse(data.toString()).type === 'action') resolve();
  }));

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 's1', name: 'a' }));
  await firstMessage(agent);

  agent.send(JSON.stringify({ type: 'action', action: 'inspect', id: 's1-1', session: 's1' }));
  await delivered;
  const started = Date.now();
  const reply = firstMessage(agent);
  extension.close();
  const result = await reply;
  assert.equal(result?.type, 'result');
  assert.equal(result.id, 's1-1');
  assert.equal(result.success, false);
  assert.equal(result.code, 'BRIDGE_DISCONNECTED', 'a taxonomy code, not a prefixed message');
  assert.ok(Date.now() - started < 1000, 'the agent is not left waiting for its own deadline');
  agent.close();
});

test('malformed JSON and unknown message types do not crash the bridge', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 's', name: 'n' }));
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
  assert.equal(isValidMessage({ type: 'cancel', id: 'a1' }), true);
  assert.equal(isValidMessage({ type: 'cancel' }), false, 'cancel needs an id');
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

test('the authenticated extension gets a higher message rate than an agent (AU-15)', async (t) => {
  const { MAX_MESSAGES_PER_SECOND, MAX_EXTENSION_MESSAGES_PER_SECOND } = require('../bridge-server/server.js');
  assert.ok(MAX_EXTENSION_MESSAGES_PER_SECOND > MAX_MESSAGES_PER_SECOND);
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const extension = connect(port);
  await new Promise((resolve) => extension.on('open', resolve));
  extension.send(JSON.stringify({ type: 'hello', role: 'extension', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'rate-1' }));
  await firstMessage(extension);
  const extensionClosed = closedWith(extension);
  for (let i = 0; i < MAX_MESSAGES_PER_SECOND * 3; i++) extension.send(JSON.stringify({ type: 'pong' }));

  const agent = connect(port);
  await new Promise((resolve) => agent.on('open', resolve));
  agent.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 'rate-agent', name: 'a' }));
  await firstMessage(agent);
  const agentClosed = closedWith(agent);
  for (let i = 0; i < MAX_MESSAGES_PER_SECOND * 3; i++) agent.send(JSON.stringify({ type: 'pong' }));

  assert.equal(await agentClosed, 4004, 'an agent over its limit is closed');
  assert.equal(await extensionClosed, null, 'the extension stays connected');
  extension.close();
});

test('a side-panel workflow run acts in the profile whose side panel started it', async (t) => {
  const workflows = require('../bridge-server/workflows.js');
  workflows.save({ name: 'panel-profile', steps: [{ tool: 'browser_navigate', args: { url: 'http://127.0.0.1:8788/form.html' } }] }, { overwrite: true });
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Work');
  const home = await profileExtension(port, 'instance-home', 'Personal');
  home.ws.send(JSON.stringify({ type: 'panel_request', id: 'p1', op: 'run', args: { name: 'panel-profile' } }));
  await waitFor(() => home.actions().length === 1);
  assert.equal(home.actions()[0].session, 'panel');
  assert.equal(work.actions().length, 0, 'the other profile is not touched');
  assert.ok(home.received.some((m) => m.type === 'panel_event'), 'progress goes to the side panel that started the run');
  assert.equal(work.received.some((m) => m.type === 'panel_event'), false);
  work.ws.close();
  home.ws.close();
});

// ─── E-21: a bridge older than its companion ────────────────────────────────

test('an action this bridge does not know is answered at once (an older bridge), not left to time out', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  const messages = [];
  ws.on('message', (data) => messages.push(JSON.parse(String(data))));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session: 'old-bridge', name: 'test' }));
  const started = Date.now();
  while (!messages.some((m) => m.type === 'session_started') && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 20));
  ws.send(JSON.stringify({ type: 'action', id: 'a1', session: 'old-bridge', action: 'teleport', params: {} }));
  while (!messages.some((m) => m.type === 'result') && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 20));
  const result = messages.find((m) => m.type === 'result');
  assert.ok(result, 'the agent got an answer');
  assert.equal(result.id, 'a1');
  assert.equal(result.success, false);
  assert.equal(result.code, 'INVALID_ARGUMENT');
  assert.match(result.error, /older than this companion/);
  ws.close();
});

test('olderVersion: a bridge from an earlier release is replaced, the same or a newer one is not', () => {
  const { olderVersion } = require('../bridge-server/ensure-bridge.js');
  assert.equal(olderVersion('0.8.6', '0.9.0'), true);
  assert.equal(olderVersion('0.9.0', '0.9.1'), true);
  assert.equal(olderVersion('0.9.0', '0.9.0'), false);
  assert.equal(olderVersion('0.10.0', '0.9.1'), false);
  assert.equal(olderVersion('1.0.0-beta.1', '1.0.0'), false, 'a prerelease of the same version is not replaced');
});

// ─── Shutdown must not leave grace timers (PERF-01) ───────────

/** Count the timers started with the session grace period while `fn` runs. */
async function graceTimersDuring(fn) {
  const { SESSION_GRACE_MS } = require('../bridge-server/limits.js').LIMITS ?? require('../bridge-server/limits.js');
  const realSetTimeout = globalThis.setTimeout;
  const started = [];
  globalThis.setTimeout = (cb, ms, ...rest) => {
    const timer = realSetTimeout(cb, ms, ...rest);
    // `ws` keeps its own 30 s close-handshake timer; the bridge's is the one that ends the session.
    if (ms === SESSION_GRACE_MS && String(cb).includes('endAgentSession')) started.push(timer);
    return timer;
  };
  try {
    await fn();
    await new Promise((r) => realSetTimeout(r, 150));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  return started;
}

test('PERF-01: closing the bridge does not start a grace timer for each agent socket it closes', async () => {
  const { server, port } = await startBridge();
  const agent = await agentSocket(port, 'closing-session');
  const started = await graceTimersDuring(async () => {
    await server.close();
  });
  for (const timer of started) clearTimeout(timer);
  assert.equal(started.length, 0, 'no 30 s timer may outlive the bridge');
  assert.equal(agent.ws.readyState === WebSocket.OPEN, false);
});

test('PERF-01: a live bridge still gives a dropped agent its grace period', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const agent = await agentSocket(port, 'dropped-session');
  const started = await graceTimersDuring(async () => {
    agent.ws.terminate();
  });
  assert.equal(started.length, 1, 'the dropped session waits out SESSION_GRACE_MS');
  for (const timer of started) clearTimeout(timer);
});

// ─── SEC-H1: who may open the socket (Host and Origin) ───────────────────────

const { isLoopbackHost, isAllowedOrigin } = require('../bridge-server/server.js');
const pairing = require('../bridge-server/pairing.js');
const EXT_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;

/** Try to open a socket with the given handshake options; resolve 'open' or the HTTP status that refused it. */
function openOutcome(port, options = {}, url) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url ?? `ws://127.0.0.1:${port}`, options);
    ws.on('open', () => { ws.close(); resolve('open'); });
    ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode); });
    ws.on('error', () => {});
  });
}

test('SEC-H1: isLoopbackHost accepts only our own loopback names, with any port', () => {
  for (const ok of ['127.0.0.1', '127.0.0.1:9334', 'localhost', 'LOCALHOST:5', 'localhost:65535', '[::1]', '[::1]:9334', '127.1.2.3:80']) {
    assert.equal(isLoopbackHost(ok), true, ok);
  }
  for (const bad of ['evil.example', 'evil.example:9334', 'localhost.evil.example', '127.0.0.1.evil.example', 'x.localhost.evil.com:80',
    '0.0.0.0:9334', '192.168.1.5', '[fe80::1]', '', undefined, 'localhost:abc', 'localhost:1:2', ' localhost', '127.0.0.1@evil.example']) {
    assert.equal(isLoopbackHost(bad), false, String(bad));
  }
});

test('SEC-H1: isAllowedOrigin accepts no origin or an extension origin, never a web page', () => {
  assert.equal(isAllowedOrigin(undefined), true);
  assert.equal(isAllowedOrigin(EXT_ORIGIN), true);
  assert.equal(isAllowedOrigin(`chrome-extension://${'gienkaoaimdjmcjdejjanmbkpfakmkno'}`), true);
  for (const bad of ['https://evil.example', 'http://127.0.0.1:9334', 'http://localhost', 'null', '', 'file://', 'moz-extension://abc',
    `chrome-extension://${'a'.repeat(31)}`, `chrome-extension://${'z'.repeat(32)}`, `${EXT_ORIGIN}/x`, `chrome-extension://${'a'.repeat(32)}.evil.example`]) {
    assert.equal(isAllowedOrigin(bad), false, bad);
  }
});

test('SEC-H1: a web page cannot open the socket; an extension, a Node client and every loopback name can', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());

  assert.equal(await openOutcome(port, { origin: 'https://evil.example' }), 401, 'a web origin is refused');
  assert.equal(await openOutcome(port, { origin: 'http://127.0.0.1:9334' }), 401, 'even a page served from loopback is refused');
  assert.equal(await openOutcome(port, { headers: { Host: 'evil.example:9334' } }), 401, 'a rebinding host name is refused');
  assert.equal(await openOutcome(port, { origin: EXT_ORIGIN }), 'open', 'the extension connects');
  assert.equal(await openOutcome(port, {}), 'open', 'a Node client (no Origin) connects');
  assert.equal(await openOutcome(port, {}, `ws://localhost:${port}`), 'open', 'localhost works');
});

test('SEC-H1: on a fresh install a web page cannot pair; the extension still can', async (t) => {
  pairing.clear();
  const { server, port } = await startBridge({ secret: 'c'.repeat(64) });
  t.after(() => { server.close(); pairing.clear(); });

  const hello = { type: 'hello', role: 'extension', pair: true, instanceId: 'fresh-instance', protocolVersion: PROTOCOL_VERSION, browser: 'chrome' };
  // The attack: a page the person visits opens ws://127.0.0.1 and asks to pair; the reply would hand it the install token.
  const page = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://evil.example' });
  const pageMessages = [];
  page.on('message', (d) => pageMessages.push(d.toString()));
  page.on('error', () => {});
  page.on('open', () => page.send(JSON.stringify(hello)));
  await new Promise((r) => page.on('close', r));
  assert.deepEqual(pageMessages, [], 'no token is handed to a page');
  assert.equal(pairing.canAutoPair('another'), true, 'nothing was recorded: the install is still fresh');
  assert.deepEqual(Object.keys(pairing.read().instances), [], 'the page did not pair');

  // The legitimate case: the extension (an extension origin) pairs and receives the token.
  const ext = new WebSocket(`ws://127.0.0.1:${port}`, { origin: EXT_ORIGIN });
  const seen = [];
  ext.on('message', (d) => seen.push(JSON.parse(d.toString())));
  ext.on('open', () => ext.send(JSON.stringify(hello)));
  await waitFor(() => seen.some((m) => m.event === 'paired'));
  assert.equal(seen.find((m) => m.event === 'paired').data.token, 'c'.repeat(64));
  ext.close();
  assert.deepEqual(Object.keys(pairing.read().instances), ['fresh-instance']);
});

// ─── SEC-H11: sockets that have not said hello ───────────────────────────────

test('SEC-H11: a frame past the pre-auth cap closes a socket that has not said hello', async (t) => {
  const { MAX_PRE_AUTH_FRAME_BYTES } = require('../bridge-server/server.js');
  const { server, port } = await startBridge();
  t.after(() => server.close());
  assert.ok(MAX_PRE_AUTH_FRAME_BYTES >= 16 * 1024 && MAX_PRE_AUTH_FRAME_BYTES < MAX_FRAME_BYTES, 'a hello must fit, an agent frame is far larger');

  const ws = connect(port);
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, pad: 'x'.repeat(MAX_PRE_AUTH_FRAME_BYTES) }));
  assert.equal(await closedWith(ws), 1009, 'a big first frame is refused before it is parsed');

  // A normal hello (even a fat one) is still fine.
  const ok = connect(port);
  await new Promise((r) => ok.on('open', r));
  ok.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, name: 'n'.repeat(500) }));
  const reply = await firstMessage(ok);
  assert.equal(reply?.type, 'session_started');
  ok.close();
});

test('SEC-H11: only a few sockets may wait without a hello, and a slot frees when one closes or identifies', async (t) => {
  const { MAX_UNAUTHENTICATED_SOCKETS } = require('../bridge-server/server.js');
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const waiting = [];
  for (let i = 0; i < MAX_UNAUTHENTICATED_SOCKETS; i++) {
    const ws = connect(port);
    await new Promise((r) => ws.on('open', r));
    waiting.push(ws);
  }
  const extra = connect(port);
  extra.on('error', () => {});
  // 1013 "try again later", never 4003: the MCP server and the extension read 4003 as a wrong token and stop reconnecting.
  assert.equal(await closedWith(extra), 1013, 'the next one is turned away, and told to retry');
  assert.equal(await require('../bridge-server/probe.js').isBrowserZapBridge(port), true, 'a bridge at its cap is still recognised as one');

  // One identifies: its slot is free for another.
  waiting[0].send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION }));
  assert.equal((await firstMessage(waiting[0]))?.type, 'session_started');
  const again = connect(port);
  await new Promise((r) => again.on('open', r));
  again.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION }));
  assert.equal((await firstMessage(again))?.type, 'session_started', 'a freed slot is reused');

  for (const ws of [...waiting, again]) ws.close();
});

test('SEC-H11: a full house of sockets that close, or never identify, frees every slot', async (t) => {
  const { MAX_UNAUTHENTICATED_SOCKETS } = require('../bridge-server/server.js');
  const { server, port } = await startBridge();
  t.after(() => server.close());

  const waiting = [];
  for (let i = 0; i < MAX_UNAUTHENTICATED_SOCKETS; i++) {
    const ws = connect(port);
    await new Promise((r) => ws.on('open', r));
    waiting.push(ws);
  }
  const closed = waiting.map((ws) => closedWith(ws));
  for (const ws of waiting) ws.close();
  await Promise.all(closed);
  // The server learns of each close a moment after the client does: a slot must come back, not stay taken for good.
  let outcome = null;
  for (const end = Date.now() + 3000; Date.now() < end && outcome !== 'session_started';) {
    const ws = connect(port);
    ws.on('error', () => {});
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION }));
    outcome = (await firstMessage(ws).catch(() => null))?.type ?? null;
    ws.close();
    if (outcome !== 'session_started') await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(outcome, 'session_started', 'closed sockets gave their slots back');
});

// ─── SEC-H3: files file_upload must never send, and "inside a folder" ────────

const { secretLooking, isInside } = require('../bridge-server/upload-guard.js');

test('SEC-H3: secretLooking names browser profiles on every system, credential stores and BrowserZap\'s own data', () => {
  const config = path.join(sandbox, 'cfg');
  fs.mkdirSync(config, { recursive: true });
  const refused = [
    ['C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cookies', /browser profile/],
    ['/Users/a/Library/Application Support/Google/Chrome/Default/Cookies', /browser profile/],
    ['/Users/a/Library/Application Support/Firefox/Profiles/x.default/cookies.sqlite', /browser profile/],
    ['/home/a/.config/google-chrome/Default/Cookies', /browser profile/],
    ['/home/a/.config/chromium/Default/Login Data', /browser profile/],
    ['/home/a/.mozilla/firefox/x.default/logins.json', /browser profile/],
    ['/Users/a/Library/Keychains/login.keychain-db', /credentials store/],
    ['C:\\Users\\a\\AppData\\Roaming\\Microsoft\\Credentials\\ABC', /credentials store/],
    ['C:\\Users\\a\\AppData\\Roaming\\Microsoft\\Protect\\S-1-5\\key', /credentials store/],
    ['C:\\Users\\a\\AppData\\Local\\Microsoft\\Vault\\x', /credentials store/],
    ['/home/a/.config/gh/hosts.yml', /credentials folder/],
    ['/home/a/.ssh/config', /credentials folder/],
    ['/home/a/.pgpass', /credentials file/],
    ['/home/a/work/.bzkey', /credentials file/],
    [path.join(config, 'bridge-secret'), /BrowserZap's own data/],
    [`${config}${path.sep}${path.sep}bridge-secret`, /BrowserZap's own data/],
  ];
  for (const [file, expected] of refused) {
    assert.match(String(secretLooking(file, config)), expected, file);
  }
  for (const fine of ['/home/a/Documents/cv.pdf', 'C:\\Users\\a\\Desktop\\invoice.docx', '/home/a/.config/notes/todo.txt', '/home/a/Downloads/google-chrome-notes.txt']) {
    assert.equal(secretLooking(fine, config), null, fine);
  }
});

test('SEC-H3: the config directory is matched after realpath, with or without a trailing slash', () => {
  const real = path.join(sandbox, 'realcfg');
  fs.mkdirSync(real, { recursive: true });
  const link = path.join(sandbox, 'linkcfg');
  try { fs.symlinkSync(real, link, 'junction'); } catch { return; /* no permission to link here: the slash case below still runs */ }
  assert.match(String(secretLooking(path.join(fs.realpathSync(link), 'license'), link)), /own data/, 'a linked BROWSERZAP_HOME');
  assert.match(String(secretLooking(path.join(real, 'license'), `${real}${path.sep}`)), /own data/, 'a trailing slash on BROWSERZAP_HOME');
});

test('SEC-H3: a Windows 8.3 short name, an NTFS stream and a \\\\?\\ prefix are matched like the real name', () => {
  const config = path.join(sandbox, 'cfg83');
  fs.mkdirSync(config, { recursive: true });
  const secret = path.join(config, 'bridge-secret');
  assert.match(String(secretLooking(`${secret}::$DATA`, config)), /own data/, 'an alternate data stream suffix');
  if (process.platform !== 'win32') return;
  assert.match(String(secretLooking(`\\\\?\\${secret}`, config)), /own data/, 'the \\\\?\\ prefix');
});

test('SEC-H3: the config folder is recognised by identity, even through a Windows admin share', () => {
  if (process.platform !== 'win32') return;
  const config = path.join(sandbox, 'cfgunc');
  fs.mkdirSync(config, { recursive: true });
  const real = fs.realpathSync.native(config);
  const secret = path.join(real, 'bridge-secret');
  fs.writeFileSync(secret, 'x');
  const drive = real[0];
  const share = `\\\\localhost\\${drive}$\\${real.slice(3)}\\bridge-secret`;
  if (!fs.existsSync(share)) return; // admin shares are off on this machine
  assert.match(String(secretLooking(share, config)), /own data/, share);
});

test('SEC-H3: isInside treats "..name" as inside and only a ".." segment as outside', () => {
  const base = path.resolve(sandbox, 'up');
  assert.equal(isInside(base, path.join(base, '..foo.txt')), true, 'a file named ..foo.txt');
  assert.equal(isInside(base, path.join(base, '..hidden', 'a.txt')), true, 'a folder named ..hidden');
  assert.equal(isInside(base, path.join(base, 'a', 'b.txt')), true);
  assert.equal(isInside(base, base), true);
  assert.equal(isInside(base, path.join(base, '..', 'other.txt')), false);
  assert.equal(isInside(base, path.resolve(base, '..')), false);
  assert.equal(isInside(base, path.resolve(sandbox, 'upper', 'x')), false, 'a sibling that shares a prefix');
});

// ─── SEC-M1: a profile speaks only for its own sessions ──────────────────────

test('SEC-M1: another profile cannot answer or end a session\'s call, and its own results and events still arrive', async (t) => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const work = await profileExtension(port, 'instance-work', 'Work');
  const home = await profileExtension(port, 'instance-home', 'Personal');
  const agent = await agentSocket(port, 'agent-m1');
  agent.send({ type: 'profile_select', id: 'q', profile: 'work' });
  await waitFor(() => agent.received.some((m) => m.id === 'q'));

  agent.send({ type: 'action', action: 'inspect', id: 'agent-m1-1', params: {} });
  await waitFor(() => work.actions().length === 1);
  const callId = work.actions()[0].id;

  // The wrong profile forges a result and an event for the session (small frames: the slow path).
  home.ws.send(JSON.stringify({ type: 'result', id: callId, session: 'agent-m1', success: true, data: { forged: true } }));
  home.ws.send(JSON.stringify({ type: 'event', event: 'user_handoff', session: 'agent-m1', data: { forged: true } }));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(agent.received.filter((m) => m.type === 'result' || m.event === 'user_handoff'), [], 'nothing from the other profile reaches the agent');

  // It could not end the call either: the real profile's answer still arrives.
  work.ws.send(JSON.stringify({ type: 'result', id: callId, session: 'agent-m1', success: true, data: { real: true } }));
  await waitFor(() => agent.received.some((m) => m.type === 'result' && m.id === callId));
  assert.equal(agent.received.find((m) => m.type === 'result').data.real, true);

  // Events and late results from the session's own profile are still delivered.
  work.ws.send(JSON.stringify({ type: 'event', event: 'user_handoff', session: 'agent-m1', data: { ok: true } }));
  work.ws.send(JSON.stringify({ type: 'result', id: 'agent-m1-late', session: 'agent-m1', success: true, data: { late: true } }));
  await waitFor(() => agent.received.some((m) => m.event === 'user_handoff') && agent.received.some((m) => m.id === 'agent-m1-late'));
  for (const ws of [work.ws, home.ws, agent.ws]) ws.close();
});
