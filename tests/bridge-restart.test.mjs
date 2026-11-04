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
    onStatusChange: (status) => statuses.push(status),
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
  } finally {
    bridge.disconnect();
    await new Promise((resolve) => server?.close(resolve) ?? resolve());
    delete globalThis.chrome;
  }
});
