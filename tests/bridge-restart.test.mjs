/**
 * B-10: after an extension reload, a paired extension must ask the native
 * helper to start a bridge again. Before this fix the helper was only asked
 * while no token was stored, so nothing listened on the port until an agent's
 * MCP server (or a manual `browserzap --bridge`) started one.
 *
 * The native host itself cannot be registered for a throwaway Chromium on
 * Windows, so this pins the decision in the bridge class with a real WebSocket
 * server that starts only when the helper is called.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRequire } from 'node:module';
import { register } from 'node:module';

// src/ imports without file extensions; add .ts for this one test.
register('./helpers/ts-hooks.mjs', import.meta.url);
const { WebSocketBridge } = await import('../src/bridge/websocket-bridge.ts');

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');

const PROTOCOL_VERSION = 4;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitFor(check, { timeout = 15000, interval = 50, what = 'condition' } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      let value;
      try { value = check(); } catch { value = false; }
      if (value) {
        clearInterval(timer);
        resolve(value);
      } else if (Date.now() - started > timeout) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${what}`));
      }
    }, interval);
  });
}

test('B-10: a paired extension asks the helper to start the bridge after a failed connect', async () => {
  const port = await freePort();
  let server = null;
  let helperCalls = 0;
  const statuses = [];
  const transitions = [];

  const startServer = () => new Promise((resolve, reject) => {
    server = new WebSocketServer({ host: '127.0.0.1', port });
    server.once('error', reject);
    server.once('listening', () => resolve());
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        let message;
        try { message = JSON.parse(data.toString()); } catch { return; }
        if (message.type !== 'hello') return;
        socket.send(JSON.stringify({
          type: 'event',
          event: 'connected',
          data: { profile: { id: 'test-profile', label: 'Test' }, profiles: 1, profilesList: [] },
        }));
      });
    });
  });

  // The helper's `hello` is what runs ensure-bridge in the real native host.
  const nativeHello = async () => {
    helperCalls += 1;
    if (!server) await startServer();
    return { token: 'paired-token', port, protocolVersion: PROTOCOL_VERSION };
  };

  globalThis.chrome = {
    runtime: { id: 'test-extension', getManifest: () => ({ version: '0.8.0' }) },
  };

  const bridge = new WebSocketBridge({
    onMessage: () => {},
    onStatusChange: (status, reason, previous) => {
      statuses.push(status);
      transitions.push([previous, status, bridge.status]);
    },
  }, { browser: 'chrome', instanceId: 'test-instance', token: 'paired-token' }, port, { nativeHello });

  try {
    bridge.connect();
    // The first socket finds nothing listening; the next poll asks the helper,
    // which starts the bridge, and the retry connects.
    await waitFor(() => bridge.status === 'connected', { what: 'the bridge to be started and the extension connected' });
    assert.equal(helperCalls, 1, 'the paired extension asked the helper exactly once');
    assert.ok(statuses.includes('connected'), 'the connection was observed');

    // While connected it must not keep spawning the helper.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(helperCalls, 1, 'no helper call while the connection is healthy');
    bridge.disconnect();
    assert.deepEqual(transitions.at(-1), ['connected', 'disconnected', 'disconnected']);
    assert.equal(transitions.filter(([from]) => from === 'connected').length, 1);
  } finally {
    bridge.disconnect();
    await new Promise((resolve) => server?.close(resolve) ?? resolve());
    delete globalThis.chrome;
  }
});

// ─── Bridge input is validated (audit 2b: SEC-M8) ───
// A port is a whole number from 1 to 65535, and an agent session message needs a string session id. Same module as above
// (src/bridge/websocket-bridge.ts), loaded with the same hook; no chrome stand-in is needed for these.
{
const { isValidPort, isValidAgentMessage } = await import('../src/bridge/websocket-bridge.ts');

test('SEC-M8: only whole numbers from 1 to 65535 are ports', () => {
  for (const ok of [1, 80, 9334, 65535]) assert.equal(isValidPort(ok), true, String(ok));
  for (const bad of [0, -1, 65536, 1.5, NaN, Infinity, '9334', null, undefined, {}, [9334], true]) assert.equal(isValidPort(bad), false, String(bad));
});

test('SEC-M8: a session message without a string session id is refused', () => {
  assert.equal(isValidAgentMessage({ type: 'session_start', session: 's1' }), true);
  for (const type of ['session_start', 'session_end', 'session_update']) {
    assert.equal(isValidAgentMessage({ type }), false, `${type} with no session`);
    assert.equal(isValidAgentMessage({ type, session: 7 }), false, `${type} with a numeric session`);
    assert.equal(isValidAgentMessage({ type, session: '' }), false, `${type} with an empty session`);
  }
  assert.equal(isValidAgentMessage({ type: 'cancel', id: 'a', session: 's1' }), true);
  assert.equal(isValidAgentMessage({ type: 'cancel', id: 'a' }), false);
  assert.equal(isValidAgentMessage({ type: 'nonsense', session: 's1' }), false);
  assert.equal(isValidAgentMessage(null), false);
});

test('SEC-M8: setPort ignores a value that is not a port; bridgePort reports the real one', async () => {
  const { WebSocketBridge } = await import('../src/bridge/websocket-bridge.ts');
  const bridge = new WebSocketBridge({ onMessage: () => {}, onStatusChange: () => {} }, { browser: 'chrome', instanceId: 'i', token: 't' }, 9334);
  assert.equal(bridge.bridgePort, 9334);
  for (const bad of [0, 70000, -5, 9334.5, '9999', null, undefined, NaN]) {
    bridge.setPort(bad);
    assert.equal(bridge.bridgePort, 9334, `setPort(${String(bad)}) keeps the port`);
  }
});
}
