#!/usr/bin/env node

/**
 * BrowserZap — entry point.
 *
 * When used as an MCP server (the primary use case), this starts the MCP
 * server, which embeds the WebSocket bridge. The Chrome extension comes from
 * the Chrome Web Store and updates itself; a developer working from a source
 * checkout can pass --extension to copy the built build under the user's home
 * directory and print the path for a "Load unpacked" install.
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
 *   node bridge-server/index.js --extension     # copy + print the built extension (developer)
 *   node bridge-server/index.js --uninstall     # remove the installed extension copy
 *   node bridge-server/index.js --print-token   # print the pairing token
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const { getOrCreateSecret, secretPath, configDir } = require('./secret');
const { DEFAULT_PORT } = require('./server');
const { STORE_URL } = require('./setup');

const args = process.argv.slice(2);

const EXTENSION_HOME = path.join(os.homedir(), 'BrowserZap', 'extension');
const EXTENSION_PARENT = path.dirname(EXTENSION_HOME);

function log(msg) {
  process.stderr.write(msg ? `[browserzap] ${msg}\n` : '\n');
}

// ─── Install Extension ───────────────────────────────────────────────────────

/**
 * Mirror `src` into `dest`, then remove files an older version left behind
 * (a retired content.js, a renamed bundle). Same rule as
 * scripts/package-extension.mjs: copy in place, never delete the folder, so
 * Chrome never sees a missing manifest.
 */
function syncDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const wanted = new Set();

  const copy = (from, base) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const full = path.join(from, entry.name);
      const rel = path.relative(base, full);
      if (entry.isDirectory()) {
        copy(full, base);
        continue;
      }
      wanted.add(rel);
      const to = path.join(dest, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(full, to);
    }
  };

  const prune = (dir, base) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(base, full);
      if (entry.isDirectory()) {
        prune(full, base);
        if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
      } else if (!wanted.has(rel)) {
        fs.rmSync(full, { force: true });
      }
    }
  };

  copy(src, src);
  prune(dest, dest);
}

/**
 * The extension build inside this package, or null.
 *
 * npm ships the bridge only (D3), so an installed copy has neither folder and
 * nothing to copy. A source checkout has extension/ after `npm run build`, or
 * dist/chrome when webpack output is all that exists yet.
 */
function builtExtensionDir() {
  for (const candidate of [path.join(__dirname, '..', 'extension'), path.join(__dirname, '..', 'dist', 'chrome')]) {
    if (fs.existsSync(path.join(candidate, 'manifest.json'))) return candidate;
  }
  return null;
}

function installExtension({ quiet = false } = {}) {
  const say = quiet ? () => {} : log;
  const bundled = builtExtensionDir();

  if (!bundled) {
    // The store is the install path for a user; this flag is a developer tool.
    process.stdout.write('The extension is not part of the npm package. Install it from the Chrome Web Store:\n');
    process.stdout.write(`  ${STORE_URL}\n`);
    process.stdout.write('(Chrome keeps it updated. "browserzap --extension" only works from a source checkout.)\n');
    return false;
  }

  const bundledVersion = JSON.parse(fs.readFileSync(path.join(bundled, 'manifest.json'), 'utf8')).version;
  const installedManifest = path.join(EXTENSION_HOME, 'manifest.json');

  if (fs.existsSync(installedManifest)) {
    const installedVersion = JSON.parse(fs.readFileSync(installedManifest, 'utf8')).version;
    if (installedVersion === bundledVersion) return true;
    say(`Updating extension: ${installedVersion} → ${bundledVersion}`);
  } else {
    say('Installing extension...');
  }

  syncDir(bundled, EXTENSION_HOME);

  say(`Extension installed to: ${EXTENSION_HOME}`);
  say('');
  say('To load it in Chrome:');
  say('  1. Open chrome://extensions');
  say('  2. Enable "Developer mode"');
  say('  3. Click "Load unpacked"');
  say(`  4. Select: ${EXTENSION_HOME}`);
  say('');
  say('One-time setup (registers the native messaging host, so the extension');
  say('connects automatically with no token to paste; --dev lets this unpacked');
  say('build in, which the store build does not need):');
  say('  browserzap setup --dev');
  say('');
  return true;
}

// ─── Uninstall ───────────────────────────────────────────────────────────────

/** Top-level entries BrowserZap itself creates in its config directory. */
const CONFIG_MARKERS = ['bridge-secret', 'license', 'workflows', 'runs', 'logs', 'screenshots'];

/** True when `child` is `parent` or inside it. */
function pathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Why `target` must not be deleted, or null.
 *
 * --purge deletes a whole folder, so a wrong BROWSERZAP_HOME (or a symlinked
 * profile) must not be able to turn it into "delete my home directory".
 */
function unsafeTarget(target) {
  const resolved = path.resolve(target);
  if (path.parse(resolved).root === resolved) return 'it is a drive or filesystem root';
  if (pathInside(resolved, os.homedir())) return `it contains the home directory (${os.homedir()})`;
  if (pathInside(resolved, process.cwd())) return `it contains the current directory (${process.cwd()})`;
  if (pathInside(resolved, path.join(__dirname, '..'))) return 'it contains BrowserZap itself';
  return null;
}

function readManifestName(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).name ?? null;
  } catch {
    return null;
  }
}

/** Remove a file or folder; a symlink is unlinked, never followed. */
function removeTree(target) {
  if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target);
  else fs.rmSync(target, { recursive: true, force: true });
}

function isEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** Remove a folder BrowserZap created when nothing else is left in it. */
function removeIfEmpty(dir) {
  if (!isEmptyDir(dir)) return null;
  try {
    fs.rmdirSync(dir);
    return dir;
  } catch {
    return null;
  }
}

/**
 * Remove what BrowserZap installed; with `purge`, also its config directory.
 *
 * Non-interactive, prints exactly what it removed, and refuses anything that is
 * not one of BrowserZap's own folders. Chrome holds a loaded unpacked extension
 * in its own profile, so that copy is the one thing it cannot remove — the
 * message says where to do it.
 */
function uninstallExtension(purge, { register = true } = {}) {
  const removed = [];
  const kept = [];
  const refused = [];

  // Remove the native messaging host first: it is the integration layer, and
  // leaving a registered host behind after uninstall would be a surprise.
  const setup = require('./setup');
  const host = setup.unregisterNativeHost({ configDir: configDir(), register });
  if (host.removed) removed.push(`${setup.hostManifestPath(configDir())}  (native messaging host)`);

  if (fs.existsSync(EXTENSION_HOME)) {
    const reason = unsafeTarget(EXTENSION_HOME);
    const name = readManifestName(EXTENSION_HOME);
    if (reason) {
      refused.push(`${EXTENSION_HOME} — ${reason}`);
    } else if (name !== null && !/^browserzap$/i.test(name)) {
      refused.push(`${EXTENSION_HOME} — it holds "${name}", not BrowserZap`);
    } else {
      removeTree(EXTENSION_HOME);
      removed.push(`${EXTENSION_HOME}  (installed extension copy)`);
      const parent = removeIfEmpty(EXTENSION_PARENT);
      if (parent) removed.push(`${parent}  (empty folder)`);
    }
  }

  const config = configDir();
  const configWhat = 'config, pairing token, workflows, run reports, screenshots and licence';
  if (purge && fs.existsSync(config)) {
    const reason = unsafeTarget(config);
    const ours = CONFIG_MARKERS.some((name) => fs.existsSync(path.join(config, name)));
    if (reason) {
      refused.push(`${config} — ${reason}`);
    } else if (!ours && !isEmptyDir(config)) {
      refused.push(`${config} — it holds no BrowserZap data`);
    } else {
      removeTree(config);
      removed.push(`${config}  (${configWhat})`);
    }
  } else if (fs.existsSync(config)) {
    kept.push(`${config}  (${configWhat})`);
  }

  const out = ['[browserzap] uninstall', ''];
  out.push(removed.length ? 'Removed:' : 'Nothing to remove — no installed extension copy or config folder was found.');
  for (const line of removed) out.push(`  ${line}`);
  if (kept.length) {
    out.push('', 'Kept:');
    for (const line of kept) out.push(`  ${line}`);
    out.push('', '  Run again with --purge to remove it too.');
  }
  out.push('', "Nothing outside BrowserZap's own folders was touched.");
  if (removed.length || kept.length) {
    out.push('Chrome keeps the copy it already loaded: chrome://extensions → BrowserZap → Remove.');
  }
  process.stdout.write(`${out.join('\n')}\n`);

  if (refused.length) {
    for (const line of refused) process.stderr.write(`[browserzap] refused: ${line}\n`);
    process.stderr.write('[browserzap] nothing was removed from that folder.\n');
    process.exit(1);
  }
  process.exit(0);
}

// ─── Subcommands ─────────────────────────────────────────────────────────────

/**
 * Bare words (`setup`, `doctor`, `uninstall`) are subcommands, so
 * `browserzap setup` works. Flags on their own keep their old meaning.
 */
const command = args[0] && !args[0].startsWith('-') ? args[0] : null;

// Inside WSL there is no Chrome to pair with and no Windows registry: BrowserZap
// runs on the Windows side and the agent in WSL starts it through interop.
if (require('./setup').insideWsl() && !process.env.BROWSERZAP_ALLOW_LINUX) {
  process.stderr.write('BrowserZap runs on Windows, next to Chrome. From WSL, start it through Windows:\n' +
    '  claude mcp add browserzap -- cmd.exe /c browserzap\n' +
    '(install it on Windows first: npm install -g browserzap, then browserzap setup). See docs/WSL.md.\n');
  process.exit(2);
}

const SUBCOMMANDS = new Set(['setup', 'doctor', 'uninstall', 'run', 'restart-bridge']);

if (command === 'setup') {
  // A source checkout has a built extension to load unpacked; an npm install has
  // none, and the store build is the extension there (D3). Nothing is copied:
  // setup only names the path a developer already has.
  const extensionPath = builtExtensionDir();
  require('./setup').setupCommand(args.slice(1), { extensionPath })
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`[browserzap] setup failed: ${err.message}\n`);
      process.exit(1);
    });
} else if (command === 'doctor') {
  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 && args[portIdx + 1] ? parseInt(args[portIdx + 1], 10) : undefined;
  require('./setup').doctor({ register: !args.includes('--no-registry'), port })
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`[browserzap] doctor failed: ${err.message}\n`);
      process.exit(1);
    });
} else if (command === 'run') {
  require('./cli-run').runCommand(args.slice(1))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`[browserzap] run failed: ${err.message}
`);
      process.exit(1);
    });
} else if (command === 'restart-bridge') {
  // A bridge that will not pair (another secret, an old version) holds the
  // port. Stop the node process holding it (never anything that is not node);
  // the extension's native host starts the current one with this install's secret.
  const { stopBridgeOnPort, isListening } = require('./probe');
  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 && args[portIdx + 1] ? parseInt(args[portIdx + 1], 10) : DEFAULT_PORT;
  stopBridgeOnPort(port).then(async (pids) => {
    const still = await isListening(port);
    process.stdout.write(pids.length
      ? `Stopped the bridge on 127.0.0.1:${port} (pid ${pids.join(', ')}). Open the BrowserZap side panel (or press Reconnect) to start the current one.\n`
      : `No BrowserZap bridge was holding 127.0.0.1:${port}.${still ? ' Something else listens there; it was left alone.' : ''}\n`);
    process.exit(still ? 1 : 0);
  }).catch((err) => {
    process.stderr.write(`[browserzap] restart-bridge failed: ${err.message}\n`);
    process.exit(1);
  });
} else if (command === 'uninstall') {
  uninstallExtension(args.includes('--purge'), { register: !args.includes('--no-registry') });
} else if (command === 'help') {
  args.push('--help');
} else if (command) {
  process.stderr.write(`Unknown command "${command}". Use: setup, doctor, restart-bridge, run, uninstall, or --help.\n`);
  process.exit(2);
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

if (args.includes('--uninstall')) {
  uninstallExtension(args.includes('--purge'));
} else if (args.includes('--purge')) {
  process.stderr.write('Usage: node bridge-server/index.js --uninstall --purge\n');
  process.exit(2);
}

if (args.includes('--extension') || args.includes('--extension-path')) {
  if (!installExtension()) process.exit(1);
  console.log(EXTENSION_HOME);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
browserzap — let an AI agent act on the browser tab you already have open.

Usage:
  browserzap setup                      One-time setup: register the native messaging host and
                                        optionally add the MCP server to detected clients
  browserzap setup --dev                Allow the unpacked developer build to connect (store-only otherwise)
  browserzap doctor                     Check the host manifest, registry, extension id and bridge
  browserzap restart-bridge             Replace a bridge that will not pair (another secret or version)
  browserzap uninstall [--purge]        Remove the host registration and installed extension copy
  browserzap run <workflow> [--params <file.csv|file.json>] [--stop-on-error]
                                        Run a saved workflow with no agent; one run per row (Pro for
                                        more than one). Exit code 0 when every run completed
  browserzap                            Start the MCP server (default)
  browserzap --bridge                   Start the standalone WebSocket bridge
  browserzap --extension                Developer: copy the built extension to the install folder (source checkout only)
  browserzap --uninstall                Remove the installed extension copy (keeps your data)
  browserzap --uninstall --purge
                                        Also remove the config folder (pairing token,
                                        workflows, run reports, screenshots, licence)
  browserzap --print-token              Print the pairing token (fallback if native messaging is unavailable)
  browserzap --port 9000                Use a custom bridge port
  browserzap --license <tok>            Activate a BrowserZap Pro licence
  browserzap --license-status           Show the plan and licence
  browserzap --license-remove           Go back to the free plan
  browserzap --logs [N]                 Show the last N session-log entries (--json, --session id)
  browserzap --screenshots              Show where screenshots are kept (--prune removes old ones now)
  browserzap --runs [N]                 Show the last N run and batch reports (--workflow name, --json)

The bridge listens on 127.0.0.1 only and requires the pairing token.
It is never reachable from the network.

MCP config (stdio):
  {
    "mcpServers": {
      "browserzap": {
        "command": "node",
        "args": [${JSON.stringify(path.join(__dirname, 'index.js'))}]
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

if (SUBCOMMANDS.has(command)) {
  // setup / doctor / run / uninstall run above and exit. Do not fall through to the
  // MCP server while their promise is still pending.
} else if (args.includes('--bridge')) {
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
