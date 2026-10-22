#!/usr/bin/env node
/**
 * Replace a stale bridge with the current one.
 *
 *   npm run bridge:restart            (then keep the terminal open, like npm run bridge)
 *
 * After an update, a bridge started earlier (by "npm run bridge" or an MCP
 * client) keeps running the old code, and the updated extension is refused
 * with "Version mismatch: this bridge speaks protocol N". This script:
 *   1. asks whatever listens on 127.0.0.1:<port> for its protocol version;
 *   2. if it is a BrowserZap bridge of another version (or --force), stops the
 *      node.exe process holding the port — never anything that is not node;
 *   3. starts the current bridge in this terminal.
 * A bridge that already speaks the current protocol is left alone.
 */

import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const { readSecret } = require('../bridge-server/secret.js');
const { createBridgeServer, DEFAULT_PORT, PROTOCOL_VERSION } = require('../bridge-server/server.js');

const port = Number(process.env.BROWSERZAP_BRIDGE_PORT || DEFAULT_PORT);
const force = process.argv.includes('--force');
const say = (t) => process.stdout.write(`[bridge:restart] ${t}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listening() {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

/** 'current' | 'other:<reason>' | 'unknown' — what the listener says to a current-protocol hello. */
function probe() {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const done = (v) => { try { ws.terminate(); } catch { /* closed */ } resolve(v); };
    const timer = setTimeout(() => done('unknown'), 3000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: readSecret() ?? '', protocolVersion: PROTOCOL_VERSION, session: 'bridge-restart-probe', name: 'bridge:restart' })));
    ws.on('message', (d) => {
      try { if (JSON.parse(String(d)).type === 'session_started') { clearTimeout(timer); done('current'); } } catch { /* ignore */ }
    });
    ws.on('close', (code, reason) => { clearTimeout(timer); done(code === 4005 ? `other:${String(reason)}` : 'unknown'); });
    ws.on('error', () => { clearTimeout(timer); done('unknown'); });
  });
}

/** PIDs of node processes listening on the port. */
function nodePidsOnPort() {
  const pids = new Set();
  if (process.platform === 'win32') {
    const lines = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }).split(/\r?\n/);
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols[1] === `127.0.0.1:${port}` && cols[3] === 'LISTENING') pids.add(cols[4]);
    }
    return [...pids].filter((pid) => /node\.exe/i.test(execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })));
  }
  try {
    for (const pid of execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split(/\s+/).filter(Boolean)) {
      if (/node/i.test(execFileSync('ps', ['-p', pid, '-o', 'comm='], { encoding: 'utf8' }))) pids.add(pid);
    }
  } catch { /* lsof missing or nothing found */ }
  return [...pids];
}

if (await listening()) {
  const state = await probe();
  if (state === 'current' && !force) {
    say(`A current bridge (protocol ${PROTOCOL_VERSION}) is already running on 127.0.0.1:${port}. Nothing to do.`);
    process.exit(0);
  }
  if (state === 'unknown' && !force) {
    say(`Something else is listening on 127.0.0.1:${port} and did not answer as a BrowserZap bridge. Not touching it.`);
    say('Stop it yourself, or rerun with --force if you are sure it is an old BrowserZap bridge.');
    process.exit(1);
  }
  say(state.startsWith('other:') ? `Found an outdated bridge: ${state.slice(6)}` : 'Restarting the bridge (--force).');
  const pids = nodePidsOnPort();
  if (!pids.length) {
    say('Could not find the node process holding the port. Close the terminal or app that started it, then run "npm run bridge".');
    process.exit(1);
  }
  for (const pid of pids) {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', pid, '/F'], { stdio: 'ignore' });
    else process.kill(Number(pid), 'SIGTERM');
    say(`Stopped the old bridge (PID ${pid}).`);
  }
  for (let i = 0; i < 20 && (await listening()); i++) await sleep(150);
}

const server = createBridgeServer({ port });
await server.ready;
say(`Bridge running on 127.0.0.1:${port} (protocol ${PROTOCOL_VERSION}). Keep this terminal open; Ctrl+C to stop.`);
const shutdown = async () => { await server.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
