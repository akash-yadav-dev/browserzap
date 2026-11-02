#!/usr/bin/env node
/**
 * BrowserZap health check.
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
 *
 * Exit code: 0 all passed; 1 a critical check failed (Node, pairing secret,
 * handshake, loopback guard); 2 only non-critical checks failed (for example
 * the extension is not attached yet).
 */

import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = parseInt(process.env.BROWSERZAP_BRIDGE_PORT || process.env.BRIDGE_PORT || '9334', 10);
const LOOPBACK = '127.0.0.1';
const { PROTOCOL_VERSION } = createRequire(import.meta.url)('../bridge-server/server.js');
const { currentPlan } = createRequire(import.meta.url)('../bridge-server/entitlements.js');
const { configDir } = createRequire(import.meta.url)('../bridge-server/secret.js');
const { isListening, helloProbe } = createRequire(import.meta.url)('../bridge-server/probe.js');

const results = [];
let criticalFailure = false;

function record(name, ok, detail, nextStep) {
  results.push({ name, ok, detail, nextStep });
}

const tcpProbe = (host, port, timeout = 1500) => isListening(port, host, timeout);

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
  const hello = await helloProbe({ port: PORT, token, session: 'health', name: 'health-check', timeoutMs: 4000 });
  if (!hello.ok) {
    const reason = hello.code === 4005 ? `protocol version mismatch: ${hello.reason}`
      : hello.code === 4003 ? 'pairing token rejected (4003)'
        : hello.code === 4002 ? 'bridge rejected the client'
          : hello.code ? `closed (code ${hello.code})` : hello.reason === 'no answer in time' ? 'handshake timed out' : hello.reason;
    return { ok: false, reason };
  }
  // Authenticated. Ask the bridge which Chrome profiles are connected, then
  // (with exactly one) the extension itself — the bridge holds actions for an
  // absent extension, so a short timeout means "not attached".
  const ws = hello.ws;
  return new Promise((resolve) => {
    let profiles = null;
    const finish = (result) => {
      clearTimeout(timer);
      try { ws.close(); } catch { /* closed */ }
      resolve({ ...result, profiles });
    };
    const timer = setTimeout(() => finish({ ok: true, reason: 'authenticated session accepted', extension: false }), 3000);
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'bridge_reply' && msg.id === 'health-profiles') {
          profiles = msg.data?.profiles ?? [];
          if (profiles.length === 0) finish({ ok: true, reason: 'authenticated session accepted', extension: false });
          else if (profiles.length > 1) finish({ ok: true, reason: 'authenticated session accepted', extension: true });
          else ws.send(JSON.stringify({ type: 'action', action: 'status', id: 'health-status', params: {} }));
        } else if (msg.type === 'result' && String(msg.id).endsWith('health-status')) {
          finish({ ok: true, reason: 'authenticated session accepted', extension: msg.success === true, version: msg.data?.extension?.version });
        }
      } catch { /* ignore unparseable frames */ }
    });
    ws.on('close', () => finish({ ok: true, reason: 'authenticated session accepted', extension: false }));
    ws.send(JSON.stringify({ type: 'profiles_list', id: 'health-profiles' }));
  });
}

async function main() {
  process.stdout.write('BrowserZap health check\n');
  process.stdout.write(`  platform : ${process.platform} ${os.release()}\n`);
  process.stdout.write(`  node     : ${process.version}\n`);
  process.stdout.write(`  bridge   : ws://${LOOPBACK}:${PORT}\n\n`);

  // 1. Node version
  const major = parseInt(process.versions.node.split('.')[0], 10);
  record(
    'Node.js >= 22',
    major >= 22,
    `found ${process.version}`,
    'Install Node.js 24 LTS (or 22 or newer).',
  );
  if (major < 22) criticalFailure = true;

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

  // 3. Extension build. An npm install has no extension/ (the Chrome Web Store
  // ships it); only a source checkout builds one for development.
  const extensionManifest = path.join(root, 'extension', 'manifest.json');
  const sourceManifest = path.join(root, 'src', 'manifest.json');
  const hasExtension = fs.existsSync(extensionManifest);
  const isCheckout = fs.existsSync(sourceManifest);
  let extensionDetail = isCheckout
    ? 'extension/manifest.json not found (run: npm run build)'
    : 'store build: the npm package has no extension/ (Chrome Web Store)';
  if (hasExtension) {
    try {
      const manifest = JSON.parse(fs.readFileSync(extensionManifest, 'utf8'));
      extensionDetail = `${manifest.name} v${manifest.version}`;
    } catch {
      extensionDetail = 'manifest.json is unreadable';
    }
  }
  record(
    isCheckout ? 'Extension built' : 'Extension source',
    isCheckout ? hasExtension : true,
    extensionDetail,
    isCheckout
      ? 'Run: npm run build, then load the extension/ folder from chrome://extensions'
      : 'Install BrowserZap from the Chrome Web Store; browserzap setup links it',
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
        : /mismatch/.test(probe.reason)
          ? 'An older bridge is still running from before an update. Run: npm run bridge:restart'
          : 'Re-pair the extension: npm run bridge -- --print-token, then paste the token into the side panel.',
    );
    if (!probe.ok) criticalFailure = true;

    // 6. Extension attached
    record(
      'Browser extension attached',
      probe.extension === true,
      probe.extension
        ? probe.profiles && probe.profiles.length > 1
          ? `${probe.profiles.length} Chrome profiles connected: ${probe.profiles.map((p) => `"${p.label}"`).join(', ')}`
          : `BrowserZap extension v${probe.version ?? probe.profiles?.[0]?.extensionVersion ?? '?'} answered through the bridge${probe.profiles?.[0] ? ` (profile "${probe.profiles[0].label}")` : ''}`
        : probe.ok ? 'the bridge has no extension connected' : 'skipped (handshake failed)',
      'Open Chrome and the BrowserZap side panel. No extension yet? Install it from the Chrome Web Store, then run: browserzap setup',
    );
  } else {
    record('Authenticated handshake accepted', false, 'skipped (bridge not listening)', 'Start the bridge first.');
    record('Browser extension attached', false, 'skipped (bridge not listening)', 'Start the bridge first.');
  }

  // 7. Loopback-only regression guard (SEC-01)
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

  // 8. Plan and licence (informational unless a licence file is unusable)
  const plan = currentPlan();
  const proInstalled = fs.existsSync(path.join(root, 'pro', 'index.js')) || fs.existsSync(path.join(root, 'node_modules', '@browserzap', 'pro'));
  const planDetail = [
    `${plan.plan} plan (licence: ${plan.licenseStatus}${plan.reason ? `, ${plan.reason}` : ''})`,
    plan.expiresAt ? `paid to ${plan.expiresAt.slice(0, 10)}` : null,
    plan.plan !== 'free' && !proInstalled ? 'but @browserzap/pro is not installed' : null,
  ].filter(Boolean).join(', ');
  record(
    'Plan and licence',
    plan.licenseStatus !== 'invalid',
    planDetail,
    'The licence file is unusable. Activate a new one: node bridge-server/index.js --license <token>, or remove it: --license-remove',
  );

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
  process.exit(criticalFailure ? 1 : 2);
}

main().catch((err) => {
  process.stderr.write(`[health] unexpected error: ${err.message}\n`);
  process.exit(1);
});
