'use strict';
/**
 * One-time setup for the native messaging host.
 *
 * `browserzap setup` writes the host manifest and a launcher next to it, then
 * registers that manifest with Chrome under HKCU (no administrator rights).
 * It can also add the MCP server entry to Claude Code, Codex CLI, Cursor,
 * Windsurf, Claude Desktop, Gemini CLI, Command Code, OpenCode or a project
 * `.mcp.json`, but only after showing the exact change and getting an explicit yes.
 * It then offers the agent guide (agent-guide.js): a `browserzap` skill and a rule
 * block so an agent picks BrowserZap over Playwright for the person's own Chrome.
 *
 * Everything here takes its paths and its registry runner as options, so the
 * tests write to a sandbox and never touch the real HKCU or real client
 * configuration. `--no-registry` is the same seam for a CLI run.
 *
 * The helper holds no authority: the manifest only lets the BrowserZap
 * extension start it, and it answers with the install token over Chrome's
 * OS-level channel instead of a copy-pasted one (ADR-010).
 *
 * This file holds the `setup` command and its prompts, and still exports every
 * name tests and other callers imported from it. The work lives in host-install.js
 * (the native host and its registry keys), mcp-clients.js (client config files,
 * plan and apply), mcp-client-check.js (the live check of a configured client),
 * doctor.js, wsl.js (WSL detection) and extension-install.js (the store link and
 * the unpacked copy).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { configDir } = require('./secret');
const { planAgentGuide, applyAgentGuide, agentGuideStatus } = require('./agent-guide');
const {
  EXTENSION_ID,
  STORE_EXTENSION_ID,
  HOST_NAME,
  setDevExtensionAllowed,
} = require('./extension-id');
const {
  REGISTRY_KEY,
  EDGE_REGISTRY_KEY,
  hostDir,
  hostManifestPath,
  launcherPath,
  launcherContents,
  hostManifest,
  manifestTargets,
  writeNativeHost,
  registerNativeHost,
  unregisterNativeHost,
  readRegisteredManifest,
  defaultRegistryRunner,
  launcherTargets,
  blockingPolicy,
  fromNpxCache,
} = require('./host-install');
const {
  MCP_ENTRY,
  mcpClientFiles,
  clientDetected,
  planMcpClients,
  applyMcpPlan,
  tomlServers,
  mcpClientEntry,
  otherBrowserServer,
} = require('./mcp-clients');
const {
  commandOnDisk,
  windowsBatch,
  cmdArg,
  mcpHandshake,
  checkMcpClient,
  checkMcpClients,
} = require('./mcp-client-check');
const { RESTART_NOTICE, extensionManifestPath, doctor } = require('./doctor');
const { hasWsl, insideWsl } = require('./wsl');
const { STORE_URL } = require('./extension-install');

// ─── Commands ────────────────────────────────────────────────────────────────

function write(line = '') {
  process.stdout.write(`${line}\n`);
}

/** C:\Program Files\nodejs\node.exe → /mnt/c/Program Files/nodejs/node.exe (WSL's default mount). */
function wslPath(winPath) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : winPath;
}

/**
 * The command an agent inside WSL registers: the Windows MCP server, started
 * through interop. A global install is on the Windows PATH (`cmd.exe /c browserzap`);
 * otherwise Windows node.exe is run by its /mnt path, which needs no cmd quoting.
 */
function wslCommand({ nodePath = process.execPath, serverPath = MCP_ENTRY, globalInstall = !fromNpxCache() && !fs.existsSync(path.join(__dirname, '..', 'src')) } = {}) {
  return globalInstall
    ? 'claude mcp add browserzap -- cmd.exe /c browserzap'
    : `claude mcp add browserzap -- '${wslPath(nodePath)}' '${serverPath}'`;
}

/**
 * `browserzap setup`. `args` is everything after the command word.
 * Returns the process exit code.
 */
async function setupCommand(args = [], { extensionPath = null, dir = configDir() } = {}) {
  const yes = args.includes('--yes') || args.includes('-y');
  const skipClients = args.includes('--no-clients');
  const skipGuide = args.includes('--no-guide');
  const register = !args.includes('--no-registry');
  const dev = args.includes('--dev');

  // Saved before the host is registered: the manifest's allowed_origins must
  // name the ids this run enables (D4). A plain `setup` switches a developer
  // machine back to store only, and says so below.
  setDevExtensionAllowed(dir, dev);

  const result = registerNativeHost({ dir, register });
  write('BrowserZap setup');
  if (fromNpxCache()) {
    write('  Warning: this copy runs from the npx cache, which npm may clear; Chrome and your agent would then');
    write('  lose BrowserZap. Install it once with `npm install -g browserzap`, then run `browserzap setup`.');
  }
  write(`  Extension id${dev ? 's' : ''}: ${dev ? `${STORE_EXTENSION_ID} (store), ${EXTENSION_ID} (developer build)` : STORE_EXTENSION_ID}`);
  write(`  Extension mode: ${dev ? 'store + developer build (setup --dev)' : 'store only'}`);
  write(`  Host manifest: ${result.manifestPaths[0]}`);
  write(`  Launcher:      ${result.launcher}`);
  if (result.registryKey && register) {
    write(
      result.ok
        ? `  Registered:    ${result.registryKey}`
        : `  NOT registered: ${result.registryKey} — ${result.registry.map((r) => r.result.stderr).filter(Boolean).join(' ')}`,
    );
  } else if (result.registryKey) {
    write('  Registered:    skipped (--no-registry)');
  }
  write('');

  if (!skipClients) {
    const plans = planMcpClients();
    if (plans.length === 0) {
      write(`MCP clients: none detected (${mcpClientFiles().map((client) => client.label).join(', ')}).`);
    } else {
      write('MCP clients');
      for (const plan of plans) {
        if (plan.action === 'skip') {
          write(`  ${plan.label}: already configured in ${plan.file}`);
          continue;
        }
        if (plan.action === 'invalid') {
          write(`  ${plan.label}: ${plan.file} is not valid JSON — left unchanged`);
          continue;
        }
        write(`  ${plan.label} — ${plan.action === 'create' ? 'create' : 'add to'} ${plan.file}`);
        for (const line of plan.snippet.split('\n')) write(`    ${line}`);
        // A project's .mcp.json is usually committed and would carry this computer's paths: --yes never writes it,
        // only --project or a yes at the prompt does.
        let approved = plan.id === 'project' ? args.includes('--project') : yes;
        if (!approved && process.stdin.isTTY) {
          approved = await confirm(`    Add this to ${plan.label}? [y/N] `);
        }
        if (!approved) {
          write(`    not changed${process.stdin.isTTY ? '' : ' — run again with --yes to apply'}`);
          continue;
        }
        const applied = applyMcpPlan(plan);
        write(`    ${applied.changed ? 'added' : 'unchanged'}: ${applied.file}`);
      }
    }
    // Another browser MCP server would answer the same "open X" request with a
    // browser of its own. Named, so the person can route the agent; never
    // changed (C4).
    const other = otherBrowserServer();
    if (other) {
      write(`Another browser MCP server is configured (${other}). The agent guide below tells your agent to use`);
      write('BrowserZap when you mean your own Chrome. Another server\'s entry is never changed.');
    }
    write('');
  }

  if (!skipGuide) await offerAgentGuide({ yes });

  if (hasWsl()) {
    write('Using Claude Code (or another agent) inside WSL? Run this in WSL; BrowserZap still runs on Windows:');
    write(`  ${wslCommand()}`);
    write('  (other clients: command "cmd.exe", args ["/c", "browserzap"]; see docs/WSL.md)');
    write('');
  }

  write('Next:');
  write(`  1. Install the extension: ${STORE_URL}`);
  write('     (Chrome keeps it updated.)');
  if (extensionPath) {
    // A source checkout only: the store is the install path for a user (D3).
    write(`     Developer build: chrome://extensions → Developer mode → Load unpacked → ${extensionPath}`);
  }
  write('  2. Open the BrowserZap side panel. It connects automatically; no token to paste.');
  write('  3. Open your MCP client and start work. `browserzap doctor` re-checks this setup.');
  if (!dev && extensionPath) {
    write('  (To connect an unpacked build instead, run: browserzap setup --dev)');
  }
  write('');
  write(RESTART_NOTICE);
  return result.ok || !result.registryKey ? 0 : 1;
}

/**
 * The agent guide (agent-guide.js): a `browserzap` skill and a short rule block, so an agent with Playwright or a
 * browser skill installed still picks BrowserZap when the person means their own Chrome. One question for all
 * detected clients; every file is printed first. `--no-guide` skips it, `browserzap uninstall` removes it.
 */
async function offerAgentGuide({ yes = false, home = os.homedir() } = {}) {
  const plans = planAgentGuide({ home });
  const pending = plans.filter((plan) => plan.files.some((f) => f.action !== 'current' && f.action !== 'foreign'));
  if (plans.length === 0) return;
  write('Agent guide (so your agent picks BrowserZap, not Playwright or a headless browser, for your Chrome)');
  for (const plan of plans) {
    for (const f of plan.files) {
      const what = f.kind === 'skill' ? 'skill' : 'rule block';
      const verb = { create: 'create', append: 'add to', update: 'update', current: 'up to date', foreign: 'left alone (not ours)' }[f.action];
      write(`  ${plan.label} ${what}: ${verb} ${f.file}`);
    }
  }
  if (pending.length === 0) { write(''); return; }
  let approved = yes;
  if (!approved && process.stdin.isTTY) approved = await confirm('  Install the agent guide? [y/N] ');
  if (!approved) {
    write(`  not installed${process.stdin.isTTY ? '' : ' — run again with --yes to install'}`);
    write('');
    return;
  }
  for (const plan of pending) {
    for (const file of applyAgentGuide(plan)) write(`  written: ${file}`);
  }
  write('');
}

function confirm(question) {
  return new Promise((resolve) => {
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

module.exports = {
  STORE_URL,
  launcherTargets,
  blockingPolicy,
  fromNpxCache,
  REGISTRY_KEY,
  EDGE_REGISTRY_KEY,
  HOST_NAME,
  MCP_ENTRY,
  hasWsl,
  insideWsl,
  wslCommand,
  wslPath,
  hostDir,
  hostManifestPath,
  launcherPath,
  launcherContents,
  hostManifest,
  manifestTargets,
  writeNativeHost,
  registerNativeHost,
  unregisterNativeHost,
  readRegisteredManifest,
  defaultRegistryRunner,
  mcpClientFiles,
  clientDetected,
  planMcpClients,
  applyMcpPlan,
  tomlServers,
  mcpClientEntry,
  checkMcpClient,
  checkMcpClients,
  commandOnDisk,
  windowsBatch,
  cmdArg,
  mcpHandshake,
  otherBrowserServer,
  RESTART_NOTICE,
  extensionManifestPath,
  doctor,
  setupCommand,
  offerAgentGuide,
  agentGuideStatus,
};
