'use strict';
/**
 * One-time setup for the native messaging host.
 *
 * `browserzap setup` writes the host manifest and a launcher next to it, then
 * registers that manifest with Chrome under HKCU (no administrator rights).
 * It can also add the MCP server entry to Claude Code, Codex CLI and Cursor,
 * but only after showing the exact change and getting an explicit yes.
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
const { spawnSync } = require('child_process');

const { configDir } = require('./secret');
const { isListening, helloProbe } = require('./probe');
const { DEFAULT_PORT } = require('./server');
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
  const bin = process.env.BROWSERZAP_REG_BIN || 'reg';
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

/**
 * What `setup` would change in each installed MCP client. `before`/`after` are
 * the exact snippets printed for confirmation; `file` is only written when the
 * person says yes.
 */
function planMcpClients({ home = os.homedir(), nodePath = process.execPath, serverPath = MCP_ENTRY } = {}) {
  const server = { command: nodePath, args: [serverPath] };
  const plans = [];

  const claudeFile = path.join(home, '.claude.json');
  if (fs.existsSync(claudeFile) || fs.existsSync(path.join(home, '.claude'))) {
    const config = readJson(claudeFile);
    const existing = config?.mcpServers?.browserzap;
    plans.push({
      id: 'claude-code',
      label: 'Claude Code',
      file: claudeFile,
      kind: 'json',
      action: !jsonUsable(claudeFile) ? 'invalid' : existing ? 'skip' : (config ? 'update' : 'create'),
      snippet: JSON.stringify({ browserzap: server }, null, 2),
      ...(existing ? { note: 'already configured' } : {}),
    });
  }

  const codexFile = path.join(home, '.codex', 'config.toml');
  if (fs.existsSync(codexFile) || fs.existsSync(path.join(home, '.codex'))) {
    let content = '';
    try { content = fs.readFileSync(codexFile, 'utf8'); } catch { /* new file */ }
    const configured = /^\s*\[mcp_servers\.browserzap\]/m.test(content);
    plans.push({
      id: 'codex',
      label: 'Codex CLI',
      file: codexFile,
      kind: 'toml',
      action: configured ? 'skip' : (content ? 'update' : 'create'),
      snippet: codexBlock({ nodePath, serverPath }).trimEnd(),
      ...(configured ? { note: 'already configured' } : {}),
    });
  }

  const cursorFile = path.join(home, '.cursor', 'mcp.json');
  if (fs.existsSync(cursorFile) || fs.existsSync(path.join(home, '.cursor'))) {
    const config = readJson(cursorFile);
    const existing = config?.mcpServers?.browserzap;
    plans.push({
      id: 'cursor',
      label: 'Cursor',
      file: cursorFile,
      kind: 'json',
      action: !jsonUsable(cursorFile) ? 'invalid' : existing ? 'skip' : (config ? 'update' : 'create'),
      snippet: JSON.stringify({ browserzap: server }, null, 2),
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
    fs.writeFileSync(plan.file, `${content}${spacer}${codexBlock({ nodePath, serverPath })}`);
    return { changed: true, file: plan.file };
  }
  const config = readJson(plan.file) ?? {};
  config.mcpServers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
  config.mcpServers.browserzap = { command: nodePath, args: [serverPath] };
  fs.mkdirSync(path.dirname(plan.file), { recursive: true });
  fs.writeFileSync(plan.file, `${JSON.stringify(config, null, 2)}\n`);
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

/**
 * `browserzap doctor`: every check setup can make, with the next action for a
 * failure. Read-only apart from creating no files at all.
 */
async function doctor({
  dir = configDir(),
  platform = process.platform,
  home = os.homedir(),
  run = defaultRegistryRunner,
  register = true,
  port = DEFAULT_PORT,
  extensionManifest = extensionManifestPath(),
  out = write,
} = {}) {
  const results = [];
  const record = (name, ok, detail, nextAction) => results.push({ name, ok, detail, nextAction });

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

  let width = 0;
  for (const r of results) width = Math.max(width, r.name.length);
  out('BrowserZap doctor');
  for (const r of results) {
    out(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}  ${r.detail}`);
    if (!r.ok && r.nextAction) out(`        ${' '.repeat(width)}  → ${r.nextAction}`);
  }
  const asks = require('./downloads').asksWhereToSave({ dataDir: require('./chrome-launcher').userDataDir({ platform, home }) });
  if (asks) {
    out('  NOTE  Chrome asks where to save each download: a download an agent starts opens a "Save as" dialog it cannot answer.');
    out('        → Turn off "Ask where to save each file before downloading" in chrome://settings/downloads');
  }
  const failed = results.filter((r) => !r.ok);
  out('');
  out(failed.length === 0 ? 'All checks passed.' : `${failed.length} check(s) failed.`);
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
      write('MCP clients: none detected (Claude Code, Codex CLI or Cursor).');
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
        let approved = yes;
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
    write('');
  }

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
  return result.ok || !result.registryKey ? 0 : 1;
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
  planMcpClients,
  applyMcpPlan,
  extensionManifestPath,
  doctor,
  setupCommand,
};
