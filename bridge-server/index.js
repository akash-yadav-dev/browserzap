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
 *   node bridge-server/index.js profiles        # Chrome profiles the bridge can act in
 *   node bridge-server/index.js --extension     # copy + print the built extension (developer)
 *   node bridge-server/index.js --uninstall     # remove the installed extension copy
 *   node bridge-server/index.js --print-token   # print the pairing token
 */

const fs = require('fs');
const path = require('path');

const { getOrCreateSecret, secretPath, configDir } = require('./secret');
const { DEFAULT_PORT } = require('./constants');
const { insideWsl } = require('./wsl');

const args = process.argv.slice(2);

// ─── Subcommands ─────────────────────────────────────────────────────────────

/**
 * Bare words (`setup`, `doctor`, `uninstall`) are subcommands, so
 * `browserzap setup` works. Flags on their own keep their old meaning.
 */
const command = args[0] && !args[0].startsWith('-') ? args[0] : null;

// Inside WSL there is no Chrome to pair with and no Windows registry: BrowserZap
// runs on the Windows side and the agent in WSL starts it through interop.
if (insideWsl() && !process.env.BROWSERZAP_ALLOW_LINUX) {
  process.stderr.write('BrowserZap runs on Windows, next to Chrome. From WSL, start it through Windows:\n' +
    '  claude mcp add browserzap -- cmd.exe /c browserzap\n' +
    '(install it on Windows first: npm install -g browserzap, then browserzap setup). See docs/WSL.md.\n');
  process.exit(2);
}

const SUBCOMMANDS = new Set(['setup', 'doctor', 'profiles', 'uninstall', 'run', 'restart-bridge']);

if (command === 'setup') {
  // A source checkout has a built extension to load unpacked; an npm install has
  // none, and the store build is the extension there (D3). Nothing is copied:
  // setup only names the path a developer already has.
  const { builtExtensionDir } = require('./extension-install');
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
  require('./doctor').doctor({ register: !args.includes('--no-registry'), port, json: args.includes('--json') })
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`[browserzap] doctor failed: ${err.message}\n`);
      process.exit(1);
    });
} else if (command === 'profiles') {
  // Answers, then lets the process end on its own so a piped `--json` is never cut short.
  require('./profiles-command').profilesCommand(args.slice(1))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      process.stderr.write(`[browserzap] profiles failed: ${err.message}\n`);
      process.exitCode = 1;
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
      : `No BrowserZap bridge was holding 127.0.0.1:${port}.${still ? ' Something listens there that did not identify itself as a BrowserZap bridge within 3 seconds (another program, or a bridge that is stuck); it was left alone. Close that program, or end the stuck node process in Task Manager, then run this again.' : ''}\n`);
    process.exit(still ? 1 : 0);
  }).catch((err) => {
    process.stderr.write(`[browserzap] restart-bridge failed: ${err.message}\n`);
    process.exit(1);
  });
} else if (command === 'uninstall') {
  require('./extension-install').uninstallExtension(args.includes('--purge'), { register: !args.includes('--no-registry') });
} else if (command === 'help') {
  args.push('--help');
} else if (command) {
  process.stderr.write(`Unknown command "${command}". Use: setup, doctor, profiles, restart-bridge, run, uninstall, or --help.\n`);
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
  const { readLog, logDir, timingStats } = require('./session-log');
  const after = args[args.indexOf('--logs') + 1];
  const timings = args.includes('--timings');
  // --timings reads a week by default: percentiles over 50 calls say little.
  const limit = after && /^\d+$/.test(after) ? Number(after) : timings ? 5000 : 50;
  const sessionIdx = args.indexOf('--session');
  const session = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined;
  const entries = readLog({ limit, session, ...(timings ? { days: 7 } : {}) });
  if (timings) {
    // p50 / p90 per tool and phase (perf wave 1). Numbers only: the log holds no values to show.
    const rows = timingStats(entries);
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(rows)}\n`);
    } else if (rows.length === 0) {
      process.stdout.write('No tool calls in the session log yet.\n');
    } else {
      const fmt = (s) => (s && s.p50 !== null ? `${s.p50}/${s.p90}` : '-');
      process.stdout.write(`Timings over ${entries.length} log entries (ms, p50/p90; phases from results that report them)\n`);
      for (const row of rows) {
        const phases = Object.entries(row.phases).map(([k, s]) => `${k} ${fmt(s)}`).join(' · ');
        process.stdout.write(`${row.tool.padEnd(24)} ${String(row.calls).padStart(5)} calls  total ${fmt(row.ms).padEnd(12)}${phases ? ` ${phases}` : ''}\n`);
      }
    }
  } else if (args.includes('--json')) {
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
  require('./extension-install').uninstallExtension(args.includes('--purge'), { register: !args.includes('--no-registry') });
} else if (args.includes('--purge')) {
  process.stderr.write('Usage: node bridge-server/index.js --uninstall --purge\n');
  process.exit(2);
}

if (args.includes('--extension') || args.includes('--extension-path')) {
  const { installExtension, EXTENSION_HOME } = require('./extension-install');
  if (!installExtension()) process.exit(1);
  console.log(EXTENSION_HOME);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  const { EXTENSION_HOME } = require('./extension-install');
  console.log(`
browserzap — let an AI agent act on the browser tab you already have open.

Usage:
  browserzap setup                      One-time setup: register the native messaging host,
                                        optionally add the MCP server to detected clients, and
                                        install the agent guide (a skill + rule so agents pick
                                        BrowserZap over Playwright). --no-guide skips the guide
                                        --yes applies without asking, except a project .mcp.json
                                        (add --project for that)
  browserzap setup --dev               Allow the unpacked developer build to connect (store-only otherwise)
  browserzap doctor                     Check the host manifest, registry, extension id, bridge and MCP clients
  browserzap doctor --json              The same checks as one JSON object (id, label, pass, detail, file)
  browserzap profiles [--json]          Chrome profiles the bridge can act in now, and the ones it knew before
                                        but cannot see (--json prints the bridge's own answer)
  browserzap profiles --forget          Forget which profile each site was found in (browser_profile_probe find)
                                        and the profile each MCP client chose last from a folder
  browserzap restart-bridge             Replace a bridge that will not pair (another secret or version)
  browserzap uninstall [--purge]        Remove the host registration, installed extension copy
                                        and agent guide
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
  browserzap --logs [N]                 Show the last N session-log entries (--json, --session id;
                                        --timings: p50/p90 per tool and phase over the last 7 days)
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
