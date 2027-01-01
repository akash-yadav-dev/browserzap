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
  for (const file of ['server.js', 'constants.js', 'profile-router.js']) {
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

async function agentSocket(port, session, extra = {}) {
  const ws = connect(port);
  await new Promise((resolve) => ws.on('open', resolve));
  const received = [];
  ws.on('message', (d) => received.push(JSON.parse(d.toString())));
  ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: TEST_SECRET, protocolVersion: PROTOCOL_VERSION, session, name: session, ...extra }));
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

test('a resumed session waits for its own profile and preserves the rebind guard', async t => {
  const { server, port } = await startBridge();
  t.after(() => server.close());
  const other = await profileExtension(port, 'other', 'Other');
  const agent = await agentSocket(port, 'returning', { trackProfile: true, resumeProfile: 'original' });
  assert.equal(other.received.some(m => m.session === 'returning'), false);
  agent.send({ type: 'profile_select', id: 'switch', profile: 'other' });
  const reply = await waitForValue(() => agent.received.find(m => m.id === 'switch'));
  assert.equal(reply.error.code, 'REBIND_REQUIRED');
  const original = await profileExtension(port, 'original', 'Original');
  await waitFor(() => original.received.some(m => m.type === 'session_start' && m.session === 'returning'));
  agent.send({ type: 'action', action: 'inspect', id: 'returning-1', params: {} });
  await waitFor(() => original.actions().length === 1);
  assert.equal(other.actions().length, 0);
  agent.send({ type: 'profile_select', id: 'confirm', profile: 'other', rebind: true });
  await waitFor(() => agent.received.some(m => m.type === 'session_profile' && m.profile === 'other'));
});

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
    ['C:\\Users\\a\\.claude.json', /credentials file/],
    ['/home/a/.claude.json.backup', /credentials file/],
    ['C:\\Users\\a\\AppData\\Roaming\\Claude\\claude_desktop_config.json', /credentials file/],
    ['/home/a/.codeium/windsurf/mcp_config.json', /credentials folder/],
    ['/home/a/.browserzap-extension/notes.txt', /credentials folder/],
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

// ─── Spoofed frames (perf wave 1, independent tests T1b) ───
// An agent (or a page whose text an agent relays) must not be able to forge a result, an approval, a finish or a
// session end for another session. The bridge decides which session a frame belongs to (server.js "The bridge, not
// the agent, decides"); the extension only acts on `action`, `cancel` (own ids only) and session messages, and
// approvals are decided only by the person's trusted click (src/background/runtime-messages.ts `engine-approval`, side panel).
// This section sits in its own block: its helpers (until, settle, stack, SECRET) are the section's own.
{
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
  // Perf wave 2 (C5): it is not even forwarded to the extension (the call-ids and cancels section below covers that in depth).
  await settle();
  assert.equal(s.extIn.filter((m) => m.type === 'cancel').length, 0, 'the extension was never told to cancel the victim\'s call');
  s.ext.close();
  await until(() => s.victim.raw.some((m) => m.type === 'result' && m.id === 'victim-v1'), 2000);
});

test('an agent that drops takes its running calls with it: the extension is told to cancel them, and only them', async (t) => {
  // A call may be waiting for the person's OK. Pressed after the agent has gone, it must do nothing.
  const s = await stack(t);
  for (const who of [s.victim, s.asker]) who.ws.send(JSON.stringify({ type: 'action', action: 'click', id: 'v1', params: {} }));
  await until(() => s.extIn.filter((m) => m.type === 'action').length === 2);
  s.victim.ws.terminate();
  await until(() => s.extIn.some((m) => m.type === 'cancel'));
  await settle();
  assert.deepEqual(s.extIn.filter((m) => m.type === 'cancel').map((m) => [m.id, m.session]), [['victim-v1', 'victim']]);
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
}

// ─── The bridge's actions gate (perf wave 1, fix round 5: F7) ───
// The store 0.9.1 extension drops an action it does not know WITHOUT answering, so forwarding `finish_task`
// (browser_close_tab { all: true }) to it cost the agent its whole 45 s deadline (REALBROWSER-FINDINGS F7). A current
// build lists the actions it accepts in its hello (`actions`); the bridge answers UNSUPPORTED at once for any other
// action, and treats a build that sends no list as the 0.9.1 set. The close-all half through the MCP server is in
// tests/contract.test.mjs. This section sits in its own block: its helpers (until, settle, SECRET, STORE_ID) are its own.
{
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
}

// ─── Call ids and cancels across sessions (perf wave 2, phase C5; independent tests) ───
// Written from the contract, not from the code:
//  (i)  a `cancel` is forwarded to the extension only for an id that starts with `${sender's session}-` and is not the id
//       of another session's in-flight or queued call. The extension matches a cancel on the id's prefix, so session `a`
//       naming `a-b-1` (a call of session `a-b`) would otherwise stop another session's call;
//  (ii) an `action` whose final id is already used by ANOTHER session's in-flight or queued call is refused with
//       INVALID_ARGUMENT, and the call that was there first is unharmed. Session `a` + id `b-1` and session `a-b` + id `1`
//       both become `a-b-1`.
// A scripted extension holds every call until the test answers it, so "in flight" is a state the test controls.
// This section sits in its own block: its helpers (until, settle, bridge, SECRET) are its own.
{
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

// ─── S-3 (d05e6bf): a cancel also drops the sender's own call that is still QUEUED for the extension ────────────────

test('S-3: a call queued while no extension is connected, then cancelled by its owner, is never delivered when an extension connects', async (t) => {
  const b = await bridge(t);
  const ab = await b.connectAgent('a-b');
  ab.action('1');
  await settle(150);
  ab.cancel('a-b-1');
  await settle(200);

  const ext = await b.connectExtension();
  await settle(500);
  assert.equal(ext.actions().filter((m) => m.id === 'a-b-1').length, 0, 'the cancelled call was not delivered');
  assert.equal(ext.actions().length, 0, 'nothing at all was delivered');
  // The cancel had no extension to go to when it was sent and is not replayed to a later one.
  assert.equal(ext.cancels().length, 0);
  assert.equal(ab.results('a-b-1').length, 0, 'the bridge does not answer a call the agent cancelled (the agent already treats it as cancelled)');

  // The bridge is healthy, and the id is free: the same session can use it again and it is delivered once.
  ab.action('1');
  await until(() => ext.actions().some((m) => m.id === 'a-b-1'), 3000, 'the same id, sent again, is delivered');
  await settle(200);
  assert.equal(ext.actions().filter((m) => m.id === 'a-b-1').length, 1);
  ext.answer('a-b-1');
  assert.equal((await until(() => ab.results('a-b-1')[0])).success, true);
});

test('S-3: only the cancelled call is dropped from the queue: the same session\'s other queued calls are delivered, in order', async (t) => {
  const b = await bridge(t);
  const a = await b.connectAgent('a');
  a.action('1');
  a.action('2');
  a.action('3');
  await settle(200);
  a.cancel('a-2');
  await settle(200);
  const ext = await b.connectExtension();
  await until(() => ext.actions().length >= 2, 3000, 'the two other calls were delivered');
  await settle(300);
  assert.deepEqual(ext.actions().map((m) => m.id), ['a-1', 'a-3'], 'a-2 is gone, the others keep their order');
});

test('S-3: a cancel that names the sender\'s own prefix but no queued call (a-9) leaves the queue alone', async (t) => {
  const b = await bridge(t);
  const a = await b.connectAgent('a');
  a.action('1');
  await settle(150);
  a.cancel('a-9');
  a.cancel('a-');
  a.cancel('a-1 '); // a different string
  await settle(200);
  const ext = await b.connectExtension();
  await until(() => ext.actions().some((m) => m.id === 'a-1'), 3000, 'a-1 was delivered');
  assert.equal(ext.actions().length, 1);
});

test('S-3: another session\'s queued call is not removed by a cancel: not by a stranger, not by a prefix session, not by a colliding id', async (t) => {
  const b = await bridge(t);
  const a = await b.connectAgent('a');
  const ab = await b.connectAgent('a-b');
  const zed = await b.connectAgent('zed');
  a.action('1');       // a-1, session a
  a.action('b-9');     // a-b-9, session a (its id carries session a-b's prefix)
  ab.action('1');      // a-b-1, session a-b
  await settle(250);
  zed.cancel('a-1');   // a stranger names a's call
  zed.cancel('1');
  ab.cancel('a-1');    // a-1 does not start with "a-b-": not a-b's call
  ab.cancel('a-b-9');  // starts with a-b-, but it is session a's call: not forwarded, queue untouched
  a.cancel('a-b-1');   // starts with a-, but it is session a-b's call
  await settle(300);
  const ext = await b.connectExtension();
  await until(() => ext.actions().length >= 3, 3000, 'all three queued calls were delivered');
  await settle(300);
  assert.deepEqual(ext.actions().map((m) => [m.id, m.session]).sort(), [['a-1', 'a'], ['a-b-1', 'a-b'], ['a-b-9', 'a']]);
  assert.equal(ext.cancels().length, 0, 'no cancel was forwarded for any of them');
});

test('S-3: a queued call whose final id carries another session\'s prefix (a + b-9 = a-b-9): the owner\'s cancel drops it, the prefix session a-b\'s cancel does not', async (t) => {
  const b = await bridge(t);
  const a = await b.connectAgent('a');
  const ab = await b.connectAgent('a-b');
  a.action('b-9');
  await settle(200);
  ab.cancel('a-b-9');
  await settle(250);
  const first = await b.connectExtension();
  await until(() => first.actions().some((m) => m.id === 'a-b-9' && m.session === 'a'), 3000, 'a-b\'s cancel did not remove a\'s queued call');
  first.ws.close();
  await settle(300);

  // A second round, this time the owner cancels before any extension is there.
  const c = await bridge(t);
  const a2 = await c.connectAgent('a');
  await c.connectAgent('a-b');
  a2.action('b-9');
  await settle(200);
  a2.cancel('a-b-9');
  await settle(200);
  const ext = await c.connectExtension();
  await settle(500);
  assert.equal(ext.actions().length, 0, 'the owner\'s cancel removed it');
});

test('S-3: a cancel that arrives after the call was delivered is still forwarded to the extension (the queue branch changes nothing there)', async (t) => {
  const b = await bridge(t);
  const ext = await b.connectExtension();
  const a = await b.connectAgent('a');
  a.action('x');
  await until(() => ext.actions().some((m) => m.id === 'a-x'));
  a.cancel('a-x');
  const frame = await until(() => ext.cancels()[0], 3000, 'forwarded');
  assert.equal(frame.id, 'a-x');
  assert.equal(frame.session, 'a');
});

test('S-3: a call queued for the extension is dropped from the queue by its cancel even when other sessions queued calls first (no index mix-up)', async (t) => {
  const b = await bridge(t);
  const one = await b.connectAgent('one');
  const two = await b.connectAgent('two');
  one.action('1');
  two.action('1');
  one.action('2');
  two.action('2');
  await settle(250);
  two.cancel('two-1');
  one.cancel('one-2');
  await settle(250);
  const ext = await b.connectExtension();
  await until(() => ext.actions().length >= 2, 3000, 'two calls delivered');
  await settle(300);
  assert.deepEqual(ext.actions().map((m) => m.id), ['one-1', 'two-2']);
});

test('S-3: cancelling a queued call twice, and from a stranger, is harmless: the call stays out and a later call still goes through', async (t) => {
  const b = await bridge(t);
  const a = await b.connectAgent('a');
  const zed = await b.connectAgent('zed');
  a.action('1');
  zed.cancel('a-1');
  a.cancel('a-1');
  a.cancel('a-1'); // twice: the second finds nothing
  await settle(200);
  const ext = await b.connectExtension();
  const fresh = await b.connectAgent('fresh');
  fresh.action('n');
  await until(() => ext.actions().some((m) => m.id === 'fresh-n'));
  assert.equal(ext.actions().some((m) => m.id === 'a-1'), false);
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
}

// ─── The fast relay (perf wave 1, B4): large extension results route by the frame's own top-level session ───
// A large result is routed by reading only its exact head and tail (resultRoute); a session named inside the payload text
// never routes a frame, and any other shape takes the full parse. This section sits in its own block: its helpers
// (relayStack, until, pad, settleBriefly, SECRET) are its own, and the TypeScript loader hook it registers for the
// reply() composition test only affects `.ts` imports, which nothing else in this file makes.
{
const { resultRoute, FAST_RELAY_MIN_BYTES } = require('../bridge-server/server.js');
require('node:module').register('./helpers/ts-transpile-hooks.mjs', import.meta.url);

const SECRET = 'e'.repeat(64);
async function relayStack(t) {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  t.after(() => server.close());
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r)); return ws; };
  const ext = await open();
  const extIn = [];
  ext.on('message', (d) => extIn.push(JSON.parse(d.toString())));
  ext.send(JSON.stringify({ type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'relay-ext', label: 'Work' }));
  await until(() => extIn.some((m) => m.event === 'connected'));
  const agent = async (sessionId) => {
    const ws = await open();
    const raw = [];
    ws.on('message', (d) => raw.push(d.toString()));
    ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session: sessionId, name: sessionId }));
    await until(() => raw.some((m) => m.includes('"session_started"')));
    return { ws, raw, results: () => raw.filter((m) => m.includes('"type":"result"')) };
  };
  const victim = await agent('victim');
  const asker = await agent('asker');
  /** The asker sends an action; resolves with the id the extension received (the bridge prefixes the session). */
  const ask = async (id) => {
    asker.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id, params: {} }));
    await until(() => extIn.some((m) => m.type === 'action' && m.id.endsWith(id)));
    return extIn.find((m) => m.type === 'action' && m.id.endsWith(id)).id;
  };
  t.after(() => { for (const ws of [ext, victim.ws, asker.ws]) ws.close(); });
  return { ext, victim, asker, ask, agent };
}
async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('condition not met in time');
}
const pad = (n = FAST_RELAY_MIN_BYTES + 1000) => 'x'.repeat(n);
const settleBriefly = () => new Promise((r) => setTimeout(r, 150));

test('fast relay: resultRoute reads only the exact head and tail shape', () => {
  const frame = (s) => Buffer.from(s);
  assert.deepEqual(resultRoute(frame(`{"type":"result","id":"a-1","data":{"x":"${pad(100)}"},"session":"s_1"}`)), { id: 'a-1', session: 's_1' });
  assert.equal(resultRoute(frame(`{"id":"a-1","type":"result","session":"s_1"}`)), null, 'keys in another order');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a-1","session":"s_1","data":{}}`)), null, 'session not last');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a-1","note":"…,\\"session\\":\\"victim\\""}`)), null, 'escaped text that looks like a key');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a\\"1","session":"s"}`)), null, 'quotes in the id');
  assert.equal(resultRoute(frame(` {"type":"result","id":"a","session":"s"}`)), null, 'leading space');
  assert.equal(resultRoute(frame(`{"type":"event","id":"a","session":"s"}`)), null);
});

test('fast relay: a large result in the extension\'s key order reaches its session byte for byte', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('fast-1');
  const frame = `{"type":"result","id":"${id}","success":true,"data":{"summary":"ok","shot":"${pad()}"},"session":"asker"}`;
  s.ext.send(frame);
  await until(() => s.asker.results().length === 1);
  assert.equal(s.asker.results()[0], frame);
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: a session named inside the payload text never routes a frame', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('spoof-1');
  // The page's text ends the frame and contains a look-alike tail; the real frame has no top-level session.
  const frame = JSON.stringify({ type: 'result', id, success: true, data: { text: pad() }, note: `,"session":"victim"}` });
  assert.ok(frame.length >= FAST_RELAY_MIN_BYTES);
  s.ext.send(frame);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0, 'the victim got nothing');
  // And a frame whose real session comes first, followed by look-alike text, goes to the real session only.
  const id2 = await s.ask('spoof-2');
  s.ext.send(JSON.stringify({ type: 'result', id: id2, session: 'asker', success: true, data: { text: `${pad()},"session":"victim"}` } }));
  await until(() => s.asker.results().length === 1);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: reordered keys take the full path and still reach the right session', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('order-1');
  s.ext.send(JSON.stringify({ session: 'asker', id, type: 'result', success: true, data: { shot: pad() } }));
  await until(() => s.asker.results().length === 1);
  assert.equal(JSON.parse(s.asker.results()[0]).id, id);
});

test('fast relay: an agent cannot use a result-shaped frame to reach another agent', async (t) => {
  const s = await relayStack(t);
  s.asker.ws.send(`{"type":"result","id":"x","data":{"t":"${pad(70_000)}"},"session":"victim"}`);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0);
});

// Was a todo asserting the bridge drops the frame (T1 finding). R1-10 (6265d08) chose another outcome: the fast path
// relays only a frame answering a call this bridge sent to that extension for that agent, and the MCP server fails
// that call at once when the frame is not JSON. The two tests below pin both halves.
test('fast relay: a malformed large frame reaches only the asking session (it answers that session\'s own call)', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('bad-1');
  const frame = `{"type":"result","id":"${id}","data":${pad()},"session":"asker"}`;
  s.ext.send(frame);
  await until(() => s.asker.results().length === 1);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0, 'nothing reaches another session');
});

test('fast relay: a malformed frame for an id this bridge never sent is not relayed', async (t) => {
  const s = await relayStack(t);
  await s.ask('known-1');
  s.ext.send(`{"type":"result","id":"asker-never-sent","data":${pad()},"session":"asker"}`);
  await settleBriefly();
  assert.equal(s.asker.results().length, 0);
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: the extension\'s reply() puts type and id first and session last, so a large result takes the fast path (R1-10)', async () => {
  const { completed, failed } = await import('../src/actions/results.ts');
  // The worker's reply() (src/background/calls.ts) is not exported to tests; pin its composition, then run the same composition on real results.
  const sw = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'background', 'calls.ts'), 'utf8');
  assert.match(sw, /const \{ type, id, \.\.\.rest \} = result;\s*send\(\{ type, id, \.\.\.rest, session: sessionId \}/);
  const compose = (result, sessionId) => { const { type, id, ...rest } = result; return { type, id, ...rest, session: sessionId }; };
  const big = { payload: { shot: pad() }, evidence: { note: '"session":"victim"}' } };
  for (const r of [completed('asker-a1', 'ok', big, { url: 'http://x.test/', title: 't' }), failed('asker-a2', 'TIMEOUT', 'slow', big)]) {
    const frame = Buffer.from(JSON.stringify(compose(r, 'asker')));
    assert.ok(frame.length >= FAST_RELAY_MIN_BYTES);
    assert.deepEqual(resultRoute(frame), { id: r.id, session: 'asker' });
  }
});
}
