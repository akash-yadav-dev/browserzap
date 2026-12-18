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
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { regExecutable, systemExecutable, cmdExecutable } = require('./system-bin');

const { version: PACKAGE_VERSION } = require('../package.json');
const { configDir } = require('./secret');
const { isListening, helloProbe } = require('./probe');
const { DEFAULT_PORT } = require('./constants');
const { planAgentGuide, applyAgentGuide, agentGuideStatus } = require('./agent-guide');
const { readSecret } = require('./secret');
const {
  EXTENSION_ID,
  STORE_EXTENSION_ID,
  HOST_NAME,
  allowedOrigins,
  allowedExtensionIds,
  setDevExtensionAllowed,
  extensionIdFromKey,
} = require('./extension-id');

const HOST_DIR_NAME = 'native-host';
const NATIVE_HOST_SCRIPT = path.join(__dirname, 'native-host.js');
const MCP_ENTRY = path.join(__dirname, 'index.js');
/** The Chrome Web Store listing (STORE_EXTENSION_ID): the only install path for a user (D3). */
const STORE_URL = `https://chromewebstore.google.com/detail/${STORE_EXTENSION_ID}`;

/** HKCU only: no administrator rights, and the key is per-user by design. */
const REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;
/**
 * Microsoft Edge reads its own key (ROADMAP 0.5.3). Edge installs Chrome Web Store
 * extensions and loads the same unpacked folder, with the same extension id, so the
 * one host manifest serves both browsers.
 */
const EDGE_REGISTRY_KEY = `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`;
const REGISTRY_KEYS = [REGISTRY_KEY, EDGE_REGISTRY_KEY];

function hostDir(dir = configDir()) {
  return path.join(dir, HOST_DIR_NAME);
}

function launcherName(platform = process.platform) {
  return platform === 'win32' ? 'browserzap-native-host.cmd' : 'browserzap-native-host.sh';
}

function launcherPath(dir = configDir(), platform = process.platform) {
  return path.join(hostDir(dir), launcherName(platform));
}

function hostManifestPath(dir = configDir()) {
  return path.join(hostDir(dir), `${HOST_NAME}.json`);
}

/**
 * Where Chrome expects the host manifest.
 *
 * Windows reads the registry, so the manifest can live in BrowserZap's config
 * folder. macOS and Linux read fixed user-level directories; those paths are
 * written too, untested, so the same code can grow beyond Windows.
 */
function manifestTargets({ platform = process.platform, home = os.homedir(), dir = configDir() } = {}) {
  if (platform === 'win32') return [hostManifestPath(dir)];
  if (platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support');
    return [
      path.join(support, 'Google', 'Chrome', 'NativeMessagingHosts', `${HOST_NAME}.json`),
      path.join(support, 'Microsoft Edge', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    ];
  }
  return [
    path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    path.join(home, '.config', 'microsoft-edge', 'NativeMessagingHosts', `${HOST_NAME}.json`),
  ];
}

function launcherContents({ platform = process.platform, nodePath = process.execPath, hostScript = NATIVE_HOST_SCRIPT } = {}) {
  if (platform === 'win32') {
    // %* forwards Chrome's arguments: the caller origin (argv[2]) and
    // --parent-window. Quotes matter: Node may live under "Program Files".
    return `@echo off\r\n"${nodePath}" "${hostScript}" %*\r\n`;
  }
  return `#!/bin/sh\nexec "${nodePath}" "${hostScript}" "$@"\n`;
}

/** The manifest Chrome reads. `path` is the launcher, so any Node version can run it. */
function hostManifest({ dir = configDir(), platform = process.platform, nodePath = process.execPath } = {}) {
  return {
    name: HOST_NAME,
    description: 'BrowserZap bridge helper: starts the local bridge and hands this extension its pairing token.',
    path: launcherPath(dir, platform),
    type: 'stdio',
    // Store id only, unless `setup --dev` saved the developer build (D4).
    allowed_origins: allowedOrigins(allowedExtensionIds({ dir })),
  };
}

function writeFileAtomic(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  // Replaced whole, never truncated in place (a client writing the same file meanwhile never sees half of it),
  // keeping the mode the file had.
  if (mode === undefined) { try { mode = fs.statSync(file).mode & 0o777; } catch { mode = 0o600; } }
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

/** Write the launcher and the host manifest (all platform locations). */
function writeNativeHost({ dir = configDir(), platform = process.platform, nodePath = process.execPath, home = os.homedir() } = {}) {
  const launcher = launcherPath(dir, platform);
  writeFileAtomic(launcher, launcherContents({ platform, nodePath }), 0o700);
  const manifest = hostManifest({ dir, platform, nodePath });
  const manifests = manifestTargets({ platform, dir, home });
  for (const target of manifests) writeFileAtomic(target, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
  return { launcher, manifest, manifestPaths: manifests };
}

/** Default registry runner. BROWSERZAP_REG_BIN exists so tests can point at a stub. */
function defaultRegistryRunner(argv) {
  const bin = regExecutable();
  const result = spawnSync(bin, argv, { encoding: 'utf8', windowsHide: true });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? (result.error ? result.error.message : ''),
  };
}

/**
 * The Node binary and host script a launcher runs: the first two quoted paths
 * in it (`"node" "native-host.js" %*` on Windows, `exec "node" "…" "$@"` elsewhere).
 */
function launcherTargets(text) {
  const quoted = [...String(text).matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '$@');
  return { node: quoted[0] ?? null, script: quoted[1] ?? null };
}

const POLICY_ROOTS = ['HKLM\\SOFTWARE\\Policies\\Google\\Chrome', 'HKCU\\SOFTWARE\\Policies\\Google\\Chrome'];

/** Values of one Chrome list policy (`reg query <root>\\<name>` prints `    1    REG_SZ    value`), across HKLM and HKCU. */
function policyList(name, run) {
  const values = [];
  for (const root of POLICY_ROOTS) {
    const result = run(['query', `${root}\\${name}`]);
    if (result.status !== 0) continue;
    for (const match of String(result.stdout ?? '').matchAll(/^\s+\S+\s+REG_SZ\s+(.+?)\s*$/gm)) values.push(match[1]);
  }
  return values;
}

/**
 * Chrome enterprise policy that stops BrowserZap, in words, or null. Checks
 * the native-messaging block/allow lists and the extension install lists.
 */
function blockingPolicy(run, { hostName = HOST_NAME, extensionId = EXTENSION_ID } = {}) {
  const nmBlock = policyList('NativeMessagingBlocklist', run);
  const nmAllow = policyList('NativeMessagingAllowlist', run);
  if (nmBlock.includes(hostName) || (nmBlock.includes('*') && !nmAllow.includes(hostName))) {
    return `Chrome policy NativeMessagingBlocklist blocks ${nmBlock.includes(hostName) ? hostName : 'all native helpers'}`;
  }
  const extBlock = policyList('ExtensionInstallBlocklist', run);
  const extAllow = policyList('ExtensionInstallAllowlist', run);
  if (extBlock.includes(extensionId) || (extBlock.includes('*') && !extAllow.includes(extensionId))) {
    return `Chrome policy ExtensionInstallBlocklist blocks ${extBlock.includes(extensionId) ? 'the BrowserZap extension' : 'extensions that are not allow-listed'}`;
  }
  return null;
}

/** Read the default (unnamed) value of the host's HKCU key (Chrome's unless `key` is given), or null. */
function readRegisteredManifest({ run = defaultRegistryRunner, key = REGISTRY_KEY } = {}) {
  const result = run(['query', key, '/ve']);
  if (result.status !== 0) return null;
  // REG_SZ    C:\path\to\manifest.json
  const match = /REG_SZ\s+(.+?)\s*$/m.exec(result.stdout ?? '');
  if (!match) return null;
  return match[1].replace(/^"|"$/g, '');
}

/**
 * Write the manifest and register it with Chrome (Windows). On macOS/Linux the
 * manifest file in Chrome's directory is the registration, so nothing else is
 * written. Idempotent: `reg add /f` overwrites the same value.
 */
function registerNativeHost({
  dir = configDir(),
  platform = process.platform,
  nodePath = process.execPath,
  home = os.homedir(),
  run = defaultRegistryRunner,
  register = true,
} = {}) {
  const written = writeNativeHost({ dir, platform, nodePath, home });
  const registry = [];
  if (platform === 'win32' && register) {
    for (const key of REGISTRY_KEYS) {
      const command = ['add', key, '/ve', '/t', 'REG_SZ', '/d', written.manifestPaths[0], '/f'];
      registry.push({ command, result: run(command) });
    }
  }
  return {
    ...written,
    registryKey: platform === 'win32' ? REGISTRY_KEY : null,
    registry,
    ok: registry.every((entry) => entry.result.status === 0),
  };
}

function removeIfEmpty(dir) {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // Already gone or not empty.
  }
}

/**
 * Remove the host manifest and registry key. Only ever called when BrowserZap
 * wrote a manifest: a machine that never ran `setup` must not have its
 * registry touched (that is also what keeps the tests off the real HKCU).
 */
function unregisterNativeHost({
  dir = configDir(),
  platform = process.platform,
  home = os.homedir(),
  run = defaultRegistryRunner,
  register = true,
} = {}) {
  const manifests = manifestTargets({ platform, dir, home });
  const existed = manifests.some((file) => fs.existsSync(file));
  if (!existed) {
    return { removed: false, reason: 'BrowserZap has no native messaging host registered', manifests: [] };
  }

  const registry = [];
  if (platform === 'win32' && register) {
    // An install from before Edge support has no Edge key: that delete fails harmlessly.
    for (const key of REGISTRY_KEYS) registry.push({ command: ['delete', key, '/f'], result: run(['delete', key, '/f']) });
  }
  for (const file of manifests) fs.rmSync(file, { force: true });
  fs.rmSync(launcherPath(dir, platform), { force: true });
  for (const file of manifests) removeIfEmpty(path.dirname(file));
  removeIfEmpty(hostDir(dir));
  return { removed: true, manifests, registry };
}

// ─── MCP client configuration ────────────────────────────────────────────────

function readJson(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A client config that exists but cannot be parsed must never be overwritten. */
function jsonUsable(file) {
  if (!fs.existsSync(file)) return true;
  const config = readJson(file);
  return Boolean(config) && typeof config === 'object';
}

function tomlPath(value) {
  return value.split(path.sep).join('/');
}

function codexBlock({ nodePath, serverPath }) {
  return `[mcp_servers.browserzap]\ncommand = "${tomlPath(nodePath)}"\nargs = ["${tomlPath(serverPath)}"]\n`;
}

/** `%APPDATA%` on Windows, Application Support on macOS, the XDG folder elsewhere. */
function appSupportDir({ home = os.homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') return path.join(home, 'AppData', 'Roaming');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  return path.join(home, '.config');
}

/** Folders that make the folder `setup` runs in a project, for a project-scope `.mcp.json`. */
const PROJECT_MARKERS = ['.git', 'package.json'];

/** Every `[mcp_servers.<name>]` table in a Codex CLI config, by name (no TOML parser, no new dependency). */
function tomlServers(text) {
  const servers = {};
  let name = null;
  let block = [];
  const flush = () => {
    if (name === null) return;
    const body = block.join('\n');
    const command = /^\s*command\s*=\s*"([^"]*)"/m.exec(body)?.[1] ?? null;
    const argsText = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(body)?.[1] ?? '';
    servers[name] = { command, args: [...argsText.matchAll(/"([^"]*)"/g)].map((match) => match[1]) };
  };
  for (const line of String(text).split(/\r?\n/)) {
    // Quoted names and a trailing comment count: missing one would append a second table and break Codex.
    const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      flush();
      name = header[1] ?? header[2] ?? header[3];
      block = [];
      continue;
    }
    if (/^\s*\[/.test(line)) {
      flush();
      name = null;
      block = [];
      continue;
    }
    if (name !== null) block.push(line);
  }
  flush();
  return servers;
}

/**
 * OpenCode reads `opencode.json` or `opencode.jsonc`. Edit the one in use rather than adding a second file; a
 * .jsonc with comments does not parse, so it is reported and left unchanged like any unreadable config.
 */
function openCodeConfig(home) {
  const dir = path.join(home, '.config', 'opencode');
  const json = path.join(dir, 'opencode.json');
  const jsonc = path.join(dir, 'opencode.jsonc');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
}

/**
 * Every MCP client setup knows about, and the file each one reads.
 *
 * `folder` is the client's own folder: it is there once the client has run,
 * even before it has a config file, so setup can offer to create one. A client
 * whose file cannot be parsed is never written to (it is reported instead).
 */
function mcpClientFiles({ home = os.homedir(), platform = process.platform, cwd = process.cwd() } = {}) {
  const windsurf = path.join(home, '.codeium', 'windsurf', 'mcp_config.json');
  const claudeDesktop = path.join(appSupportDir({ home, platform }), 'Claude', 'claude_desktop_config.json');
  return [
    { id: 'claude-code', label: 'Claude Code', file: path.join(home, '.claude.json'), kind: 'json', folder: path.join(home, '.claude') },
    { id: 'codex', label: 'Codex CLI', file: path.join(home, '.codex', 'config.toml'), kind: 'toml', folder: path.join(home, '.codex') },
    { id: 'cursor', label: 'Cursor', file: path.join(home, '.cursor', 'mcp.json'), kind: 'json', folder: path.join(home, '.cursor') },
    { id: 'windsurf', label: 'Windsurf', file: windsurf, kind: 'json', folder: path.dirname(windsurf) },
    { id: 'claude-desktop', label: 'Claude Desktop', file: claudeDesktop, kind: 'json', folder: path.dirname(claudeDesktop) },
    { id: 'gemini-cli', label: 'Gemini CLI', file: path.join(home, '.gemini', 'settings.json'), kind: 'json', folder: path.join(home, '.gemini') },
    // 0.9.1: both were set up by hand before, and agents in them fell back to Playwright. Command Code reads
    // `mcpServers` with an explicit stdio transport; OpenCode has its own shape (`mcp`, a command array).
    { id: 'command-code', label: 'Command Code', file: path.join(home, '.commandcode', 'mcp.json'), kind: 'json', folder: path.join(home, '.commandcode'), extra: { transport: 'stdio', enabled: true } },
    { id: 'opencode', label: 'OpenCode', file: openCodeConfig(home), kind: 'opencode', folder: path.join(home, '.config', 'opencode') },
    // Project scope: the `.mcp.json` of the folder `setup` was run in. Only
    // offered where there is a project to hold one, and never in BrowserZap's
    // own checkout — that one has `npm run config` to print a snippet.
    { id: 'project', label: 'Project .mcp.json', file: path.join(cwd, '.mcp.json'), kind: 'json', markers: PROJECT_MARKERS },
  ];
}

/** Whether a client is on this computer at all: its file, its folder, or a project marker. */
function clientDetected(client, { cwd = process.cwd() } = {}) {
  if (fs.existsSync(client.file)) return true;
  if (client.folder && fs.existsSync(client.folder)) return true;
  if (!client.markers) return false;
  if (path.resolve(cwd) === path.resolve(path.join(__dirname, '..'))) return false;
  return client.markers.some((marker) => fs.existsSync(path.join(cwd, marker)));
}

/**
 * The `browserzap` entry in one client's config, or why there is none:
 * `present` is the file, `parses` its shape. Reads only — an unparsable file is
 * reported and never rewritten.
 */
function mcpClientEntry(client) {
  if (!fs.existsSync(client.file)) return { ok: false, present: false, parses: true, unconfigured: true, detail: 'no config file yet' };
  if (client.kind === 'toml') {
    let text = '';
    try { text = fs.readFileSync(client.file, 'utf8'); } catch { return { ok: false, present: true, parses: false, detail: 'the file cannot be read' }; }
    const entry = tomlServers(text).browserzap;
    if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
    if (!entry.command) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
    return { ok: true, present: true, parses: true, command: entry.command, args: entry.args };
  }
  const config = readJson(client.file);
  if (!config || typeof config !== 'object') return { ok: false, present: true, parses: false, detail: 'not valid JSON — left unchanged' };
  if (client.kind === 'opencode') {
    const entry = config.mcp?.browserzap;
    if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
    const argv = Array.isArray(entry.command) ? entry.command.map(String) : [];
    if (!argv[0]) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
    return { ok: true, present: true, parses: true, command: argv[0], args: argv.slice(1) };
  }
  const entry = config.mcpServers?.browserzap;
  if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
  if (typeof entry.command !== 'string' || !entry.command) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
  return { ok: true, present: true, parses: true, command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [] };
}

/**
 * Whether a configured command is a file on this computer: an absolute path
 * must exist, any other value is looked up on PATH (a bare `node` or `npx`).
 */
function commandOnDisk(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string' || !command) return false;
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return fs.existsSync(command);
  const extensions = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)] : [''];
  const folders = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  return folders.some((folder) => extensions.some((ext) => fs.existsSync(path.join(folder, `${command}${ext}`))
    || fs.existsSync(path.join(folder, `${command}${ext.toLowerCase()}`))));
}

/**
 * Whether a command is a Windows batch file (npx, pnpm and yarn are .cmd shims). Node refuses to spawn one
 * without a shell (CVE-2024-27980), so doctor reported a working `npx …` entry as broken. Resolved the way
 * Windows does: the first PATH folder that has the name with a PATHEXT extension decides.
 */
function windowsBatch(command, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof command !== 'string' || !command) return false;
  if (/\.(cmd|bat)$/i.test(command)) return true;
  if (path.extname(command) || path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return false;
  const extensions = (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean);
  for (const folder of String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
    // Windows file names ignore case; checking both spellings keeps this right on a case-sensitive disk too.
    const found = extensions.find((ext) => fs.existsSync(path.join(folder, `${command}${ext}`))
      || fs.existsSync(path.join(folder, `${command}${ext.toLowerCase()}`)));
    if (found) return /^\.(cmd|bat)$/i.test(found);
  }
  return false;
}

/**
 * One argument for cmd.exe, quoted only when it has to be. cmd expands `%NAME%` even inside quotes and has no reliable
 * way to carry a `"`, so an argument with either (or a line break) is refused instead of being passed on half-escaped.
 * The text is the person's own MCP client entry (doctor only), so refusing is cheap and safe.
 */
function cmdArg(value) {
  const text = String(value);
  if (/["%\r\n\0]/.test(text)) {
    throw Object.assign(new Error('an argument has a character cmd.exe cannot pass safely'), { code: 'UNSAFE_CMD_ARG' });
  }
  return /[\s&|<>^()!]/.test(text) ? `"${text}"` : text;
}

/** The MCP revision this handshake asks for; the server negotiates down if it knows an older one. */
const MCP_PROTOCOL_VERSION = '2025-06-18';
/** The whole live check, from spawn to answer: two seconds (E1). */
const MCP_INITIALIZE_TIMEOUT_MS = 2000;
const HANDSHAKE_ID = 1;

/**
 * One MCP `initialize` over stdio, and one line back (E1). The child is
 * stopped whatever the answer, so a doctor run leaves no server behind. Never
 * prints the environment or the pairing secret: only a short reason.
 */
function mcpHandshake({ command, args = [], timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, spawnProcess = spawn, batch = false } = {}) {
  return new Promise((resolve) => {
    let child = null;
    let buffer = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.stdin?.end(); } catch { /* already closed */ }
      // cmd.exe's own children (npx's node) outlive a kill of cmd.exe: end the whole tree.
      if (batch && child?.pid) {
        try { spawnSync(systemExecutable('taskkill'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
      }
      try { child?.kill(); } catch { /* already gone */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: `no answer in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
    try {
      child = batch
        ? spawnProcess(cmdExecutable(), ['/d', '/s', '/c', `"${[command, ...args].map(cmdArg).join(' ')}"`],
          { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true })
        : spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (error) {
      finish({ ok: false, reason: error?.code === 'UNSAFE_CMD_ARG'
        ? 'the command line has a % or a quote that cmd.exe cannot pass safely, so it was not started'
        : 'the command could not be started' });
      return;
    }
    child.on('error', () => finish({ ok: false, reason: 'the command could not be started' }));
    // 'close' rather than 'exit': every line the server wrote has been read by then.
    child.on('close', (code) => finish({ ok: false, reason: `the server stopped (${code ?? 'no exit code'}) before it answered` }));
    child.stdout?.on('data', (chunk) => {
      buffer += String(chunk);
      for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message = null;
        try { message = JSON.parse(line); } catch { continue; } // a log line on stdout: keep reading
        if (message?.id !== HANDSHAKE_ID) continue;
        if (message.error) finish({ ok: false, reason: `initialize refused (${message.error.code ?? 'no code'})` });
        else finish({ ok: true });
        return;
      }
    });
    child.stdin?.on('error', () => finish({ ok: false, reason: 'the server closed its input' }));
    try {
      const request = {
        jsonrpc: '2.0',
        id: HANDSHAKE_ID,
        method: 'initialize',
        params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'browserzap-doctor', version: PACKAGE_VERSION } },
      };
      child.stdin.write(`${JSON.stringify(request)}\n`);
    } catch {
      finish({ ok: false, reason: 'the server closed its input' });
    }
  });
}

/**
 * Everything one MCP client's registration is checked for: the file parses, the
 * `browserzap` entry is there, its command is on disk, and a live `initialize`
 * is answered.
 */
async function checkMcpClient(client, { platform = process.platform, spawnProcess = spawn, timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, env = process.env } = {}) {
  const entry = mcpClientEntry(client);
  const check = {
    id: client.id,
    label: client.label,
    file: client.file,
    parses: entry.parses,
    entry: entry.ok,
    // `configured` is false when BrowserZap is simply not set up in this client
    // yet (no config file, or no browserzap entry in it). That is not a broken
    // setup — `doctor` reports it as information, not as a failed check — while
    // an entry that is present but unusable still fails (E1).
    configured: entry.ok,
    commandExists: false,
    handshake: false,
    pass: false,
  };
  // Nothing to check when BrowserZap was never added here (E1): either there is
  // no config file, or it has no `browserzap` entry. A file that does not
  // parse, or an entry that is present but unusable, is still a failure below.
  if (!entry.ok && entry.unconfigured) {
    return { ...check, pass: true, detail: 'BrowserZap is not configured in this client yet', nextAction: 'Run: browserzap setup to add BrowserZap to this client' };
  }
  if (!entry.ok) return { ...check, detail: entry.detail, nextAction: 'Run: browserzap setup' };
  if (!commandOnDisk(entry.command, { env, platform })) {
    return {
      ...check,
      detail: `the entry runs ${entry.command}, which is not on this computer`,
      nextAction: 'Node or BrowserZap moved (a Node version switch with fnm, Volta or nvm, or a reinstall). Run: browserzap setup',
    };
  }
  check.commandExists = true;
  // A project's .mcp.json came with the folder (a cloned repository), not from this person: never run its command.
  if (client.id === 'project') {
    return { ...check, pass: true, detail: 'entry present; a project file is not started by doctor (it came with the folder)' };
  }
  const batch = windowsBatch(entry.command, { env, platform });
  // An npx entry resolves (and may fetch) its package before it can answer: give it longer than a node path.
  const answer = await mcpHandshake({
    command: entry.command, args: entry.args, spawnProcess, batch,
    timeoutMs: batch ? Math.max(timeoutMs, 10000) : timeoutMs,
  });
  if (answer.ok) return { ...check, handshake: true, pass: true, detail: 'entry present, initialize answered' };
  return {
    ...check,
    detail: `the entry runs, but initialize went unanswered: ${answer.reason}`,
    nextAction: 'Start the client once and run browserzap doctor again; if it still fails, run: browserzap setup',
  };
}

/**
 * Every client setup knows about that is on this computer, checked the way
 * that client reads it (E1). A file that cannot be parsed is reported, never
 * written to.
 */
async function checkMcpClients({ home = os.homedir(), platform = process.platform, cwd = process.cwd(), spawnProcess = spawn, timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, env = process.env } = {}) {
  const checks = [];
  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    checks.push(await checkMcpClient(client, { platform, spawnProcess, timeoutMs, env }));
  }
  return checks;
}

/** Servers that drive a browser of their own: named, never touched (C4). */
const OTHER_BROWSER_MCP = /playwright|chrome-devtools|browser-use|puppeteer|stagehand/i;

/** Every server one client has configured, by name: `mcpServers` in JSON, `[mcp_servers.*]` in TOML. */
function clientServers(client) {
  if (client.kind === 'toml') {
    let text = '';
    try { text = fs.readFileSync(client.file, 'utf8'); } catch { return {}; }
    return tomlServers(text);
  }
  const config = readJson(client.file);
  if (client.kind === 'opencode') {
    // OpenCode: `mcp.<name>.command` is an array; shown here in the shape the other clients use.
    const out = {};
    for (const [name, entry] of Object.entries(config?.mcp && typeof config.mcp === 'object' ? config.mcp : {})) {
      const argv = Array.isArray(entry?.command) ? entry.command.map(String) : [];
      out[name] = { command: argv[0] ?? '', args: argv.slice(1) };
    }
    return out;
  }
  const servers = config?.mcpServers;
  return servers && typeof servers === 'object' ? servers : {};
}

/**
 * The name of another browser MCP server a detected client already has, or
 * null. Detection only: nothing of another server's entry is changed, and it
 * is never read for more than its name and command (C4).
 */
function otherBrowserServer({ home = os.homedir(), platform = process.platform, cwd = process.cwd() } = {}) {
  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    for (const [name, server] of Object.entries(clientServers(client))) {
      if (name === 'browserzap') continue;
      const command = typeof server?.command === 'string' ? server.command : '';
      const args = Array.isArray(server?.args) ? server.args.join(' ') : '';
      if (OTHER_BROWSER_MCP.test(name) || OTHER_BROWSER_MCP.test(command) || OTHER_BROWSER_MCP.test(args)) return name;
    }
  }
  return null;
}

/**
 * What `setup` would change in each installed MCP client. `before`/`after` are
 * the exact snippets printed for confirmation; `file` is only written when the
 * person says yes.
 */
/** The `browserzap` entry as one client expects it. */
function clientEntryShape(client, { nodePath, serverPath }) {
  if (client.kind === 'opencode') return { type: 'local', command: [nodePath, serverPath], enabled: true };
  return { ...(client.extra ?? {}), command: nodePath, args: [serverPath] };
}

function planMcpClients({ home = os.homedir(), platform = process.platform, cwd = process.cwd(), nodePath = process.execPath, serverPath = MCP_ENTRY } = {}) {
  const plans = [];

  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    const plan = {
      id: client.id,
      label: client.label,
      file: client.file,
      kind: client.kind,
      action: 'create',
      snippet: client.kind === 'toml'
        ? codexBlock({ nodePath, serverPath }).trimEnd()
        : JSON.stringify({ browserzap: clientEntryShape(client, { nodePath, serverPath }) }, null, 2),
      ...(client.extra ? { extra: client.extra } : {}),
    };
    if (client.kind === 'toml') {
      let content = '';
      try { content = fs.readFileSync(client.file, 'utf8'); } catch { /* new file */ }
      const configured = Boolean(tomlServers(content).browserzap);
      plans.push({
        ...plan,
        action: configured ? 'skip' : (content ? 'update' : 'create'),
        ...(configured ? { note: 'already configured' } : {}),
      });
      continue;
    }
    const config = readJson(client.file);
    const existing = client.kind === 'opencode' ? config?.mcp?.browserzap : config?.mcpServers?.browserzap;
    plans.push({
      ...plan,
      action: !jsonUsable(client.file) ? 'invalid' : existing ? 'skip' : (config ? 'update' : 'create'),
      ...(existing ? { note: 'already configured' } : {}),
    });
  }

  return plans;
}

function applyMcpPlan(plan, { nodePath = process.execPath, serverPath = MCP_ENTRY } = {}) {
  if (plan.action === 'skip') return { changed: false, file: plan.file };
  if (plan.action === 'invalid') return { changed: false, file: plan.file, error: 'not valid JSON; left unchanged' };
  if (plan.kind === 'toml') {
    fs.mkdirSync(path.dirname(plan.file), { recursive: true });
    let content = '';
    try { content = fs.readFileSync(plan.file, 'utf8'); } catch { /* new file */ }
    const spacer = content && !content.endsWith('\n') ? '\n\n' : (content ? '\n' : '');
    writeFileAtomic(plan.file, `${content}${spacer}${codexBlock({ nodePath, serverPath })}`);
    return { changed: true, file: plan.file };
  }
  const config = readJson(plan.file) ?? {};
  const entry = clientEntryShape({ kind: plan.kind, extra: plan.extra }, { nodePath, serverPath });
  if (plan.kind === 'opencode') {
    if (!config.$schema) config.$schema = 'https://opencode.ai/config.json';
    config.mcp = config.mcp && typeof config.mcp === 'object' ? config.mcp : {};
    config.mcp.browserzap = entry;
  } else {
    config.mcpServers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
    config.mcpServers.browserzap = entry;
  }
  writeFileAtomic(plan.file, `${JSON.stringify(config, null, 2)}\n`);
  return { changed: true, file: plan.file };
}

// ─── Commands ────────────────────────────────────────────────────────────────

function write(line = '') {
  process.stdout.write(`${line}\n`);
}

/**
 * A file the extension may be loaded from, for the doctor's id check, or null.
 *
 * An npm install ships no extension at all (D3), so "no manifest" is a normal
 * answer and never a path to a file that is not there (F1).
 */
function extensionManifestPath(root = path.join(__dirname, '..')) {
  const built = path.join(root, 'extension', 'manifest.json');
  if (fs.existsSync(built)) return built;
  const source = path.join(root, 'src', 'manifest.json');
  return fs.existsSync(source) ? source : null;
}

/** The last line of setup and doctor: a client reads its config when its session starts (E3). */
const RESTART_NOTICE = 'Restart your client (or start a new session): a session that started before setup never sees a new server.';
const DOWNLOAD_NOTE = 'Chrome asks where to save each download: a download an agent starts opens a "Save as" dialog it cannot answer.';
const DOWNLOAD_FIX = 'Turn off "Ask where to save each file before downloading" in chrome://settings/downloads';

/** A stable id for a check in `doctor --json` (E4): "Launcher finds Node" → "launcher-finds-node". */
function checkId(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * `browserzap doctor`: every check setup can make, with the next action for a
 * failure. This file writes nothing. The one thing it starts is each MCP
 * client's own server, for the two-second handshake in "MCP clients" (E1), and
 * that server then does what it does on any client start.
 */
async function doctor({
  dir = configDir(),
  platform = process.platform,
  home = os.homedir(),
  run = defaultRegistryRunner,
  register = true,
  port = DEFAULT_PORT,
  extensionManifest = extensionManifestPath(),
  cwd = process.cwd(),
  spawnProcess = spawn,
  json = false,
  out = write,
} = {}) {
  const results = [];
  const record = (name, ok, detail, nextAction, extra = {}) => results.push({ name, ok, detail, nextAction, ...extra });

  // Windows registers a manifest from the config folder; macOS and Linux
  // register the file placed in Chrome's own user-level directory.
  const manifestCandidates = manifestTargets({ platform, dir, home });
  const manifestFile = manifestCandidates.find((file) => fs.existsSync(file)) ?? manifestCandidates[0];
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch { /* missing or unreadable */ }
  record(
    'Native host manifest',
    Boolean(manifest),
    manifest ? manifestFile : `missing: ${manifestFile}`,
    'Run: browserzap setup',
  );

  const allowed = Array.isArray(manifest?.allowed_origins) ? manifest.allowed_origins : [];
  const expectedIds = allowedExtensionIds({ dir });
  const expected = allowedOrigins(expectedIds);
  const mode = expectedIds.length > 1
    ? 'store + developer build (setup --dev)'
    : `store only (${STORE_EXTENSION_ID})`;
  record(
    'Allowed extensions',
    expected.every((origin) => allowed.includes(origin)),
    `${mode}: ${allowed.length ? allowed.join(', ') : 'no allowed_origins'}`,
    'Run: browserzap setup',
  );

  const launcher = manifest?.path;
  const launcherOk = typeof launcher === 'string' && fs.existsSync(launcher);
  record(
    'Host launcher exists',
    launcherOk,
    launcher ?? 'the manifest has no path',
    'Run: browserzap setup',
  );
  if (launcherOk) {
    // The launcher names Node and the host script by full path. A Node version
    // switch (fnm, Volta, nvm) or a reinstall elsewhere leaves it pointing at
    // nothing, and the side panel stays grey.
    let text = '';
    try { text = fs.readFileSync(launcher, 'utf8'); } catch { /* unreadable: reported below */ }
    const targets = launcherTargets(text);
    const missing = [targets.node, targets.script].filter((p) => !p || !fs.existsSync(p));
    record(
      'Launcher finds Node and the helper',
      missing.length === 0,
      missing.length === 0 ? targets.node : `missing: ${missing.map((p) => p ?? '(no path)').join(', ')}`,
      'Node or BrowserZap moved (a Node version switch with fnm, Volta or nvm, or a reinstall). Run: browserzap setup',
    );
  }

  if (platform === 'win32' && register) {
    const policy = blockingPolicy(run);
    record(
      'Not blocked by Chrome policy',
      policy === null,
      policy ?? 'no blocking policy found',
      'This computer is managed. Ask IT to allow the native helper com.browserzap.bridge and the BrowserZap extension.',
    );
    const registered = readRegisteredManifest({ run });
    record(
      'Registered with Chrome (HKCU)',
      registered !== null,
      registered ?? `nothing at ${REGISTRY_KEY}`,
      'Run: browserzap setup',
    );
    const edge = readRegisteredManifest({ run, key: EDGE_REGISTRY_KEY });
    record(
      'Registered with Edge (HKCU)',
      edge !== null,
      edge ?? `nothing at ${EDGE_REGISTRY_KEY}`,
      'Run: browserzap setup (adds Microsoft Edge next to Chrome)',
    );
    if (registered && path.resolve(registered) !== path.resolve(manifestFile)) {
      record(
        'Registry points at this manifest',
        false,
        `registry has ${registered}`,
        'Run: browserzap setup to rewrite the key',
      );
    }
  }

  const extManifestFile = extensionManifest;
  if (!extManifestFile) {
    // An npm install ships no extension: the store build is the one users have,
    // and the host manifest already allows it. Nothing to derive.
    record('Store extension id', true, `${STORE_EXTENSION_ID} (allowed by the native host)`);
  } else {
    let extKey = null;
    try {
      extKey = JSON.parse(fs.readFileSync(extManifestFile, 'utf8')).key ?? null;
    } catch { /* no manifest yet */ }
    const derivedId = extensionIdFromKey(extKey);
    record(
      'Extension id matches its manifest key',
      derivedId === EXTENSION_ID,
      derivedId ? `${derivedId} (${extManifestFile})` : `no key in ${extManifestFile}`,
      'The key in src/manifest.json changed. The native host manifest must be updated and setup re-run.',
    );
  }

  const secret = readSecret();
  const listening = await isListening(port);
  let probe = { ok: false, reason: 'no pairing secret yet' };
  if (listening && secret) {
    probe = await helloProbe({ port, token: secret, session: 'doctor', name: 'doctor', timeoutMs: 3000 });
    if (probe.ok) probe.ws.close();
  }
  // 4003: something on the port speaks our protocol but holds a different
  // secret: a bridge from another install, another BROWSERZAP_HOME, or a
  // leftover test. The extension cannot pair until it is replaced.
  const foreign = listening && !probe.ok && probe.code === 4003;
  record(
    'Bridge reachable',
    listening && probe.ok,
    listening
      ? (probe.ok
        ? `authenticated handshake accepted on 127.0.0.1:${port}`
        : foreign
          ? `a bridge with a different pairing secret holds 127.0.0.1:${port}`
          : `listening, but ${probe.reason ?? 'the handshake failed'}`)
      : `nothing listening on 127.0.0.1:${port} (the native host starts it on demand)`,
    foreign
      ? 'Replace it: browserzap restart-bridge (stops the BrowserZap bridge on that port; the side panel starts the right one).'
      : 'Open the BrowserZap side panel; the background service starts the bridge through the native host.',
  );

  // The version the connected extension reports (F4). Informational: an older
  // store build still works, and Chrome updates it on its own.
  let extensionVersion = 'not available';
  if (probe.ok) {
    try {
      const listed = await require('./probe').listProfiles({
        port,
        token: secret,
        session: 'doctor-profiles',
        name: 'doctor',
        timeoutMs: 2000,
      });
      const profile = listed.ok ? (listed.profiles.find((p) => p.selected) ?? listed.profiles[0]) : null;
      extensionVersion = profile ? (profile.extensionVersion ?? 'not reported (older than 0.7.0)') : 'not available';
    } catch { /* informational only */ }
  }
  record('Extension version', true, extensionVersion);

  // The agent guide is advice, not a requirement: never a FAIL, but a missing or older copy is named, because
  // without it an agent with Playwright installed tends to pick Playwright (agent-guide.js).
  const guide = agentGuideStatus({ home });
  const guideMissing = guide.filter((g) => g.missing || g.outdated).map((g) => `${g.label}${g.outdated ? ' (older copy)' : ''}`);
  record(
    'Agent guide',
    true,
    guide.length === 0
      ? 'no agent with skills or a global rules file detected'
      : guideMissing.length === 0
        ? `installed for ${guide.map((g) => g.label).join(', ')}`
        : `not installed for ${guideMissing.join(', ')} — run \`browserzap setup\` to add it`,
  );

  // Every client setup knows about, read the way that client reads it: the
  // file parses, the entry is there, its command is on this computer, and a
  // two-second `initialize` is answered (E1). A client whose config a session
  // started before setup cannot see is the one that says "MCP is not
  // registered"; this section names it and its file.
  const clientChecks = await checkMcpClients({ home, platform, cwd, spawnProcess });
  const mcpChecks = clientChecks.map((check) => ({
    id: `mcp-client:${check.id}`,
    name: check.label,
    ok: check.pass,
    // A client BrowserZap is simply not configured in is not "PASS": it prints
    // "—" (see `line` below) so the output never claims a registration that is
    // not there. `configured` is what tells the two apart.
    configured: check.configured,
    detail: `${check.file} — ${check.detail}`,
    nextAction: check.nextAction,
    file: check.file,
  }));

  const checks = [...results, ...mcpChecks];
  const failed = checks.filter((check) => !check.ok);
  const asks = require('./downloads').asksWhereToSave({ dataDir: require('./chrome-launcher').userDataDir({ platform, home }) });
  const notes = asks ? [DOWNLOAD_NOTE, DOWNLOAD_FIX] : [];

  if (json) {
    // The same checks as one object, so an agent can report which client lacks
    // the entry instead of describing text (E4).
    out(JSON.stringify({
      ok: failed.length === 0,
      checks: checks.map((check) => ({
        id: check.id ?? checkId(check.name),
        label: check.name,
        pass: check.ok,
        ...(check.configured === undefined ? {} : { configured: check.configured }),
        detail: check.detail,
        ...(check.file ? { file: check.file } : {}),
        ...(check.nextAction ? { nextAction: check.nextAction } : {}),
      })),
      notes,
    }, null, 2));
    return failed.length === 0 ? 0 : 1;
  }

  let width = 0;
  for (const check of checks) width = Math.max(width, check.name.length);
  const line = (check) => {
    // A client that was never configured is neither PASS nor FAIL: it prints
    // "—" so a reader never mistakes "not set up" for "registered and healthy".
    const mark = check.configured === false ? '—   ' : (check.ok ? 'PASS' : 'FAIL');
    out(`  ${mark}  ${check.name.padEnd(width)}  ${check.detail}`);
    if (!check.ok && check.nextAction) out(`        ${' '.repeat(width)}  → ${check.nextAction}`);
  };
  out('BrowserZap doctor');
  for (const check of results) line(check);
  out('');
  out('MCP clients');
  if (mcpChecks.length === 0) {
    out(`  none found (${mcpClientFiles({ home, platform, cwd }).map((client) => client.label).join(', ')})`);
  }
  for (const check of mcpChecks) line(check);
  if (asks) {
    out(`  NOTE  ${DOWNLOAD_NOTE}`);
    out(`        → ${DOWNLOAD_FIX}`);
  }
  out('');
  out(failed.length === 0 ? 'All checks passed.' : `${failed.length} check(s) failed.`);
  out(RESTART_NOTICE);
  return failed.length === 0 ? 0 : 1;
}

/**
 * WSL (ROADMAP 0.5.3, docs/WSL.md): an agent inside WSL starts BrowserZap's
 * Windows MCP server through interop (`cmd.exe /c …`), so the bridge stays on
 * Windows loopback and nothing is exposed to the WSL network. True when this
 * Windows machine has WSL.
 */
function hasWsl({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (platform !== 'win32') return false;
  return exists(path.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'wsl.exe'));
}

/** True inside WSL (a Linux kernel built by Microsoft), where BrowserZap must run on the Windows side. */
function insideWsl({ platform = process.platform, env = process.env, readFile = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (platform !== 'linux') return false;
  if (env.WSL_DISTRO_NAME) return true;
  try {
    // WSL2: "…-microsoft-standard-WSL2"; WSL1: "…-Microsoft". Not an Azure VM's "-azure" kernel.
    return /microsoft-standard|wsl|-microsoft\b/i.test(readFile('/proc/version'));
  } catch {
    return false;
  }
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

/** True when this file runs from npm's npx cache (`…/_npx/<hash>/node_modules/browserzap`). */
function fromNpxCache(dir = __dirname) {
  return dir.split(/[\\/]/).includes('_npx');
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
