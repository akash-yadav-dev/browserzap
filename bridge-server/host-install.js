'use strict';
/**
 * The native messaging host (ADR-010): the launcher and host manifest setup
 * writes, their locations per platform, the HKCU registry keys Chrome and Edge
 * read on Windows, and the Chrome policy checks that explain why a registered
 * host still does not start.
 *
 * Every function takes its folder, platform, home and registry runner as options,
 * so tests write to a sandbox and never touch the real HKCU. Registers nothing
 * when the registry runner is not asked to (`register: false`, `--no-registry`).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { regExecutable } = require('./system-bin');

const { configDir } = require('./secret');
const { writeFileAtomic } = require('./setup-write');
const {
  EXTENSION_ID,
  HOST_NAME,
  allowedOrigins,
  allowedExtensionIds,
} = require('./extension-id');

const HOST_DIR_NAME = 'native-host';
const NATIVE_HOST_SCRIPT = path.join(__dirname, 'native-host.js');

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

function posixQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function launcherContents({ platform = process.platform, nodePath = process.execPath, hostScript = NATIVE_HOST_SCRIPT } = {}) {
  if (platform === 'win32') {
    for (const p of [nodePath, hostScript]) {
      if (/["%\r\n\0]/.test(String(p))) {
        throw new Error(`Refusing to write native-host launcher with unsafe path characters: ${String(p)}`);
      }
    }
    // %* forwards Chrome's arguments: the caller origin (argv[2]) and
    // --parent-window. Quotes matter: Node may live under "Program Files".
    return `@echo off\r\n"${nodePath}" "${hostScript}" %*\r\n`;
  }
  return `#!/bin/sh\nexec ${posixQuote(nodePath)} ${posixQuote(hostScript)} "$@"\n`;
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
 * in it (`"node" "native-host.js" %*` on Windows, `exec 'node' '…' "$@"` or
 * legacy `exec "node" "…" "$@"` elsewhere).
 */
function launcherTargets(text) {
  const quoted = [];
  const re = /"([^"]+)"|((?:'[^']*'(?:\\')*)+)/g;
  for (const match of String(text).matchAll(re)) {
    if (match[1] !== undefined) {
      if (match[1] !== '$@') quoted.push(match[1]);
    } else if (match[2] !== undefined) {
      const value = match[2].slice(1, -1).replace(/'\\''/g, "'");
      if (value !== '$@') quoted.push(value);
    }
  }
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

/** True when this file runs from npm's npx cache (`…/_npx/<hash>/node_modules/browserzap`). */
function fromNpxCache(dir = __dirname) {
  return dir.split(/[\\/]/).includes('_npx');
}

module.exports = {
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
};
