/**
 * Shared stdio stack for MCP-layer tests: a real bridge, a scripted fake
 * extension and the real MCP server as a child process. Used by
 * tests/contract.test.mjs, tests/workflows-mcp.test.mjs and
 * tests/autolaunch.test.mjs.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..', '..');
const { createBridgeServer, PROTOCOL_VERSION } = require('../../bridge-server/server.js');
const { WebSocket } = require('ws');

export const TEST_SECRET = 'd'.repeat(64);

/**
 * Start bridge + fake extension + MCP server. `onAction(msg, reply)` scripts
 * the extension; by default it answers every action with a completed result.
 *
 * `hello` adds fields to the fake extension's hello (an `extensionVersion`, or the `actions` list a current build
 * sends; without it the bridge treats the fake as the store 0.9.1 set, F7).
 *
 * `extension: false` starts with no extension connected and returns
 * `connectExtension(hello)`, so a test can attach one later (auto-launch).
 *
 * Auto-launch is off by default here, so no test can ever open the machine's
 * real Chrome; a test that exercises it preloads a fake launcher and sets
 * BROWSERZAP_AUTO_LAUNCH=1 itself.
 */
export async function startStdioStack({ sandbox, onAction, env = {}, nodeArgs = [], home, extension: withExtension = true, hello: extensionHello = {} } = {}) {
  const bridge = createBridgeServer({ port: 0, secret: TEST_SECRET, log: () => {} });
  const { port } = await bridge.ready;

  const received = [];
  let extension = null;

  async function connectExtension(hello = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(JSON.stringify({
      type: 'hello', role: 'extension', token: TEST_SECRET,
      protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'fake-extension', ...hello,
    }));
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      received.push(msg);
      if (msg.type !== 'action') return;
      const reply = (result) => ws.send(JSON.stringify({ type: 'result', id: msg.id, session: msg.session, ...result }));
      if (onAction) onAction(msg, reply);
      else reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} } });
    });
    extension = ws;
    return ws;
  }

  if (withExtension) await connectExtension(extensionHello);

  // The secret file is what the MCP server reads; write the test secret there.
  home ??= fs.mkdtempSync(path.join(sandbox, 'home-'));
  fs.writeFileSync(path.join(home, 'bridge-secret'), TEST_SECRET, { mode: 0o600 });

  const child = spawn(process.execPath, [...nodeArgs, path.join(root, 'bridge-server', 'index.js')], {
    env: {
      ...process.env,
      BROWSERZAP_AUTO_LAUNCH: '0',
      BROWSERZAP_PERSON_WAIT_MS: '0',
      BROWSERZAP_HOME: home,
      BROWSERZAP_BRIDGE_PORT: String(port),
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const pending = new Map();
  const notifications = [];
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id === undefined) notifications.push(message);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });

  function send(method, params, id = nextId++) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return id;
  }
  function request(method, params, timeout = 15000) {
    const id = send(method, params);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`no response to ${method}`)); }, timeout);
      pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
    });
  }
  async function call(name, args = {}) {
    const response = await request('tools/call', { name, arguments: args });
    const content = response.result.content;
    return { envelope: JSON.parse(content.at(-1).text), result: response.result };
  }

  // Wait until the MCP server's session is registered with the bridge.
  for (let i = 0; i < 50 && !stderr.includes('session_registered'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  async function stop() {
    child.stdin.end();
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(); }, 3000);
    });
    extension?.close();
    await bridge.close();
  }

  /** Send a message as the extension would (an event such as Stop on the page). */
  const fromExtension = (msg) => extension.send(JSON.stringify(msg));

  return { call, request, send, pending, received, notifications, stop, home, port, connectExtension, fromExtension, stderr: () => stderr };
}
