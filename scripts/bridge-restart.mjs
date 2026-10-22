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
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');
const { readSecret } = require('../bridge-server/secret.js');
const { createBridgeServer, DEFAULT_PORT, PROTOCOL_VERSION } = require('../bridge-server/server.js');
const { isListening, helloProbe, nodePidsOnPort, stopBridgeOnPort } = require('../bridge-server/probe.js');

const port = Number(process.env.BROWSERZAP_BRIDGE_PORT || DEFAULT_PORT);
const force = process.argv.includes('--force');
const say = (t) => process.stdout.write(`[bridge:restart] ${t}\n`);

const listening = () => isListening(port);

/** 'current' | 'other:<reason>' | 'unknown' — what the listener says to a current-protocol hello. */
async function probe() {
  const result = await helloProbe({ port, token: readSecret(), session: 'bridge-restart-probe', name: 'bridge:restart' });
  if (result.ok) {
    result.ws.close();
    return 'current';
  }
  return result.code === 4005 ? `other:${result.reason}` : 'unknown';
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
  const pids = nodePidsOnPort(port);
  if (!pids.length) {
    say('Could not find the node process holding the port. Close the terminal or app that started it, then run "npm run bridge".');
    process.exit(1);
  }
  for (const pid of await stopBridgeOnPort(port)) say(`Stopped the old bridge (PID ${pid}).`);
}

const server = createBridgeServer({ port });
await server.ready;
say(`Bridge running on 127.0.0.1:${port} (protocol ${PROTOCOL_VERSION}). Keep this terminal open; Ctrl+C to stop.`);
const shutdown = async () => { await server.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
