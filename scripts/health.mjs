#!/usr/bin/env node
/**
 * Browsio health check.
 *
 * Reports a clear pass/fail for each local dependency and prints the next
 * action for anything that fails. Never prints the pairing token and never
 * opens a browser.
 *
 * Checks:
 *   1. Node version satisfies engines
 *   2. Pairing secret exists on disk
 *   3. Extension has been built (extension/manifest.json)
 *   4. Bridge is listening on the configured loopback port
 *   5. An authenticated handshake is accepted
 *   6. The bridge is NOT reachable on a non-loopback address  (SEC-01 regression guard)
 */

import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = parseInt(process.env.BROWSIO_BRIDGE_PORT || process.env.BRIDGE_PORT || '9334', 10);
const LOOPBACK = '127.0.0.1';

const results = [];
let criticalFailure = false;

function record(name, ok, detail, nextStep) {
  results.push({ name, ok, detail, nextStep });
}

function configDir() {
  if (process.env.BROWSIO_HOME) return process.env.BROWSIO_HOME;
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'Browsio');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'Browsio');
}

function tcpProbe(host, port, timeout = 1500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (reachable) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

function lanAddresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      found.push(entry.address);
    }
  }
  return found;
}

async function handshakeProbe(token) {
  const { WebSocket } = await import('ws');
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${LOOPBACK}:${PORT}`);
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      resolve({ ok: false, reason: 'handshake timed out' });
    }, 4000);

    const finish = (result) => {
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(result);
    };

    ws.on('open', () => {
      ws.send(JSON.stringify({
        type: 'hello',
        role: 'agent',
        token,
        protocolVersion: 1,
        session: 'health',
        name: 'health-check',
      }));
    });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'session_started') {
          finish({ ok: true, reason: 'authenticated session accepted' });
        } else if (msg.type === 'event' && msg.event === 'rejected') {
          finish({ ok: false, reason: 'bridge rejected the client' });
        }
      } catch {
        // Ignore unparseable frames; the timeout covers a stuck handshake.
      }
    });
    ws.on('close', (code) => finish({ ok: false, reason: `closed (code ${code})` }));
    ws.on('error', (err) => finish({ ok: false, reason: err.code || err.message }));
  });
}

async function main() {
  process.stdout.write('Browsio health check\n');
  process.stdout.write(`  platform : ${process.platform} ${os.release()}\n`);
  process.stdout.write(`  node     : ${process.version}\n`);
  process.stdout.write(`  bridge   : ws://${LOOPBACK}:${PORT}\n\n`);

  // 1. Node version
  const major = parseInt(process.versions.node.split('.')[0], 10);
  record(
    'Node.js >= 20',
    major >= 20,
    `found ${process.version}`,
    'Install Node.js 20 LTS or newer.',
  );
  if (major < 20) criticalFailure = true;

  // 2. Pairing secret
  const secretPath = path.join(configDir(), 'bridge-secret');
  const hasSecret = fs.existsSync(secretPath);
  record(
    'Pairing secret exists',
    hasSecret,
    hasSecret ? `${secretPath} (contents never printed)` : `missing: ${secretPath}`,
    'Run: npm run bridge -- --print-token',
  );
  if (!hasSecret) criticalFailure = true;

  // 3. Extension built
  const extensionManifest = path.join(root, 'extension', 'manifest.json');
  const hasExtension = fs.existsSync(extensionManifest);
  let extensionDetail = 'extension/manifest.json not found';
  if (hasExtension) {
    try {
      const manifest = JSON.parse(fs.readFileSync(extensionManifest, 'utf8'));
      extensionDetail = `${manifest.name} v${manifest.version}`;
    } catch {
      extensionDetail = 'manifest.json is unreadable';
    }
  }
  record(
    'Extension built',
    hasExtension,
    extensionDetail,
    'Run: npm run build, then load the extension/ folder from chrome://extensions',
  );

  // 4. Bridge listening
  const listening = await tcpProbe(LOOPBACK, PORT);
  record(
    'Bridge listening on loopback',
    listening,
    listening ? `${LOOPBACK}:${PORT} accepts connections` : `nothing listening on ${LOOPBACK}:${PORT}`,
    'Start your MCP client, or run: npm run bridge',
  );

  // 5. Authenticated handshake
  if (listening && hasSecret) {
    const token = fs.readFileSync(secretPath, 'utf8').trim();
    const probe = await handshakeProbe(token);
    record(
      'Authenticated handshake accepted',
      probe.ok,
      probe.reason,
      probe.ok
        ? undefined
        : 'Re-pair the extension: npm run bridge -- --print-token, then paste the token into the side panel.',
    );
    if (!probe.ok) criticalFailure = true;
  } else {
    record('Authenticated handshake accepted', false, 'skipped (bridge not listening)', 'Start the bridge first.');
  }

  // 6. Loopback-only regression guard (SEC-01)
  const lan = lanAddresses();
  if (!listening || lan.length === 0) {
    record(
      'Bridge NOT reachable from the network',
      true,
      listening ? 'no non-loopback interface to test' : 'bridge not running',
      undefined,
    );
  } else {
    const reachable = [];
    for (const address of lan) {
      if (await tcpProbe(address, PORT, 1200)) reachable.push(address);
    }
    const ok = reachable.length === 0;
    record(
      'Bridge NOT reachable from the network',
      ok,
      ok
        ? `refused on ${lan.join(', ')} — loopback-only confirmed`
        : `REACHABLE on ${reachable.join(', ')} — the bridge is exposed`,
      ok ? undefined : 'SECURITY: stop the bridge and check that it binds 127.0.0.1 (see docs/SECURITY.md).',
    );
    if (!ok) criticalFailure = true;
  }

  // Report
  let width = 0;
  for (const r of results) width = Math.max(width, r.name.length);
  process.stdout.write('Results\n');
  for (const r of results) {
    process.stdout.write(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}  ${r.detail}\n`);
    if (!r.ok && r.nextStep) process.stdout.write(`        ${' '.repeat(width)}  → ${r.nextStep}\n`);
  }

  const failed = results.filter((r) => !r.ok);
  process.stdout.write('\n');
  if (failed.length === 0) {
    process.stdout.write('All checks passed.\n');
    process.exit(0);
  }
  process.stdout.write(`${failed.length} check(s) failed.\n`);
  process.exit(criticalFailure ? 1 : 1);
}

main().catch((err) => {
  process.stderr.write(`[health] unexpected error: ${err.message}\n`);
  process.exit(1);
});
