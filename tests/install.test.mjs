/**
 * Install, upgrade and uninstall tests (plan M17: "clean install, reconnect,
 * upgrade and uninstall tested").
 *
 * Every test runs `bridge-server/index.js` in a child process with a sandbox
 * BROWSERZAP_HOME / LOCALAPPDATA and a sandbox HOME (USERPROFILE), so the real
 * profile of whoever runs the tests is never read, written or deleted.
 *
 * The child runs from a stand-in package root — its own copy of bridge-server/
 * and extension/, exactly what an installed package has — so nothing in the
 * working tree is created or removed by this file. It sits inside the
 * repository only so `require('ws')` resolves against the repository's
 * node_modules.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const packageRoot = fs.mkdtempSync(path.join(repo, '.install-test-'));
const cli = path.join(packageRoot, 'bridge-server', 'index.js');
const bundledExtension = path.join(packageRoot, 'extension');
/** Preload for this root's own bridge modules, so the test key is trusted by the process that verifies it. */
const trustTestKey = path.join(packageRoot, 'trust-test-key.cjs');

fs.cpSync(path.join(repo, 'bridge-server'), path.join(packageRoot, 'bridge-server'), { recursive: true });
// bridge-server reads its version from ../package.json, exactly as in the packed package.
fs.copyFileSync(path.join(repo, 'package.json'), path.join(packageRoot, 'package.json'));
fs.writeFileSync(
  trustTestKey,
  "'use strict';\n" +
    'const pem = process.env.BROWSERZAP_TEST_LICENSE_PUBLIC_KEY;\n' +
    "if (pem) require('./bridge-server/entitlements.js').trustKeyForTests('test', pem);\n",
);

// A real build when there is one; otherwise a stand-in with the same shape.
const realBuild = path.join(repo, 'extension', 'manifest.json');
if (fs.existsSync(realBuild)) {
  fs.cpSync(path.join(repo, 'extension'), bundledExtension, { recursive: true });
} else {
  fs.mkdirSync(bundledExtension, { recursive: true });
  fs.writeFileSync(
    path.join(bundledExtension, 'manifest.json'),
    `${JSON.stringify({ manifest_version: 3, name: 'BrowserZap', version: '0.0.0-test' }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(bundledExtension, 'background.js'), '// test stand-in\n');
}

const bundledManifest = JSON.parse(fs.readFileSync(path.join(bundledExtension, 'manifest.json'), 'utf8'));

test.after(() => {
  fs.rmSync(packageRoot, { recursive: true, force: true });
});

// ─── Sandboxes ───────────────────────────────────────────────────────────────

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-install-'));
  const home = path.join(root, 'profile');
  const local = path.join(root, 'local');
  fs.mkdirSync(home);
  fs.mkdirSync(local);
  return {
    root,
    home,
    local,
    config: path.join(local, 'BrowserZap'),
    legacy: path.join(local, 'Browsio'),
    extension: path.join(home, 'BrowserZap', 'extension'),
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: local,
      XDG_CONFIG_HOME: local,
      // Empty, so configDir() falls back to the sandbox LOCALAPPDATA instead of
      // an inherited override.
      BROWSERZAP_HOME: '',
      BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: '',
    },
  };
}

function runCli(box, argv, { preload = false, env = {} } = {}) {
  const args = preload ? ['-r', trustTestKey, cli, ...argv] : [cli, ...argv];
  const result = spawnSync(process.execPath, args, {
    cwd: repo,
    env: { ...box.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(result.error, undefined, `child did not exit on its own: ${result.error?.message}`);
  return result;
}

function cleanup(box) {
  fs.rmSync(box.root, { recursive: true, force: true });
}

/** Every file under `dir`, keyed by relative path, so a whole tree can be compared. */
function readTree(dir, base = dir, out = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) readTree(full, base, out);
    else out[rel] = fs.readFileSync(full);
  }
  return out;
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** A licence signed with a throwaway key the test-only preload trusts (kid "test"). */
function signedLicence() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const now = Math.floor(Date.now() / 1000);
  const body = `browserzap-lic-1.${Buffer.from(
    JSON.stringify({ v: 1, kid: 'test', lid: 'lic_install', plan: 'pro', iat: now - 60, exp: now + 30 * 86_400 }),
  ).toString('base64url')}`;
  return {
    token: `${body}.${crypto.sign(null, Buffer.from(body), privateKey).toString('base64url')}`,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

function pairingToken(box) {
  return fs.readFileSync(path.join(box.config, 'bridge-secret'), 'utf8').trim();
}

// ─── Fresh install ───────────────────────────────────────────────────────────

test('a fresh install creates the config folder and a private pairing secret', () => {
  const box = makeSandbox();
  try {
    const result = runCli(box, ['--print-token']);
    assert.equal(result.status, 0, result.stderr);

    const token = result.stdout.split('\n')[0].trim();
    assert.match(token, /^[0-9a-f]{64}$/, 'the secret is 32 random bytes as hex');
    assert.equal(fs.readFileSync(path.join(box.config, 'bridge-secret'), 'utf8'), `${token}\n`);
    assert.deepEqual(fs.readdirSync(box.config), ['bridge-secret'], 'a fresh install creates nothing else');

    assert.ok(box.config.startsWith(box.local), 'the config folder is under the user profile (LOCALAPPDATA)');
    assert.ok(!result.stderr.includes(token), 'the secret must never reach stderr');

    if (process.platform === 'win32') {
      // Windows ignores POSIX modes; the file inherits the profile ACL under %LOCALAPPDATA% (docs/SECURITY.md).
      assert.ok(box.config.startsWith(box.local));
    } else {
      assert.equal(fs.statSync(box.config).mode & 0o777, 0o700, 'config folder is 0700');
      assert.equal(fs.statSync(path.join(box.config, 'bridge-secret')).mode & 0o777, 0o600, 'secret is 0600');
    }
  } finally {
    cleanup(box);
  }
});

// ─── Extension install ───────────────────────────────────────────────────────

test('--extension installs a copy of the extension and is idempotent', () => {
  const box = makeSandbox();
  try {
    const first = runCli(box, ['--extension']);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout.trim(), box.extension, 'the installed path is printed for "Load unpacked"');
    assert.match(first.stderr, /Installing extension/);

    assert.equal(
      fs.readFileSync(path.join(box.extension, 'manifest.json'), 'utf8'),
      fs.readFileSync(path.join(bundledExtension, 'manifest.json'), 'utf8'),
    );
    const installed = readTree(box.extension);

    const second = runCli(box, ['--extension']);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), box.extension);
    assert.doesNotMatch(second.stderr, /Installing extension|Updating extension/, 'a second run must not copy again');
    assert.deepEqual(readTree(box.extension), installed, 'the installed copy is unchanged');
  } finally {
    cleanup(box);
  }
});

test('upgrading the extension replaces an older copy, drops its stale files and keeps the config', () => {
  const box = makeSandbox();
  try {
    assert.equal(runCli(box, ['--print-token']).status, 0);
    const token = pairingToken(box);
    writeFile(path.join(box.config, 'workflows', 'keep.json'), '{"name":"keep"}');

    // What an older version left in the install folder.
    writeFile(path.join(box.extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'BrowserZap', version: '0.0.1' }));
    writeFile(path.join(box.extension, 'content.js'), '// retired in a later release\n');

    const result = runCli(box, ['--extension']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, new RegExp(`Updating extension: 0\\.0\\.1 → ${bundledManifest.version.replace(/\./g, '\\.')}`));

    const manifest = JSON.parse(fs.readFileSync(path.join(box.extension, 'manifest.json'), 'utf8'));
    assert.equal(manifest.version, bundledManifest.version);
    assert.equal(fs.existsSync(path.join(box.extension, 'content.js')), false, 'files the new version does not have are gone');

    assert.equal(pairingToken(box), token, 'upgrading the extension never touches the pairing secret');
    assert.equal(fs.readFileSync(path.join(box.config, 'workflows', 'keep.json'), 'utf8'), '{"name":"keep"}');
  } finally {
    cleanup(box);
  }
});

// ─── Upgrade from an older version ───────────────────────────────────────────

test('an upgrade from a pre-rename "Browsio" install keeps pairing, workflows, reports, screenshots and licence', () => {
  const box = makeSandbox();
  try {
    const token = 'a'.repeat(64);
    const licence = signedLicence();
    const before = {
      'bridge-secret': `${token}\n`,
      license: `${licence.token}\n`,
      'workflows/report.json': '{"name":"report","version":3}',
      'runs/2026-10-01T09-00-00-batch.json': '{"kind":"batch","ok":true}',
      'logs/2026-10-01.jsonl': '{"kind":"call","ok":true}\n',
      'screenshots/screenshot-1759300000000-0a1b2c3d.jpg': 'jpeg-bytes',
    };
    for (const [rel, content] of Object.entries(before)) writeFile(path.join(box.legacy, rel), content);
    assert.equal(fs.existsSync(box.config), false, 'the rename has not happened yet');

    const result = runCli(box, ['--license-status'], {
      preload: true,
      env: { BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: licence.publicKey },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Plan:\s+pro/, 'the licence moved with the folder and still unlocks Pro');
    assert.match(result.stdout, /Licence:\s+valid/);

    assert.equal(fs.existsSync(box.legacy), false, 'the pre-rename folder is gone');
    const after = readTree(box.config);
    for (const [rel, content] of Object.entries(before)) {
      assert.equal(after[rel]?.toString('utf8'), content, `${rel} survived the upgrade unchanged`);
    }

    const reprinted = runCli(box, ['--print-token']);
    assert.equal(reprinted.stdout.split('\n')[0].trim(), token, 'the extension keeps its pairing; nothing needs re-pairing');
  } finally {
    cleanup(box);
  }
});

// ─── Uninstall ───────────────────────────────────────────────────────────────

test('--uninstall removes only the installed extension copy and keeps all data', () => {
  const box = makeSandbox();
  try {
    assert.equal(runCli(box, ['--extension']).status, 0);
    const token = 'b'.repeat(64);
    writeFile(path.join(box.config, 'bridge-secret'), `${token}\n`);
    writeFile(path.join(box.config, 'license'), 'licence-token\n');
    writeFile(path.join(box.config, 'workflows', 'wf.json'), '{"name":"wf"}');
    writeFile(path.join(box.config, 'runs', 'run.json'), '{"ok":true}');
    writeFile(path.join(box.config, 'screenshots', 'screenshot-1-0a1b2c3d.jpg'), 'jpeg');
    const decoy = path.join(box.home, 'OtherProject', 'keep.txt');
    writeFile(decoy, 'keep');

    const result = runCli(box, ['--uninstall']);
    assert.equal(result.status, 0, result.stderr);

    assert.equal(fs.existsSync(box.extension), false, 'the installed extension copy is gone');
    assert.equal(fs.existsSync(path.join(box.home, 'BrowserZap')), false, 'its now-empty folder goes too');
    assert.match(result.stdout, new RegExp(box.extension.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), 'it says what it removed');
    assert.match(result.stdout, /chrome:\/\/extensions/, 'and that Chrome has to remove the loaded copy');
    assert.ok(!result.stdout.includes(token), 'the pairing secret is never printed');

    assert.equal(pairingToken(box), token, 'the pairing survives');
    for (const rel of ['license', 'workflows/wf.json', 'runs/run.json', 'screenshots/screenshot-1-0a1b2c3d.jpg']) {
      assert.equal(fs.existsSync(path.join(box.config, rel)), true, `${rel} is kept without --purge`);
    }
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'keep', 'nothing outside BrowserZap folders is touched');
  } finally {
    cleanup(box);
  }
});

test('--uninstall --purge also removes the config folder, and nothing else', () => {
  const box = makeSandbox();
  try {
    assert.equal(runCli(box, ['--extension']).status, 0);
    writeFile(path.join(box.config, 'bridge-secret'), `${'c'.repeat(64)}\n`);
    writeFile(path.join(box.config, 'workflows', 'wf.json'), '{"name":"wf"}');
    const decoy = path.join(box.local, 'OtherApp', 'settings.json');
    writeFile(decoy, '{"other":true}');

    const result = runCli(box, ['--uninstall', '--purge']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(box.config), false, 'the config folder is gone');
    assert.equal(fs.existsSync(box.extension), false);
    assert.match(result.stdout, /config, pairing token, workflows, run reports, screenshots and licence/);
    assert.equal(fs.readFileSync(decoy, 'utf8'), '{"other":true}', 'a neighbouring application folder is untouched');
  } finally {
    cleanup(box);
  }
});

test('uninstall is non-interactive, needs no installed copy and is safe to repeat', () => {
  const box = makeSandbox();
  try {
    const standalone = runCli(box, ['--uninstall', '--purge']);
    assert.equal(standalone.status, 0, standalone.stderr);
    assert.equal(standalone.signal, null, 'the command exited by itself; it never waited for input');
    assert.match(standalone.stdout, /Nothing to remove/);

    assert.equal(runCli(box, ['--extension']).status, 0);
    assert.equal(runCli(box, ['--uninstall']).status, 0);
    const again = runCli(box, ['--uninstall']);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /Nothing to remove/);

    const misuse = runCli(box, ['--purge']);
    assert.equal(misuse.status, 2, '--purge on its own is a usage error');
    assert.match(misuse.stderr, /--uninstall --purge/);
  } finally {
    cleanup(box);
  }
});

test('--uninstall also removes a native messaging host installed by setup', () => {
  const box = makeSandbox();
  try {
    assert.equal(runCli(box, ['extension']).status, 2, 'a stray bare word is a usage error');
    const setup = runCli(box, ['setup', '--no-registry', '--no-clients']);
    assert.equal(setup.status, 0, setup.stderr);
    // Windows keeps the manifest in the config folder (the registry points at it); macOS and
    // Linux put it in the browser's own folder under the (sandbox) home.
    const hostManifest = process.platform === 'win32'
      ? path.join(box.config, 'native-host', 'com.browserzap.bridge.json')
      : process.platform === 'darwin'
        ? path.join(box.home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', 'com.browserzap.bridge.json')
        : path.join(box.home, '.config', 'google-chrome', 'NativeMessagingHosts', 'com.browserzap.bridge.json');
    const launcher = path.join(box.config, 'native-host', process.platform === 'win32' ? 'browserzap-native-host.cmd' : 'browserzap-native-host.sh');
    assert.equal(fs.existsSync(hostManifest), true);
    assert.equal(fs.existsSync(launcher), true);

    const result = runCli(box, ['uninstall', '--no-registry']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /native messaging host/);
    assert.equal(fs.existsSync(hostManifest), false);
    assert.equal(fs.existsSync(launcher), false);
  } finally {
    cleanup(box);
  }
});

// ─── Uninstall safety ────────────────────────────────────────────────────────

test('--purge refuses a config folder that holds no BrowserZap data', () => {
  const box = makeSandbox();
  try {
    const foreign = path.join(box.root, 'not-browserzap');
    const precious = path.join(foreign, 'thesis.docx');
    writeFile(precious, 'precious');

    const result = runCli(box, ['--uninstall', '--purge'], { env: { BROWSERZAP_HOME: foreign } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refused/);
    assert.equal(fs.readFileSync(precious, 'utf8'), 'precious', 'the folder was left exactly as it was');
  } finally {
    cleanup(box);
  }
});

test('--purge refuses a config folder that contains the home directory', () => {
  const box = makeSandbox();
  try {
    // A folder that *does* look like a config folder, but is an ancestor of the
    // sandbox home — exactly what a wrong BROWSERZAP_HOME produces.
    writeFile(path.join(box.root, 'bridge-secret'), `${'d'.repeat(64)}\n`);
    const keep = path.join(box.home, 'Documents', 'notes.txt');
    writeFile(keep, 'notes');

    const result = runCli(box, ['--uninstall', '--purge'], { env: { BROWSERZAP_HOME: box.root } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /contains the home directory/);
    assert.equal(fs.readFileSync(keep, 'utf8'), 'notes', 'the profile is untouched');
    assert.equal(fs.existsSync(path.join(box.root, 'bridge-secret')), true);
  } finally {
    cleanup(box);
  }
});
