/**
 * A bridge left running from before an update is replaced by the MCP server;
 * a newer one is left alone (bridge-server/mcp-server.js replaceOutdatedBridge,
 * docs/AUDIT.md AU-13).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');
const { isListening, stopBridgeOnPort } = require('../bridge-server/probe.js');
const { PROTOCOL_VERSION } = require('../bridge-server/server.js');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-stale-bridge-test-'));

test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** A stand-in bridge that refuses every hello as protocol <n>, like a bridge from an older release. */
function fakeBridge(port, protocol) {
  const code = `
    const { WebSocketServer } = require(${JSON.stringify(require.resolve('ws'))});
    const wss = new WebSocketServer({ port: ${port}, host: '127.0.0.1' });
    wss.on('connection', (ws) => ws.on('message', () => ws.close(4005, 'Version mismatch: this bridge speaks protocol ${protocol}, the client sent 3. Rebuild and reload.')));
    wss.on('listening', () => process.stdout.write('listening'));`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve) => child.stdout.once('data', () => resolve(child)));
}

function mcpServer(port, home) {
  fs.writeFileSync(path.join(home, 'bridge-secret'), 'e'.repeat(64), { mode: 0o600 });
  const child = spawn(process.execPath, [path.join(root, 'bridge-server', 'index.js')], {
    env: { ...process.env, BROWSERZAP_HOME: home, BROWSERZAP_BRIDGE_PORT: String(port) },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  return { child, stderr: () => stderr };
}

async function until(fn, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

test('an outdated bridge is stopped and replaced by a current one, which logs to a file', async (t) => {
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const old = await fakeBridge(port, 2);
  const exited = new Promise((resolve) => old.once('exit', resolve));
  const mcp = mcpServer(port, home);
  t.after(async () => { mcp.child.stdin.end(); mcp.child.kill(); old.kill(); await stopBridgeOnPort(port); });

  assert.ok(await until(() => mcp.stderr().includes('session_registered')), `no session; stderr:\n${mcp.stderr()}`);
  assert.match(mcp.stderr(), new RegExp(`"event":"bridge_outdated","theirs":2,"ours":${PROTOCOL_VERSION}`));
  assert.match(mcp.stderr(), /"event":"bridge_replaced"/);
  await exited;
  assert.ok(await isListening(port), 'a current bridge listens');
  const logs = fs.readdirSync(path.join(home, 'logs')).filter((f) => /^bridge-\d{4}-\d{2}-\d{2}\.log$/.test(f));
  assert.equal(logs.length, 1, 'the background bridge writes its log to a file');
  const text = fs.readFileSync(path.join(home, 'logs', logs[0]), 'utf8');
  assert.match(text, /Bridge listening on ws:\/\/127\.0\.0\.1/);
  assert.equal(text.includes('e'.repeat(64)), false, 'never the token');
});

/** A node program on the port that is not a bridge: it accepts WebSocket connections and never closes them with a bridge code. */
function foreignServer(port) {
  const code = `
    const { WebSocketServer } = require(${JSON.stringify(require.resolve('ws'))});
    const wss = new WebSocketServer({ port: ${port}, host: '127.0.0.1' });
    wss.on('connection', (ws) => ws.on('message', () => ws.send('hello from a dev server')));
    wss.on('listening', () => process.stdout.write('listening'));`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve) => child.stdout.once('data', () => resolve(child)));
}

test('SEC-M6: restart-bridge stops a bridge with another secret, and leaves a node program that is not a bridge alone', async (t) => {
  const { isBrowserZapBridge } = require('../bridge-server/probe.js');
  const foreignPort = await freePort();
  const foreign = await foreignServer(foreignPort);
  const bridgePort = await freePort();
  const wrongKey = await fakeBridge(bridgePort, PROTOCOL_VERSION); // answers every hello with a 4005 close, like an old bridge
  t.after(() => { foreign.kill(); wrongKey.kill(); });

  assert.equal(await isBrowserZapBridge(foreignPort), false);
  assert.deepEqual(await stopBridgeOnPort(foreignPort), [], 'nothing is stopped');
  assert.equal(foreign.exitCode, null, 'the other program is still running');
  assert.ok(await isListening(foreignPort));

  assert.equal(await isBrowserZapBridge(bridgePort), true);
  const exited = new Promise((resolve) => wrongKey.once('exit', resolve));
  assert.equal((await stopBridgeOnPort(bridgePort)).length, 1);
  await exited;
});

test('a newer bridge is left alone', async (t) => {
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const newer = await fakeBridge(port, 99);
  const mcp = mcpServer(port, home);
  t.after(() => { mcp.child.stdin.end(); mcp.child.kill(); newer.kill(); });

  assert.ok(await until(() => mcp.stderr().includes('bridge_newer')), `stderr:\n${mcp.stderr()}`);
  assert.equal(newer.exitCode, null, 'still running');
  assert.doesNotMatch(mcp.stderr(), /bridge_replaced/);
});
