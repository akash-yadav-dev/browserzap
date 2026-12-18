/**
 * Chrome launcher tests (docs/AUTO_LAUNCH.md).
 *
 * Every operating-system call is injected, so these tests exercise path
 * discovery, the running check and the launch decisions without ever starting
 * this machine's Chrome (tests must never do that — a person's browser is not a
 * test fixture).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const launcher = require('../bridge-server/chrome-launcher.js');

const WINDOWS = {
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local',
};
const PF_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PF86_CHROME = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
const LOCAL_CHROME = 'C:\\Users\\sam\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';

const existsOnly = (...paths) => (candidate) => paths.includes(candidate);
const noRegistry = () => null;

/** A spawn fake that records what it was asked to do. */
function recordingSpawn() {
  const calls = [];
  const spawnChild = (command, args, options) => {
    calls.push({ command, args, options });
    return { pid: 4242, unref() {}, once() {} };
  };
  return { calls, spawnChild };
}

// ─── Path discovery ──────────────────────────────────────────────────────────

test('Windows: the machine-wide App Paths entry wins, then the per-user one', () => {
  const seen = [];
  const registry = (key) => {
    seen.push(key);
    return key.startsWith('HKLM') ? `"${PF_CHROME}"` : null;
  };
  const found = launcher.findChrome({ platform: 'win32', env: WINDOWS, registry, exists: () => true });

  assert.equal(seen[0], launcher.WINDOWS_APP_PATHS[0], 'HKLM is asked first');
  assert.deepEqual(seen, [launcher.WINDOWS_APP_PATHS[0]], 'a hit stops the search before HKCU is asked');
  assert.equal(found.path, PF_CHROME, 'surrounding quotes are removed');
  assert.equal(found.source, 'registry');
});

test('Windows: a stale HKLM entry falls through to HKCU, then to the install folders', () => {
  const hkcuChrome = 'C:\\Users\\sam\\AppData\\Local\\Chrome\\chrome.exe';
  const hkcu = launcher.findChrome({
    platform: 'win32',
    env: WINDOWS,
    registry: (key) => (key.startsWith('HKCU') ? hkcuChrome : 'C:\\Gone\\chrome.exe'),
    exists: existsOnly(hkcuChrome),
  });
  assert.equal(hkcu.path, hkcuChrome);

  const filesystem = launcher.findChrome({ platform: 'win32', env: WINDOWS, registry: noRegistry, exists: () => true });
  assert.equal(filesystem.path, PF_CHROME, '%ProgramFiles% is tried first');
  assert.equal(filesystem.source, 'filesystem');
});

test('Windows: Program Files, then Program Files (x86), then LocalAppData', () => {
  const order = (paths) => launcher.findChrome({ platform: 'win32', env: WINDOWS, registry: noRegistry, exists: existsOnly(...paths) }).path;

  assert.equal(order([PF_CHROME, PF86_CHROME, LOCAL_CHROME]), PF_CHROME);
  assert.equal(order([PF86_CHROME, LOCAL_CHROME]), PF86_CHROME);
  assert.equal(order([LOCAL_CHROME]), LOCAL_CHROME);
});

test('Windows: missing environment folders are skipped, not turned into bogus paths', () => {
  const found = launcher.findChrome({
    platform: 'win32',
    env: { LOCALAPPDATA: WINDOWS.LOCALAPPDATA },
    registry: noRegistry,
    exists: () => true,
  });
  assert.equal(found.path, LOCAL_CHROME);
});

test('no Chrome anywhere is null, never a guess', () => {
  assert.equal(launcher.findChrome({ platform: 'win32', env: WINDOWS, registry: noRegistry, exists: () => false }), null);
  assert.equal(launcher.findChrome({ platform: 'linux', env: {}, exists: () => false }), null);
});

test('macOS and Linux have their standard candidates ready', () => {
  assert.ok(launcher.defaultChromePaths('darwin', { HOME: '/Users/sam' }).includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  assert.ok(launcher.defaultChromePaths('darwin', { HOME: '/Users/sam' }).includes('/Users/sam/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  assert.ok(launcher.defaultChromePaths('linux', {}).includes('/usr/bin/google-chrome'));
});

// ─── Is Chrome running? ──────────────────────────────────────────────────────

test('Windows: tasklist output decides whether Chrome is running', () => {
  const running = (output, options = {}) => launcher.isChromeRunning({
    platform: 'win32',
    exec: (command, args) => {
      assert.match(command, /^[A-Za-z]:\\.*\\System32\\tasklist\.exe$/i, 'the system tasklist by its full path, not a bare name (SEC-H2)');
      assert.deepEqual(args, ['/FI', 'IMAGENAME eq chrome.exe', '/NH', '/FO', 'CSV']);
      if (output instanceof Error) throw output;
      return output;
    },
    ...options,
  });

  assert.equal(running('"chrome.exe","1234","Console","1","120,000 K"\r\n'), true);
  assert.equal(running('INFO: No tasks are running which match the specified criteria.\r\n'), false);
  assert.equal(running(new Error('tasklist is not available')), false, 'an unavailable check means "not running"');
});

test('other platforms ask pgrep; no process means not running', () => {
  const mac = launcher.isChromeRunning({
    platform: 'darwin',
    exec: (command, args) => {
      if (args[1] === 'Google Chrome') return '4321\n';
      throw new Error('exit 1');
    },
  });
  assert.equal(mac, true);
  assert.equal(launcher.isChromeRunning({ platform: 'linux', exec: () => { throw new Error('exit 1'); } }), false);
});

// ─── Launch arguments ────────────────────────────────────────────────────────

test('a launch never carries an automation flag or a temporary profile', () => {
  for (const args of [
    launcher.buildLaunchArgs(),
    launcher.buildLaunchArgs('Default'),
    launcher.buildLaunchArgs('Profile 3'),
    // A hostile value cannot become a separate flag: it stays one argument.
    launcher.buildLaunchArgs('Default --remote-debugging-port=9222'),
  ]) {
    for (const flag of ['--remote-debugging-port', '--enable-automation', '--user-data-dir', '--headless', '--no-sandbox']) {
      assert.equal(args.some((arg) => arg.startsWith(flag)), false, `${args.join(' ')} must not contain ${flag}`);
    }
  }
});

test('the profile flag is passed only when a profile directory is given', () => {
  assert.deepEqual(launcher.buildLaunchArgs(), []);
  assert.deepEqual(launcher.buildLaunchArgs('Default'), ['--profile-directory=Default']);
  assert.deepEqual(launcher.buildLaunchArgs('Profile 3'), ['--profile-directory=Profile 3']);
  assert.deepEqual(launcher.buildLaunchArgs('  '), []);
  assert.equal(launcher.cleanProfileDirectory('Profile\t1'), 'Profile1');
  assert.equal(launcher.cleanProfileDirectory('x'.repeat(500)).length, 100);
  assert.equal(launcher.cleanProfileDirectory('Default/../elsewhere'), null, 'a profile is a name, never a path');
  assert.equal(launcher.cleanProfileDirectory('..\\..\\x'), null);
});

test('launching is detached, visible and never hidden', () => {
  const { calls, spawnChild } = recordingSpawn();
  const result = launcher.launchChrome({ chromePath: PF_CHROME, profileDirectory: 'Default', spawnChild });

  assert.equal(result.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, PF_CHROME);
  assert.deepEqual(calls[0].args, ['--profile-directory=Default']);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.windowsHide, false, 'the user must see their browser');
});

// ─── Decisions ───────────────────────────────────────────────────────────────

test('BROWSERZAP_AUTO_LAUNCH=0 turns launching off: no check, no launch', () => {
  for (const off of ['0', 'false', 'OFF', 'no']) {
    let touched = 0;
    const result = launcher.ensureChromeRunning({
      env: { ...WINDOWS, BROWSERZAP_AUTO_LAUNCH: off },
      platform: 'win32',
      registry: () => { touched += 1; return PF_CHROME; },
      exists: () => { touched += 1; return true; },
      exec: () => { touched += 1; return 'chrome.exe'; },
      spawnChild: () => { touched += 1; return {}; },
    });
    assert.equal(result.status, 'disabled', `"${off}" disables auto-launch`);
    assert.equal(result.launched, false);
    assert.equal(touched, 0, 'nothing was inspected or started');
  }
  assert.equal(launcher.autoLaunchEnabled({ env: { BROWSERZAP_AUTO_LAUNCH: '1' } }), true);
  assert.equal(launcher.autoLaunchEnabled({ env: {} }), true, 'auto-launch is on unless the environment says otherwise');
});

test('Chrome already running is left alone', () => {
  const { calls, spawnChild } = recordingSpawn();
  const result = launcher.ensureChromeRunning({
    env: WINDOWS,
    platform: 'win32',
    exec: () => '"chrome.exe","1234","Console","1","120,000 K"',
    spawnChild,
  });
  assert.equal(result.status, 'already_running');
  assert.equal(result.launched, false);
  assert.equal(calls.length, 0, 'no second Chrome is started');
});

test('Chrome not installed: not_found, and nothing is started', () => {
  const { calls, spawnChild } = recordingSpawn();
  const result = launcher.ensureChromeRunning({
    env: WINDOWS,
    platform: 'win32',
    exec: () => 'INFO: No tasks are running which match the specified criteria.',
    registry: noRegistry,
    exists: () => false,
    spawnChild,
  });
  assert.equal(result.status, 'not_found');
  assert.equal(result.launched, false);
  assert.equal(calls.length, 0);
});

test('Chrome is started once, with the configured profile directory', () => {
  const { calls, spawnChild } = recordingSpawn();
  const result = launcher.ensureChromeRunning({
    env: { ...WINDOWS, BROWSERZAP_PROFILE: 'Profile 2' },
    platform: 'win32',
    exec: () => 'INFO: No tasks are running which match the specified criteria.',
    registry: noRegistry,
    exists: existsOnly(PF_CHROME),
    spawnChild,
  });

  assert.equal(result.status, 'launched');
  assert.equal(result.launched, true);
  assert.equal(result.path, PF_CHROME);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--profile-directory=Profile 2']);
  assert.equal(calls[0].options.detached, true);
});

test('without BROWSERZAP_PROFILE no profile flag is passed, so the default profile opens', () => {
  const { calls, spawnChild } = recordingSpawn();
  launcher.ensureChromeRunning({
    env: WINDOWS,
    platform: 'win32',
    exec: () => '',
    registry: noRegistry,
    exists: existsOnly(PF_CHROME),
    spawnChild,
  });
  assert.deepEqual(calls[0].args, []);
});

test('a start that fails is reported, not thrown', () => {
  const result = launcher.ensureChromeRunning({
    env: WINDOWS,
    platform: 'win32',
    exec: () => '',
    registry: noRegistry,
    exists: existsOnly(PF_CHROME),
    spawnChild: () => { throw new Error('EPERM'); },
  });
  assert.equal(result.status, 'launch_failed');
  assert.equal(result.launched, false);
  assert.match(result.error, /EPERM/);
});

test('BROWSERZAP_PROFILE by name opens that profile\'s folder, never a new empty profile', () => {
  const localState = JSON.stringify({ profile: { info_cache: { Default: { name: 'Person 1' }, 'Profile 1': { name: 'Work' }, 'Profile 3': { name: 'Personal' } } } });
  const read = () => localState;
  assert.equal(launcher.resolveProfileDirectory('Work', { readFile: read, dataDir: 'X' }), 'Profile 1', 'a profile name maps to its folder');
  assert.equal(launcher.resolveProfileDirectory('personal', { readFile: read, dataDir: 'X' }), 'Profile 3', 'names match in any case');
  assert.equal(launcher.resolveProfileDirectory('Profile 3', { readFile: read, dataDir: 'X' }), 'Profile 3', 'a folder name is used as is');
  assert.equal(launcher.resolveProfileDirectory('Client A', { readFile: read, dataDir: 'X' }), null, 'unknown: no flag, Chrome opens the last profile');
  const unreadable = () => { throw new Error('ENOENT'); };
  assert.equal(launcher.resolveProfileDirectory('Profile 2', { readFile: unreadable, dataDir: 'X' }), 'Profile 2');
  assert.equal(launcher.resolveProfileDirectory('Work', { readFile: unreadable, dataDir: 'X' }), null, 'without Local State only real folder names pass');
  assert.equal(launcher.userDataDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\Pat\\AppData\\Local' } }), 'C:\\Users\\Pat\\AppData\\Local\\Google\\Chrome\\User Data');
});
