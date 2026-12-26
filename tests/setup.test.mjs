/**
 * One-time setup: host manifest, launcher, registry registration, doctor and
 * the opt-in MCP client configuration.
 *
 * Every path is a sandbox and every registry command is a recorded stub, so
 * these tests never touch the real HKCU or the real Claude Code / Codex /
 * Cursor configuration. The CLI tests do the same through --no-registry and a
 * sandbox USERPROFILE.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, '..');
const {
  REGISTRY_KEY,
  EDGE_REGISTRY_KEY,
  hostManifestPath,
  launcherPath,
  hostManifest,
  manifestTargets,
  writeNativeHost,
  registerNativeHost,
  unregisterNativeHost,
  readRegisteredManifest,
  planMcpClients,
  applyMcpPlan,
  doctor,
  fromNpxCache,
  launcherTargets,
  blockingPolicy,
} = require('../bridge-server/setup.js');
const {
  EXTENSION_ID,
  STORE_EXTENSION_ID,
  DEV_FLAG_FILENAME,
  allowedOrigins,
  allowedExtensionIds,
  devExtensionAllowed,
  setDevExtensionAllowed,
} = require('../bridge-server/extension-id.js');
const { createBridgeServer } = require('../bridge-server/server.js');

const CLI = path.join(repo, 'bridge-server', 'index.js');
// The doctor's id check reads the built extension when one exists; a stale
// local build must not decide whether these tests pass.
const SOURCE_MANIFEST = path.join(repo, 'src', 'manifest.json');

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-setup-'));
  const home = path.join(root, 'profile');
  const local = path.join(root, 'local');
  const config = path.join(local, 'BrowserZap');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  return { root, home, local, config };
}

function sandboxEnv(box, extra = {}) {
  return {
    ...process.env,
    BROWSERZAP_REG_BIN: process.execPath, // Never touch HKCU, even if a CLI flag regresses.
    HOME: box.home,
    USERPROFILE: box.home,
    LOCALAPPDATA: box.local,
    XDG_CONFIG_HOME: box.local,
    BROWSERZAP_HOME: '',
    ...extra,
  };
}

function runCli(box, argv, extra = {}) {
  return spawnSync(process.execPath, [CLI, ...argv], {
    env: sandboxEnv(box, extra),
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function recorder(status = 0, stdout = '') {
  const calls = [];
  const run = (argv) => {
    calls.push(argv);
    return { status, stdout, stderr: '' };
  };
  run.calls = calls;
  return run;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

// ─── Host manifest and launcher ─────────────────────────────────────────────

test('the host manifest names the launcher, allows only the store build by default, and uses stdio', () => {
  const box = makeSandbox();
  try {
    const written = writeNativeHost({ dir: box.config, platform: 'win32', nodePath: 'C:\\Program Files\\nodejs\\node.exe' });
    const manifest = JSON.parse(fs.readFileSync(written.manifestPaths[0], 'utf8'));
    assert.equal(manifest.name, 'com.browserzap.bridge');
    assert.equal(manifest.type, 'stdio');
    assert.equal(manifest.path, launcherPath(box.config, 'win32'));
    // D4: in production the helper accepts the Chrome Web Store build, and
    // nothing else. The unpacked id needs `setup --dev` (the next test).
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${STORE_EXTENSION_ID}/`]);
    assert.equal(
      manifest.allowed_origins.includes(`chrome-extension://${EXTENSION_ID}/`),
      false,
      'the unpacked build is not allowed until the developer asks for it',
    );
    assert.equal(fs.existsSync(manifest.path), true, 'the launcher the manifest names exists');

    const launcher = fs.readFileSync(manifest.path, 'utf8');
    assert.match(launcher, /^@echo off/);
    assert.match(launcher, /"C:\\Program Files\\nodejs\\node.exe"/, 'the node path is quoted');
    assert.match(launcher, /bridge-server[\\/]native-host\.js/);
    assert.match(launcher, /%\*/, "Chrome's origin and --parent-window arguments are forwarded");
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('the saved --dev flag is the only thing that lets the unpacked build in, and it fails closed', () => {
  const box = makeSandbox();
  try {
    assert.equal(DEV_FLAG_FILENAME, 'allow-dev-extension');
    assert.equal(devExtensionAllowed(box.config), false, 'no flag file means store only');
    assert.deepEqual(allowedExtensionIds({ dir: box.config }), [STORE_EXTENSION_ID]);

    // A flag file that cannot be read as a decision is the same as no flag.
    writeFile(path.join(box.config, DEV_FLAG_FILENAME), 'not a decision');
    assert.equal(devExtensionAllowed(box.config), false, 'an unreadable flag fails closed');
    assert.deepEqual(allowedExtensionIds({ dir: box.config }), [STORE_EXTENSION_ID]);

    setDevExtensionAllowed(box.config, true);
    assert.equal(devExtensionAllowed(box.config), true, 'the choice is saved, not taken from the environment');
    assert.deepEqual(
      [...allowedExtensionIds({ dir: box.config })].sort(),
      [EXTENSION_ID, STORE_EXTENSION_ID].sort(),
      'both builds are allowed in developer mode',
    );

    const written = writeNativeHost({ dir: box.config, platform: 'win32', nodePath: 'C:\\Program Files\\nodejs\\node.exe' });
    const manifest = JSON.parse(fs.readFileSync(written.manifestPaths[0], 'utf8'));
    assert.deepEqual([...manifest.allowed_origins].sort(), allowedOrigins([EXTENSION_ID, STORE_EXTENSION_ID]).sort());

    setDevExtensionAllowed(box.config, false);
    assert.equal(devExtensionAllowed(box.config), false, 'a plain setup switches a developer back to store only');
    assert.deepEqual(allowedExtensionIds({ dir: box.config }), [STORE_EXTENSION_ID]);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('macOS and Linux manifest locations are written as files in Chrome\'s directory', () => {
  const box = makeSandbox();
  try {
    const macTargets = manifestTargets({ platform: 'darwin', home: box.home, dir: box.config });
    assert.equal(macTargets[0], path.join(box.home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', 'com.browserzap.bridge.json'));
    const linuxTargets = manifestTargets({ platform: 'linux', home: box.home, dir: box.config });
    assert.equal(linuxTargets[0], path.join(box.home, '.config', 'google-chrome', 'NativeMessagingHosts', 'com.browserzap.bridge.json'));

    const written = writeNativeHost({ dir: box.config, platform: 'linux', nodePath: '/usr/bin/node', home: box.home });
    // Chrome and Microsoft Edge each read their own directory.
    assert.equal(written.manifestPaths.length, 2);
    assert.equal(written.manifestPaths[1], path.join(box.home, '.config', 'microsoft-edge', 'NativeMessagingHosts', 'com.browserzap.bridge.json'));
    assert.equal(macTargets[1], path.join(box.home, 'Library', 'Application Support', 'Microsoft Edge', 'NativeMessagingHosts', 'com.browserzap.bridge.json'));
    assert.equal(written.manifestPaths[0], linuxTargets[0], 'the manifest goes into the sandbox home, never the real one');
    assert.ok(written.manifestPaths[0].startsWith(box.home));
    assert.equal(fs.existsSync(written.manifestPaths[0]), true);
    assert.match(fs.readFileSync(written.launcher, 'utf8'), /^#!\/bin\/sh/);

    const removed = unregisterNativeHost({ dir: box.config, platform: 'linux', home: box.home, run: () => ({ status: 0, stdout: '', stderr: '' }) });
    assert.equal(removed.removed, true);
    assert.equal(fs.existsSync(written.manifestPaths[0]), false);
    assert.equal(fs.existsSync(written.manifestPaths[1]), false);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

// ─── Registry ───────────────────────────────────────────────────────────────

test('registerNativeHost writes the manifest and the HKCU value, idempotently', () => {
  const box = makeSandbox();
  const run = recorder();
  try {
    const first = registerNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(first.ok, true);
    assert.equal(run.calls.length, 2, 'Chrome and Microsoft Edge');
    assert.deepEqual(run.calls[0].slice(0, 2), ['add', REGISTRY_KEY]);
    assert.deepEqual(run.calls[1].slice(0, 2), ['add', EDGE_REGISTRY_KEY]);
    assert.ok(run.calls[1].includes(hostManifestPath(box.config)), 'one manifest for both browsers');
    assert.ok(run.calls[0].includes('/ve'), 'the default value is written');
    assert.ok(run.calls[0].includes(hostManifestPath(box.config)));
    assert.ok(run.calls[0].includes('/f'), 'a re-run overwrites instead of failing');
    assert.ok(!run.calls[0].includes('HKLM'), 'no machine-wide key and no administrator rights');

    const second = registerNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(second.ok, true);
    assert.equal(run.calls.length, 4);
    assert.deepEqual(run.calls.slice(2), run.calls.slice(0, 2));
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('a failed registry command is reported, not hidden', () => {
  const box = makeSandbox();
  const run = recorder(1, '');
  const result = registerNativeHost({ dir: box.config, platform: 'win32', run });
  try {
    assert.equal(result.ok, false);
    assert.equal(result.registry.length, 2);
    assert.equal(result.registry[0].result.status, 1);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('readRegisteredManifest parses the default value and ignores a missing key', () => {
  const manifest = 'C:\\Users\\me\\AppData\\Local\\BrowserZap\\native-host\\com.browserzap.bridge.json';
  const found = readRegisteredManifest({
    run: () => ({ status: 0, stdout: `\r\nHKEY_CURRENT_USER\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.browserzap.bridge\r\n    (Default)    REG_SZ    ${manifest}\r\n\r\n`, stderr: '' }),
  });
  assert.equal(found, manifest);
  assert.equal(readRegisteredManifest({ run: () => ({ status: 1, stdout: '', stderr: 'not found' }) }), null);
});

test('unregisterNativeHost removes the files and the key, and never touches a machine that never ran setup', () => {
  const box = makeSandbox();
  const run = recorder();
  try {
    // Never set up: no registry call at all.
    const untouched = unregisterNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(untouched.removed, false);
    assert.equal(run.calls.length, 0);

    registerNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(fs.existsSync(hostManifestPath(box.config)), true);
    const removed = unregisterNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(removed.removed, true);
    assert.deepEqual(run.calls.slice(-2), [['delete', REGISTRY_KEY, '/f'], ['delete', EDGE_REGISTRY_KEY, '/f']]);
    assert.equal(fs.existsSync(hostManifestPath(box.config)), false);
    assert.equal(fs.existsSync(launcherPath(box.config)), false);
    assert.equal(fs.existsSync(path.dirname(hostManifestPath(box.config))), false, 'the empty host folder is removed');

    const again = unregisterNativeHost({ dir: box.config, platform: 'win32', run });
    assert.equal(again.removed, false, 'safe to repeat');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

// ─── MCP clients: detected, shown, only changed after a yes ─────────────────

test('no detected client means no proposed change', () => {
  const box = makeSandbox();
  try {
    assert.deepEqual(planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI }), []);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('Claude Code and Cursor plans add only browserzap and keep existing configuration', () => {
  const box = makeSandbox();
  try {
    writeFile(path.join(box.home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'other' } } }));
    writeFile(path.join(box.home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {} }));
    const plans = planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI });
    assert.deepEqual(plans.map((p) => p.id), ['claude-code', 'cursor']);
    assert.ok(plans.every((p) => p.action === 'update'));
    assert.equal(plans[0].snippet.includes('browserzap'), true);

    for (const plan of plans) applyMcpPlan(plan);

    const claude = JSON.parse(fs.readFileSync(path.join(box.home, '.claude.json'), 'utf8'));
    assert.equal(claude.theme, 'dark', 'unrelated settings survive');
    assert.equal(claude.mcpServers.other.command, 'other', 'other MCP servers survive');
    assert.deepEqual(claude.mcpServers.browserzap, { command: process.execPath, args: [CLI] });

    const cursor = JSON.parse(fs.readFileSync(path.join(box.home, '.cursor', 'mcp.json'), 'utf8'));
    assert.deepEqual(cursor.mcpServers.browserzap, { command: process.execPath, args: [CLI] });
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('an already-configured client is skipped verbatim', () => {
  const box = makeSandbox();
  try {
    const before = JSON.stringify({ mcpServers: { browserzap: { command: 'custom', args: ['x'] } } }, null, 2);
    writeFile(path.join(box.home, '.claude.json'), before);
    const [plan] = planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plan.action, 'skip');
    applyMcpPlan(plan);
    assert.equal(fs.readFileSync(path.join(box.home, '.claude.json'), 'utf8'), before, 'nothing was rewritten');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('a client file that is not valid JSON is never overwritten', () => {
  const box = makeSandbox();
  try {
    const file = path.join(box.home, '.claude.json');
    writeFile(file, '{ this is not json');
    const [plan] = planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plan.action, 'invalid');
    const result = applyMcpPlan(plan);
    assert.equal(result.changed, false);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json', 'the person\'s file is untouched');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('Codex CLI gets a TOML block once, with forward-slash paths', () => {
  const box = makeSandbox();
  try {
    const file = path.join(box.home, '.codex', 'config.toml');
    writeFile(file, 'model = "gpt-5"\n');
    let [plan] = planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plan.id, 'codex');
    assert.equal(plan.action, 'update');
    applyMcpPlan(plan);

    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /model = "gpt-5"/);
    assert.match(content, /\[mcp_servers\.browserzap\]\ncommand = "/);
    assert.equal(content.includes('\\'), false, 'paths use forward slashes so TOML needs no escaping');
    assert.equal(content.match(/\[mcp_servers\.browserzap\]/g).length, 1);

    [plan] = planMcpClients({ home: box.home, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plan.action, 'skip');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

// ─── CLI ────────────────────────────────────────────────────────────────────

test('setup writes the host into the sandbox, and uninstall removes it again', () => {
  const box = makeSandbox();
  try {
    const setup = runCli(box, ['setup', '--no-registry', '--no-clients']);
    assert.equal(setup.status, 0, setup.stderr);
    assert.match(setup.stdout, /Extension mode: store only/, 'the default is the store build only (D4)');
    assert.match(setup.stdout, new RegExp(`Install the extension: https://chromewebstore\\.google\\.com/detail/${STORE_EXTENSION_ID}`));
    assert.match(setup.stdout, /browserzap doctor/);
    if (process.platform === 'win32') assert.match(setup.stdout, /skipped \(--no-registry\)/);
    const hostFile = manifestTargets({ dir: box.config, home: box.home })[0];
    assert.equal(fs.existsSync(hostFile), true);
    assert.equal(fs.existsSync(launcherPath(box.config)), true);
    assert.equal(fs.existsSync(path.join(box.home, '.claude.json')), false, 'no client file was created');

    const uninstall = runCli(box, ['uninstall', '--no-registry']);
    assert.equal(uninstall.status, 0, uninstall.stderr);
    assert.match(uninstall.stdout, /native messaging host/);
    assert.equal(fs.existsSync(hostFile), false);
    assert.equal(fs.existsSync(launcherPath(box.config)), false);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('setup --dev saves the developer mode, and a plain setup switches it back', () => {
  const box = makeSandbox();
  try {
    const dev = runCli(box, ['setup', '--dev', '--no-registry', '--no-clients']);
    assert.equal(dev.status, 0, dev.stderr);
    assert.match(dev.stdout, /Extension mode: store \+ developer build \(setup --dev\)/);
    assert.equal(devExtensionAllowed(box.config), true, 'the choice is saved for the native host and for doctor');

    const hostFile = manifestTargets({ dir: box.config, home: box.home })[0];
    const manifest = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
    assert.deepEqual(
      [...manifest.allowed_origins].sort(),
      [`chrome-extension://${EXTENSION_ID}/`, `chrome-extension://${STORE_EXTENSION_ID}/`].sort(),
      'the host Chrome reads allows both builds after --dev',
    );

    const plain = runCli(box, ['setup', '--no-registry', '--no-clients']);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /Extension mode: store only/, 'a plain setup says what it did');
    assert.equal(devExtensionAllowed(box.config), false);
    const after = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
    assert.deepEqual(after.allowed_origins, [`chrome-extension://${STORE_EXTENSION_ID}/`], 'and the unpacked id is gone again');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('setup --yes adds the entry to a detected client, and only then', () => {
  const box = makeSandbox();
  try {
    const claude = path.join(box.home, '.claude.json');
    writeFile(claude, JSON.stringify({ numStartups: 3 }));
    const result = runCli(box, ['setup', '--no-registry', '--yes']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Claude Code/);
    assert.match(result.stdout, /added:/);
    const config = JSON.parse(fs.readFileSync(claude, 'utf8'));
    assert.equal(config.numStartups, 3);
    assert.equal(config.mcpServers.browserzap.command, process.execPath);
    assert.deepEqual(config.mcpServers.browserzap.args, [CLI]);

    // A second run sees the entry and leaves the file alone.
    const before = fs.readFileSync(claude, 'utf8');
    const again = runCli(box, ['setup', '--no-registry', '--yes']);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already configured/);
    assert.equal(fs.readFileSync(claude, 'utf8'), before);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('setup without --yes and without a terminal changes no client file', () => {
  const box = makeSandbox();
  try {
    const claude = path.join(box.home, '.claude.json');
    writeFile(claude, JSON.stringify({ numStartups: 7 }));
    const before = fs.readFileSync(claude, 'utf8');
    const result = runCli(box, ['setup', '--no-registry']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /run again with --yes/);
    assert.equal(fs.readFileSync(claude, 'utf8'), before);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

// ─── Doctor ─────────────────────────────────────────────────────────────────

test('a client BrowserZap was never configured in is reported, not counted as a failure (E1)', async () => {
  const box = makeSandbox();
  // Windsurf's folder exists as soon as the app has run, before it has a config
  // file; the same is true of a project folder with no `.mcp.json`. Neither is
  // a broken BrowserZap setup, so `doctor` must still pass (it failed before).
  writeFile(path.join(box.home, '.codeium', 'windsurf', 'memories', 'keep.txt'), '');
  try {
    const { checkMcpClient } = require('../bridge-server/setup.js');
    const noFile = await checkMcpClient({
      id: 'windsurf', label: 'Windsurf', file: path.join(box.home, '.codeium', 'windsurf', 'mcp_config.json'), kind: 'json',
    });
    assert.equal(noFile.pass, true, 'a client with no config file yet is not a failure');
    assert.equal(noFile.configured, false);
    assert.match(noFile.detail, /not configured/);

    const noEntry = await checkMcpClient({ id: 'cursor', label: 'Cursor', file: path.join(box.home, 'no-entry.json'), kind: 'json' });
    assert.equal(noEntry.pass, true);

    // An entry that is present but unusable is still a failure.
    const broken = path.join(box.home, 'broken.json');
    writeFile(broken, JSON.stringify({ mcpServers: { browserzap: { args: [] } } }));
    const unusable = await checkMcpClient({ id: 'cursor', label: 'Cursor', file: broken, kind: 'json' });
    assert.equal(unusable.pass, false, 'an entry with no command is a real failure');
    assert.equal(unusable.configured, false);

    // A file that does not parse is never silently passed either.
    const bad = path.join(box.home, 'bad.json');
    writeFile(bad, '{ not json');
    const unparsable = await checkMcpClient({ id: 'cursor', label: 'Cursor', file: bad, kind: 'json' });
    assert.equal(unparsable.pass, false, 'an unparsable config is reported, never passed');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor passes every setup check against a sandbox manifest and a live bridge', async () => {
  const box = makeSandbox();
  const secret = 'e'.repeat(64);
  writeFile(path.join(box.config, 'bridge-secret'), `${secret}\n`);
  registerNativeHost({ dir: box.config, platform: 'win32', run: () => ({ status: 0, stdout: '', stderr: '' }) });

  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    const { code, text } = await doctorOutput({ extensionManifest: SOURCE_MANIFEST,
      home: box.home, // a sandbox home: never the real agent configs (and never a real MCP server to spawn)
      dir: box.config,
      platform: 'win32',
      port,
      run: () => ({ status: 0, stdout: `REG_SZ    ${hostManifestPath(box.config)}`, stderr: '' }),
    });
    assert.equal(code, 0, text);
    // A checkout has a manifest key to compare; the mode is still named.
    assert.match(text, /PASS\s+Extension id matches its manifest key/);
    assert.match(text, /PASS\s+Allowed extensions\s+store only/, 'the default mode is store only (D4)');
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor passes on an npm install, naming the store id instead of a manifest key (F1)', async () => {
  const box = makeSandbox();
  const secret = 'a'.repeat(64);
  writeFile(path.join(box.config, 'bridge-secret'), `${secret}\n`);
  registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, register: false });

  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    // `null` is what extensionManifestPath() returns when the package has
    // neither extension/manifest.json nor src/manifest.json — an npm install.
    const { code, text } = await doctorOutput({
      extensionManifest: null, dir: box.config, platform: 'linux', home: box.home, port, register: false,
    });
    assert.equal(code, 0, text);
    assert.match(text, /PASS\s+Store extension id/, 'the store build is the id that matters now');
    assert.match(text, new RegExp(`PASS\\s+Allowed extensions\\s+store only \\(${STORE_EXTENSION_ID}\\)`));
    assert.match(text, /All checks passed/, 'no check fails just because nothing is bundled (F1)');
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor names the extension mode, and the saved --dev flag changes it', async () => {
  const box = makeSandbox();
  const secret = 'b'.repeat(64);
  writeFile(path.join(box.config, 'bridge-secret'), `${secret}\n`);
  registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, register: false });

  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  const options = { extensionManifest: null, dir: box.config, platform: 'linux', home: box.home, port, register: false };
  try {
    const storeOnly = await doctorOutput(options);
    assert.equal(storeOnly.code, 0, storeOnly.text);
    assert.match(storeOnly.text, new RegExp(`PASS\\s+Allowed extensions\\s+store only \\(${STORE_EXTENSION_ID}\\)`));

    setDevExtensionAllowed(box.config, true);
    // The host manifest has to be rewritten, or the check finds the store-only list.
    registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, register: false });
    const dev = await doctorOutput(options);
    assert.equal(dev.code, 0, dev.text);
    assert.match(dev.text, /PASS\s+Allowed extensions\s+store \+ developer build \(setup --dev\)/);
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor finds a macOS/Linux manifest in Chrome\'s directory, not the config folder', async () => {
  const box = makeSandbox();
  const secret = 'f'.repeat(64);
  writeFile(path.join(box.config, 'bridge-secret'), `${secret}\n`);
  registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, register: false });

  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    const code = await doctor({ extensionManifest: SOURCE_MANIFEST, dir: box.config, platform: 'linux', home: box.home, port, register: false });
    assert.equal(code, 0);
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor fails clearly when the host was never set up', async () => {
  const box = makeSandbox();
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    const port = await freePort();
    const code = await doctor({ extensionManifest: SOURCE_MANIFEST, dir: box.config, platform: 'linux', home: box.home, port });
    assert.equal(code, 1);
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('setup warns when it runs from the npx cache, whose paths npm may clear', () => {
  assert.equal(fromNpxCache('C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\1a2b\\node_modules\\browserzap\\bridge-server'), true);
  assert.equal(fromNpxCache('/home/u/.npm/_npx/1a2b/node_modules/browserzap/bridge-server'), true);
  assert.equal(fromNpxCache('C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\browserzap\\bridge-server'), false);
  assert.equal(fromNpxCache(path.join(repo, 'bridge-server')), false);
});

// ─── Doctor: the "why is the side panel grey?" checks (0.5.1) ───────────────

/** Run doctor and capture what it prints. */
async function doctorOutput(options) {
  const lines = [];
  const code = await doctor({ ...options, out: (line = '') => lines.push(line) });
  return { code, text: lines.join('\n') };
}

test('launcherTargets reads Node and the host script from either launcher', () => {
  assert.deepEqual(
    launcherTargets('@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\bz\\native-host.js" %*\r\n'),
    { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\bz\\native-host.js' },
  );
  assert.deepEqual(
    launcherTargets('#!/bin/sh\nexec "/opt/node/bin/node" "/usr/lib/bz/native-host.js" "$@"\n'),
    { node: '/opt/node/bin/node', script: '/usr/lib/bz/native-host.js' },
  );
  assert.deepEqual(launcherTargets(''), { node: null, script: null });
});

test('blockingPolicy names the Chrome policy that blocks the helper or the extension', () => {
  const reg = (values) => (args) => {
    const key = args[1];
    const hit = Object.entries(values).find(([name]) => key.endsWith(`\\${name}`) && key.startsWith('HKLM'));
    return hit
      ? { status: 0, stdout: `\r\n${key}\r\n${hit[1].map((v, i) => `    ${i + 1}    REG_SZ    ${v}`).join('\r\n')}\r\n`, stderr: '' }
      : { status: 1, stdout: '', stderr: 'not found' };
  };
  assert.equal(blockingPolicy(reg({})), null);
  assert.match(blockingPolicy(reg({ NativeMessagingBlocklist: ['*'] })), /NativeMessagingBlocklist blocks all native helpers/);
  assert.equal(blockingPolicy(reg({ NativeMessagingBlocklist: ['*'], NativeMessagingAllowlist: ['com.browserzap.bridge'] })), null);
  assert.match(blockingPolicy(reg({ NativeMessagingBlocklist: ['com.browserzap.bridge'] })), /blocks com\.browserzap\.bridge/);
  assert.match(blockingPolicy(reg({ ExtensionInstallBlocklist: ['*'] })), /ExtensionInstallBlocklist blocks extensions that are not allow-listed/);
  assert.equal(blockingPolicy(reg({ ExtensionInstallBlocklist: ['*'], ExtensionInstallAllowlist: [EXTENSION_ID] })), null);
});

test('doctor says when the launcher points at a Node that is gone (a Node version switch)', async () => {
  const box = makeSandbox();
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, nodePath: path.join(box.root, 'old-node', 'node'), register: false });
    const port = await freePort();
    const { code, text } = await doctorOutput({ extensionManifest: SOURCE_MANIFEST, dir: box.config, platform: 'linux', home: box.home, port, register: false });
    assert.equal(code, 1);
    assert.match(text, /FAIL\s+Launcher finds Node and the helper\s+missing: .*old-node/);
    assert.match(text, /Run: browserzap setup/);
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor says when a bridge with another pairing secret holds the port, and how to replace it', async () => {
  const box = makeSandbox();
  writeFile(path.join(box.config, 'bridge-secret'), `${'a'.repeat(64)}\n`);
  const stray = createBridgeServer({ port: 0, secret: 'b'.repeat(64), log: () => {} });
  await stray.ready;
  const port = stray.wss.address().port;
  const beforeHome = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = box.config;
  try {
    registerNativeHost({ dir: box.config, platform: 'linux', home: box.home, register: false });
    const { code, text } = await doctorOutput({ extensionManifest: SOURCE_MANIFEST, dir: box.config, platform: 'linux', home: box.home, port, register: false });
    assert.equal(code, 1);
    assert.match(text, /a bridge with a different pairing secret holds 127\.0\.0\.1:\d+/);
    assert.match(text, /browserzap restart-bridge/);
  } finally {
    if (beforeHome === undefined) delete process.env.BROWSERZAP_HOME;
    else process.env.BROWSERZAP_HOME = beforeHome;
    await stray.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

// ─── WSL (docs/WSL.md) ───────────────────────────────────────────────────────

test('WSL: detected on Windows by wsl.exe, and inside WSL by the kernel name', () => {
  const { hasWsl, insideWsl } = require('../bridge-server/setup.js');
  assert.equal(hasWsl({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: (p) => p === path.join('C:\\Windows', 'System32', 'wsl.exe') }), true);
  assert.equal(hasWsl({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: () => false }), false);
  assert.equal(hasWsl({ platform: 'linux', exists: () => true }), false);
  assert.equal(insideWsl({ platform: 'linux', readFile: () => 'Linux version 5.15.153.1-microsoft-standard-WSL2' }), true);
  assert.equal(insideWsl({ platform: 'linux', readFile: () => 'Linux version 6.8.0-45-generic (buildd@lcy02)' }), false);
  assert.equal(insideWsl({ platform: 'win32', readFile: () => 'microsoft' }), false);
  assert.equal(insideWsl({ platform: 'linux', readFile: () => { throw new Error('no /proc'); } }), false);
});

test('WSL: the agent starts the Windows MCP server through interop, quoted for bash', () => {
  const { wslCommand, wslPath } = require('../bridge-server/setup.js');
  assert.equal(wslPath('C:\\Program Files\\nodejs\\node.exe'), '/mnt/c/Program Files/nodejs/node.exe');
  assert.equal(wslPath('D:\\tools\\node.exe'), '/mnt/d/tools/node.exe');
  assert.equal(wslPath('/usr/bin/node'), '/usr/bin/node');
  assert.equal(wslCommand({ globalInstall: true }), 'claude mcp add browserzap -- cmd.exe /c browserzap');
  assert.equal(
    wslCommand({ globalInstall: false, nodePath: 'C:\\Program Files\\nodejs\\node.exe', serverPath: 'C:\\Users\\Pat Doe\\bz\\bridge-server\\index.js' }),
    "claude mcp add browserzap -- '/mnt/c/Program Files/nodejs/node.exe' 'C:\\Users\\Pat Doe\\bz\\bridge-server\\index.js'",
  );
});

test('WSL: an Azure VM kernel is not WSL, the distro variable is', () => {
  const { insideWsl } = require('../bridge-server/setup.js');
  assert.equal(insideWsl({ platform: 'linux', env: {}, readFile: () => 'Linux version 6.8.0-1017-azure (buildd@lcy02-amd64-033) (x86_64-linux-gnu-gcc-13)' }), false);
  assert.equal(insideWsl({ platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' }, readFile: () => '' }), true);
  assert.equal(insideWsl({ platform: 'linux', env: {}, readFile: () => 'Linux version 4.4.0-19041-Microsoft (Microsoft@Microsoft.com)' }), true);
});

test('Command Code and OpenCode get browserzap in their own shapes; other entries survive (0.9.1)', () => {
  const box = makeSandbox();
  try {
    writeFile(path.join(box.home, '.commandcode', 'mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp'] } } }));
    writeFile(path.join(box.home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ theme: 'opencode', mcp: { other: { type: 'local', command: ['other'] } } }));
    const plans = planMcpClients({ home: box.home, cwd: box.root, nodePath: process.execPath, serverPath: CLI });
    assert.deepEqual(plans.map((p) => p.id), ['command-code', 'opencode']);
    assert.ok(plans.every((p) => p.action === 'update'));
    for (const plan of plans) applyMcpPlan(plan);

    const cc = JSON.parse(fs.readFileSync(path.join(box.home, '.commandcode', 'mcp.json'), 'utf8'));
    assert.deepEqual(cc.mcpServers.browserzap, { transport: 'stdio', enabled: true, command: process.execPath, args: [CLI] });
    assert.deepEqual(cc.mcpServers.playwright, { command: 'npx', args: ['@playwright/mcp'] }, 'another server is never changed');

    const oc = JSON.parse(fs.readFileSync(path.join(box.home, '.config', 'opencode', 'opencode.json'), 'utf8'));
    assert.deepEqual(oc.mcp.browserzap, { type: 'local', command: [process.execPath, CLI], enabled: true });
    assert.equal(oc.theme, 'opencode');
    assert.deepEqual(oc.mcp.other, { type: 'local', command: ['other'] });

    const again = planMcpClients({ home: box.home, cwd: box.root, nodePath: process.execPath, serverPath: CLI });
    assert.ok(again.every((p) => p.action === 'skip'), 'a second run changes nothing');
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('OpenCode: an opencode.jsonc in use is the file edited, and one with comments is left unchanged', () => {
  const box = makeSandbox();
  try {
    const jsonc = path.join(box.home, '.config', 'opencode', 'opencode.jsonc');
    writeFile(jsonc, '{\n  // my settings\n  "theme": "x"\n}\n');
    const [plan] = planMcpClients({ home: box.home, cwd: box.root, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plan.file, jsonc, 'no second opencode.json next to it');
    assert.equal(plan.action, 'invalid', 'comments do not parse, so it is reported, not rewritten');
    assert.equal(fs.existsSync(path.join(box.home, '.config', 'opencode', 'opencode.json')), false);

    writeFile(jsonc, '{ "theme": "x" }');
    const [plain] = planMcpClients({ home: box.home, cwd: box.root, nodePath: process.execPath, serverPath: CLI });
    assert.equal(plain.action, 'update');
    applyMcpPlan(plain);
    assert.deepEqual(JSON.parse(fs.readFileSync(jsonc, 'utf8')).mcp.browserzap.command, [process.execPath, CLI]);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('doctor: an npx entry on Windows is a batch shim and is started through cmd.exe (not reported broken)', async () => {
  const { windowsBatch, mcpHandshake } = require('../bridge-server/setup.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-batch-'));
  fs.writeFileSync(path.join(dir, 'npx.cmd'), '@echo off');
  fs.writeFileSync(path.join(dir, 'node.exe'), '');
  const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(windowsBatch('npx', { env, platform: 'win32' }), true);
  assert.equal(windowsBatch('node', { env, platform: 'win32' }), false);
  assert.equal(windowsBatch('C:/tools/run.cmd', { env, platform: 'win32' }), true);
  assert.equal(windowsBatch('npx', { env, platform: 'linux' }), false, 'only Windows needs a shell');
  let seen = null;
  const fake = (command, args, options) => {
    seen = { command, args, options };
    const { EventEmitter } = require('node:events');
    const child = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} });
    child.stdout = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => child.emit('error', new Error('stub')));
    return child;
  };
  await mcpHandshake({ command: 'npx', args: ['-y', 'browserzap@latest', 'mcp'], spawnProcess: fake, batch: true, timeoutMs: 200 });
  assert.match(seen.command, /cmd(\.exe)?$/i);
  assert.deepEqual(seen.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
  assert.equal(seen.args[4], '"npx -y browserzap@latest mcp"');
  assert.equal(seen.options.windowsVerbatimArguments, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SEC-H11: cmdArg quotes what cmd.exe treats as syntax and refuses a % or a quote it cannot pass safely', async () => {
  const { cmdArg, mcpHandshake } = require('../bridge-server/setup.js');
  assert.equal(cmdArg('plain-arg_1.2'), 'plain-arg_1.2');
  assert.equal(cmdArg('has space'), '"has space"');
  assert.equal(cmdArg('a&b'), '"a&b"');
  for (const bad of ['%COMSPEC%', '50%', 'say "hi"', 'two\nlines', 'a\0b']) {
    assert.throws(() => cmdArg(bad), { code: 'UNSAFE_CMD_ARG' }, JSON.stringify(bad));
  }
  let spawned = false;
  const result = await mcpHandshake({ command: 'npx', args: ['-y', '%USERPROFILE%'], batch: true, timeoutMs: 200,
    spawnProcess: () => { spawned = true; throw new Error('must not run'); } });
  assert.equal(spawned, false, 'nothing is started for an unsafe argument');
  assert.equal(result.ok, false);
  assert.match(result.reason, /cmd\.exe cannot pass safely/);
});
