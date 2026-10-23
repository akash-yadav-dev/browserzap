#!/usr/bin/env node

/**
 * BrowserZap — entry point.
 *
 * When used as an MCP server (the primary use case), this starts the MCP
 * server, which embeds the WebSocket bridge. The Chrome extension is installed
 * separately; pass --extension to plant a copy under the user's home directory
 * and print the path for a "Load unpacked" install.
 *
 * Derived from Open Browser Control (MIT, Copyright (c) 2026 smankoo) at commit
 * 4e6c262. BrowserZap drops the Firefox target and rebrands.
 *
 * MCP config (stdio):
 *   { "mcpServers": { "browserzap": { "command": "node", "args": ["<path>/bridge-server/index.js"] } } }
 *
 * Standalone:
 *   node bridge-server/index.js                 # MCP mode (default)
 *   node bridge-server/index.js --bridge        # standalone WebSocket bridge
 *   node bridge-server/index.js --extension     # install + print the extension path
 *   node bridge-server/index.js --print-token   # print the pairing token
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const { getOrCreateSecret, secretPath } = require('./secret');
const { DEFAULT_PORT } = require('./server');

const args = process.argv.slice(2);

const EXTENSION_HOME = path.join(os.homedir(), 'BrowserZap', 'extension');

function log(msg) {
  process.stderr.write(msg ? `[browserzap] ${msg}\n` : '\n');
}

// ─── Install Extension ───────────────────────────────────────────────────────

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function installExtension() {
  const bundled = path.join(__dirname, '..', 'extension');

  if (!fs.existsSync(path.join(bundled, 'manifest.json'))) {
    // Dev mode — fall back to the raw webpack output.
    const devDist = path.join(__dirname, '..', 'dist', 'chrome');
    if (fs.existsSync(path.join(devDist, 'manifest.json'))) {
      copyDir(devDist, EXTENSION_HOME);
      return;
    }
    log('Pre-built extension not found. Run "npm run build" first.');
    return;
  }

  const bundledVersion = JSON.parse(fs.readFileSync(path.join(bundled, 'manifest.json'), 'utf8')).version;
  const installedManifest = path.join(EXTENSION_HOME, 'manifest.json');

  if (fs.existsSync(installedManifest)) {
    const installedVersion = JSON.parse(fs.readFileSync(installedManifest, 'utf8')).version;
    if (installedVersion === bundledVersion) return;
    log(`Updating extension: ${installedVersion} → ${bundledVersion}`);
  } else {
    log('Installing extension...');
  }

  copyDir(bundled, EXTENSION_HOME);

  log(`Extension installed to: ${EXTENSION_HOME}`);
  log('');
  log('To load it in Chrome:');
  log('  1. Open chrome://extensions');
  log('  2. Enable "Developer mode"');
  log('  3. Click "Load unpacked"');
  log(`  4. Select: ${EXTENSION_HOME}`);
  log('');
  log('Then pair the extension: the side panel expects the token printed by');
  log('  npm run bridge -- --print-token');
  log('');
}

// ─── CLI Flags ───────────────────────────────────────────────────────────────

if (args.includes('--print-token')) {
  // Explicit, user-initiated print for pairing. Never automatic, never logged.
  process.stdout.write(`${getOrCreateSecret()}\n`);
  process.stdout.write('Paste this into the BrowserZap side panel (Settings → Pairing token).\n');
  process.stderr.write(`[browserzap] token file: ${secretPath()}\n`);
  process.exit(0);
}

// ─── Session log (docs/SESSION_LOG.md) ───────────────────────────────────────

if (args.includes('--logs')) {
  const { readLog, logDir } = require('./session-log');
  const after = args[args.indexOf('--logs') + 1];
  const limit = after && /^\d+$/.test(after) ? Number(after) : 50;
  const sessionIdx = args.indexOf('--session');
  const session = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined;
  const entries = readLog({ limit, session });
  if (args.includes('--json')) {
    for (const entry of entries) process.stdout.write(`${JSON.stringify(entry)}\n`);
  } else if (entries.length === 0) {
    process.stdout.write('No session log entries yet.\n');
  } else {
    for (const e of entries) {
      const time = e.ts.slice(11, 19);
      const who = `${e.client ?? '?'} ${e.session ?? ''}`.trim();
      const what = e.kind === 'workflow_run' ? `run ${e.workflow}` : `${e.workflow ? `${e.workflow} › ` : ''}${e.tool ?? e.kind}`;
      const target = e.args?.target ? ` ${JSON.stringify(e.args.target)}` : e.args?.url ? ` ${e.args.url}` : '';
      const outcome = e.ok ? 'ok' : `FAILED ${e.code ?? ''}`.trim();
      const extra = [e.ms !== undefined ? `${e.ms} ms` : '', e.evidence?.waitedForTargetMs ? `waited ${e.evidence.waitedForTargetMs} ms` : '', e.page ?? '']
        .filter(Boolean).join(' · ');
      process.stdout.write(`${time}  [${who}]  ${what}${target}  →  ${outcome}${extra ? `  (${extra})` : ''}\n`);
      if (e.summary) process.stdout.write(`          ${e.summary}\n`);
    }
  }
  process.stderr.write(`[browserzap] log folder: ${logDir()}\n`);
  process.exit(0);
}

// ─── Run reports (docs/WORKFLOWS.md §5a) ──────────────────────────────────────

if (args.includes('--runs')) {
  const fs = require('fs');
  const { configDir } = require('./secret');
  const dir = path.join(configDir(), 'runs');
  const after = args[args.indexOf('--runs') + 1];
  const limit = after && /^\d+$/.test(after) ? Number(after) : 10;
  const wfIdx = args.indexOf('--workflow');
  const only = wfIdx !== -1 ? args[wfIdx + 1] : undefined;
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse();
  } catch { /* no reports yet */ }
  const reports = [];
  for (const file of files) {
    if (reports.length >= limit) break;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (!only || r.workflow === only) reports.push(r);
    } catch { /* skip unreadable */ }
  }
  if (args.includes('--json')) {
    for (const r of reports) process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exit(0);
  }
  if (reports.length === 0) process.stdout.write('No run reports yet. They are written for BrowserZap Pro runs and every batch (paramSets) run.\n');
  const mins = (ms) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round((ms ?? 0) / 1000)} s`);
  for (const r of reports) {
    const when = String(r.startedAt ?? '').replace('T', ' ').slice(0, 16);
    if (r.kind === 'batch') {
      process.stdout.write(`\n${when}  BATCH  "${r.workflow}" v${r.version}  ${r.ok ? 'all completed' : 'NEEDS ATTENTION'}  (${mins(r.elapsedMs)})\n`);
      process.stdout.write(`  ${r.summary}\n`);
      for (const run of r.runs ?? []) {
        if (run.ok) {
          process.stdout.write(`  ✓ ${run.name}  ${run.completedSteps}/${run.totalSteps} steps\n`);
          continue;
        }
        const fs_ = run.failedStep;
        process.stdout.write(`  ✗ ${run.name}  stopped at step ${fs_ ? fs_.number : '?'} of ${run.totalSteps}${fs_ ? `: ${fs_.tool}${fs_.target ? ` ${fs_.target}` : ''}` : ''}\n`);
        process.stdout.write(`      error: ${run.code}${fs_?.likelyCause ? ` (likely ${fs_.likelyCause})` : ''}${fs_?.message ? ` — ${fs_.message}` : ''}\n`);
        process.stdout.write(`      next:  ${run.retry}\n`);
      }
    } else {
      const failed = (r.steps ?? []).find((st) => !st.ok);
      process.stdout.write(`\n${when}  RUN    "${r.workflow}" v${r.version}  ${r.ok ? 'completed' : 'FAILED'}  ${r.completedSteps}/${r.totalSteps} steps (${mins(r.elapsedMs)})\n`);
      if (failed) {
        process.stdout.write(`  ✗ step ${failed.index + 1}: ${failed.tool}${failed.target ? ` ${failed.target}` : ''}\n`);
        process.stdout.write(`      error: ${failed.code}${failed.error?.likelyCause ? ` (likely ${failed.error.likelyCause})` : ''}${failed.error?.message ? ` — ${failed.error.message}` : ''}\n`);
      }
    }
  }
  process.stderr.write(`\n[browserzap] report folder: ${dir}\n`);
  process.exit(0);
}

// ─── Screenshots (docs/PRIVACY.md) ───────────────────────────────────────────

if (args.includes('--screenshots')) {
  const screenshots = require('./screenshots');
  if (args.includes('--prune')) process.stdout.write(`Removed ${screenshots.prune()} old screenshot(s).\n`);
  const s = screenshots.summary();
  process.stdout.write(`Screenshots: ${s.files} file(s), ${Math.round(s.bytes / 1024)} KB\n`);
  process.stdout.write(`Folder:      ${s.folder}\n`);
  process.stdout.write(`Kept:        ${s.keepDays === 0 ? 'until the MCP server exits' : `${s.keepDays} day(s)`}, at most ${s.maxFiles} files (BROWSERZAP_SCREENSHOT_DAYS)\n`);
  process.exit(0);
}

// ─── Licence (docs/PRO.md) ───────────────────────────────────────────────────

if (args.includes('--license') || args.includes('--license-status') || args.includes('--license-remove')) {
  const entitlements = require('./entitlements');
  if (args.includes('--license-remove')) {
    const removed = entitlements.removeLicense();
    process.stdout.write(removed ? 'Licence removed. BrowserZap is on the free plan.\n' : 'No licence was installed.\n');
    process.exit(0);
  }
  if (args.includes('--license')) {
    const token = args[args.indexOf('--license') + 1];
    if (!token || token.startsWith('--')) {
      process.stderr.write('Usage: node bridge-server/index.js --license <licence token>\n');
      process.exit(2);
    }
    const result = entitlements.activateLicense(token);
    if (result.status === 'invalid') {
      process.stderr.write(`That licence was not accepted: ${result.reason}. Nothing was changed.\n`);
      process.exit(1);
    }
  }
  const plan = entitlements.currentPlan();
  process.stdout.write(`Plan:     ${plan.plan}\n`);
  process.stdout.write(`Licence:  ${plan.licenseStatus}${plan.reason ? ` (${plan.reason})` : ''}\n`);
  if (plan.expiresAt) process.stdout.write(`Paid to:  ${plan.expiresAt}  (grace until ${plan.graceEndsAt})\n`);
  process.stdout.write(`Features: ${plan.features.length ? plan.features.join(', ') : 'free core'}\n`);
  if (plan.limits.workflows !== undefined) process.stdout.write(`Limits:   ${plan.limits.workflows} saved workflows\n`);
  if (plan.notice) process.stdout.write(`${plan.notice}\n`);
  process.stderr.write(`[browserzap] licence file: ${entitlements.licensePath()}\n`);
  process.exit(0);
}

if (args.includes('--extension') || args.includes('--extension-path')) {
  installExtension();
  console.log(EXTENSION_HOME);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
browserzap — let an AI agent act on the browser tab you already have open.

Usage:
  node bridge-server/index.js                 Start the MCP server (default)
  node bridge-server/index.js --bridge        Start the standalone WebSocket bridge
  node bridge-server/index.js --extension     Install + print the extension path
  node bridge-server/index.js --print-token    Print the pairing token
  node bridge-server/index.js --port 9000      Use a custom bridge port
  node bridge-server/index.js --license <tok>  Activate a BrowserZap Pro licence
  node bridge-server/index.js --license-status Show the plan and licence
  node bridge-server/index.js --license-remove Go back to the free plan
  node bridge-server/index.js --logs [N]       Show the last N session-log entries (--json, --session id)
  node bridge-server/index.js --screenshots    Show where screenshots are kept (--prune removes old ones now)
  node bridge-server/index.js --runs [N]       Show the last N run and batch reports (--workflow name, --json)

The bridge listens on 127.0.0.1 only and requires the pairing token.
It is never reachable from the network. See docs/SECURITY.md.

MCP config (stdio):
  {
    "mcpServers": {
      "browserzap": {
        "command": "node",
        "args": ["${path.join(__dirname, 'index.js')}"]
      }
    }
  }

Extension path: ${EXTENSION_HOME}
Bridge port:    ${DEFAULT_PORT} (override with BROWSERZAP_BRIDGE_PORT)
  `.trim());
  process.exit(0);
}

// ─── Start ───────────────────────────────────────────────────────────────────

function resolvePort() {
  const portIdx = args.indexOf('--port');
  return portIdx !== -1 && args[portIdx + 1] ? parseInt(args[portIdx + 1], 10) : DEFAULT_PORT;
}

if (args.includes('--bridge')) {
  // server.js only self-starts when it is the entry module, so start it here.
  const { createBridgeServer } = require('./server.js');
  const server = createBridgeServer({ port: resolvePort() });
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else {
  require('./mcp-server.js');
}
