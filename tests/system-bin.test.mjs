/**
 * System programs run by their full system path (bridge-server/system-bin.js), 0.9.3 security review findings S-1 (d05e6bf) and SEC-H2.
 *
 * S-1: `reg` is run by its full system path, never by the bare name.
 *
 * On Windows a bare `reg` is looked up in the current directory before PATH unless the process was started with
 * NoDefaultCurrentDirectoryInExePath, so a `reg.exe` in the folder an MCP server was started in would run with the user's
 * rights. bridge-server/system-bin.js `regExecutable(env, platform)` is the one place that decides; downloads.js (defaultRun and
 * prewarmDownloadDir), chrome-launcher.js (readRegistryDefault) and host-install.js (defaultRegistryRunner, which setup.js re-exports) use it.
 *
 *  1. unit tests of every branch of regExecutable;
 *  2. each of the four call sites passes that path to the process-spawning function (spy on child_process, no real reg);
 *  3. Windows only, real behaviour: a `reg.exe` planted in the working directory must not run. The planted file is a copy of
 *     the system find.exe (harmless, exits 2 with "FIND: Parameter format not correct", which the real reg never does).
 *     libuv decides whether the current directory is searched from NoDefaultCurrentDirectoryInExePath in the environment of the
 *     PARENT process (the one calling spawn), not from the `env` option of the call. Git Bash exports that variable, which made
 *     the review's first test a false negative, so the tests that matter run the code in a child node process started without it.
 *     A control in the same environment proves the planted file does run when the bare name is used, so a green result cannot
 *     mean "the plant was never reachable".
 *
 * Written by the test layer, not by the implementer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WIN = process.platform === 'win32';
const SYSTEM_BIN = require.resolve('../bridge-server/system-bin.js');
const DOWNLOADS = require.resolve('../bridge-server/downloads.js');
const LAUNCHER = require.resolve('../bridge-server/chrome-launcher.js');
const HOST_INSTALL = require.resolve('../bridge-server/host-install.js');
const { regExecutable } = require(SYSTEM_BIN);

const SHELL_FOLDERS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
const GUID = '{374DE290-123F-4565-9164-39C4925E467B}';

// ─── 1. regExecutable ────────────────────────────────────────────────────────────────────────────────────────────

test('S-1: BROWSERZAP_REG_BIN wins on every platform, even when SystemRoot is set', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.equal(regExecutable({ BROWSERZAP_REG_BIN: 'D:\\stub\\reg-stub.cmd', SystemRoot: 'C:\\Windows' }, platform), 'D:\\stub\\reg-stub.cmd', platform);
    assert.equal(regExecutable({ BROWSERZAP_REG_BIN: '/opt/stub/reg', windir: 'C:\\Windows' }, platform), '/opt/stub/reg', platform);
  }
});

test('S-1: win32 uses <SystemRoot>\\System32\\reg.exe', () => {
  assert.equal(regExecutable({ SystemRoot: 'C:\\Windows' }, 'win32'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(regExecutable({ SystemRoot: 'D:\\WINNT' }, 'win32'), 'D:\\WINNT\\System32\\reg.exe', 'a Windows that is not on C:');
  assert.equal(regExecutable({ SystemRoot: 'C:\\Windows\\' }, 'win32'), 'C:\\Windows\\System32\\reg.exe', 'a trailing separator does not double up');
  assert.equal(regExecutable({ SystemRoot: 'C:\\Win dows' }, 'win32'), 'C:\\Win dows\\System32\\reg.exe', 'spaces are kept (it is one argv entry, not a shell line)');
});

test('S-1: win32 with SystemRoot unset falls back to windir, and SystemRoot wins when both are set', () => {
  assert.equal(regExecutable({ windir: 'E:\\W' }, 'win32'), 'E:\\W\\System32\\reg.exe');
  assert.equal(regExecutable({ SystemRoot: 'C:\\Windows', windir: 'E:\\W' }, 'win32'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(regExecutable({ SystemRoot: '', windir: 'E:\\W' }, 'win32'), 'E:\\W\\System32\\reg.exe', 'an empty SystemRoot counts as unset');
});

test('S-1: win32 with neither set uses C:\\Windows\\System32\\reg.exe', () => {
  assert.equal(regExecutable({}, 'win32'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(regExecutable({ SystemRoot: '', windir: '' }, 'win32'), 'C:\\Windows\\System32\\reg.exe');
});

test('S-1: an empty BROWSERZAP_REG_BIN counts as unset', () => {
  assert.equal(regExecutable({ BROWSERZAP_REG_BIN: '', SystemRoot: 'C:\\Windows' }, 'win32'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(regExecutable({ BROWSERZAP_REG_BIN: '' }, 'linux'), 'reg');
});

test('S-1: the win32 answer is always an absolute path, whatever the environment', () => {
  for (const env of [{}, { SystemRoot: 'C:\\Windows' }, { windir: 'C:\\Windows' }, { SystemRoot: 'F:\\X', windir: 'G:\\Y' }]) {
    const bin = regExecutable(env, 'win32');
    assert.ok(path.win32.isAbsolute(bin), `${JSON.stringify(env)} -> ${bin}`);
    assert.ok(/[\\/]System32[\\/]reg\.exe$/.test(bin), bin);
    assert.ok(!/^reg(\.exe)?$/i.test(bin), 'never the bare name');
  }
});

test('S-1: every non-win32 platform keeps the bare `reg` (not used there; no Windows path leaks in)', () => {
  for (const platform of ['linux', 'darwin', 'freebsd', 'sunos', 'aix']) {
    assert.equal(regExecutable({}, platform), 'reg', platform);
    assert.equal(regExecutable({ SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' }, platform), 'reg', `${platform} ignores SystemRoot/windir`);
  }
});

test('S-1: with no arguments it reads the real process.env and process.platform', () => {
  const saved = { bin: process.env.BROWSERZAP_REG_BIN, root: process.env.SystemRoot };
  try {
    process.env.BROWSERZAP_REG_BIN = 'X:\\from-process-env.exe';
    assert.equal(regExecutable(), 'X:\\from-process-env.exe');
    delete process.env.BROWSERZAP_REG_BIN;
    if (WIN) {
      process.env.SystemRoot = 'Q:\\ProcRoot';
      assert.equal(regExecutable(), 'Q:\\ProcRoot\\System32\\reg.exe');
    } else {
      assert.equal(regExecutable(), 'reg');
    }
  } finally {
    for (const [key, name] of [['bin', 'BROWSERZAP_REG_BIN'], ['root', 'SystemRoot']]) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  }
});

test('S-1 (Windows only): on a real Windows the default answer is the system reg.exe and it exists', { skip: !WIN && 'needs Windows' }, () => {
  const saved = process.env.BROWSERZAP_REG_BIN;
  delete process.env.BROWSERZAP_REG_BIN;
  try {
    const bin = regExecutable();
    assert.ok(path.win32.isAbsolute(bin), bin);
    assert.ok(fs.existsSync(bin), `${bin} exists`);
  } finally {
    if (saved !== undefined) process.env.BROWSERZAP_REG_BIN = saved;
  }
});

// ─── 2. the call sites hand that path to the spawning function ───────────────────────────────────────────────────

/** Load `modulePath` fresh with child_process.<names> replaced by spies (the modules destructure them at load time). */
function loadWithSpies(modulePath, names, seen) {
  const real = {};
  for (const name of names) {
    real[name] = childProcess[name];
    childProcess[name] = (file, args, ...rest) => {
      seen.push({ name, file, args });
      // Never run anything: a spy that returns what a failing lookup returns.
      if (name === 'execFile') { const cb = rest.find((x) => typeof x === 'function'); if (cb) cb(new Error('spy: not run'), ''); return undefined; }
      if (name === 'execFileSync') throw new Error('spy: not run');
      return { status: 1, stdout: '', stderr: '' };
    };
  }
  delete require.cache[modulePath];
  try {
    return require(modulePath);
  } finally {
    for (const name of names) childProcess[name] = real[name];
    delete require.cache[modulePath];
  }
}

/** Run `fn` with SystemRoot/windir/BROWSERZAP_REG_BIN/BROWSERZAP_DOWNLOAD_DIR set as given (undefined deletes). */
function withEnv(vars, fn) {
  const saved = {};
  for (const name of Object.keys(vars)) saved[name] = process.env[name];
  try {
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    return fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const EXPECTED = WIN ? 'Z:\\FakeWin\\System32\\reg.exe' : 'reg';
const SYSTEM_ENV = { BROWSERZAP_REG_BIN: undefined, BROWSERZAP_DOWNLOAD_DIR: undefined, SystemRoot: 'Z:\\FakeWin', windir: undefined };

test('S-1: prewarmDownloadDir starts the system reg by its full path (injected execFileFn, env as given)', () => {
  const mod = require(DOWNLOADS);
  const started = [];
  const spy = (cmd, args, opts, cb) => { started.push({ cmd, args }); };
  mod.prewarmDownloadDir({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, execFileFn: spy });
  mod.prewarmDownloadDir({ platform: 'win32', env: { windir: 'E:\\W' }, execFileFn: spy });
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: spy });
  mod.prewarmDownloadDir({ platform: 'win32', env: { SystemRoot: 'C:\\Windows', BROWSERZAP_REG_BIN: 'D:\\stub.exe' }, execFileFn: spy });
  assert.deepEqual(started.map((s) => s.cmd), [
    'C:\\Windows\\System32\\reg.exe',
    'E:\\W\\System32\\reg.exe',
    'C:\\Windows\\System32\\reg.exe',
    'D:\\stub.exe',
  ]);
  for (const s of started) assert.deepEqual(s.args, ['query', SHELL_FOLDERS, '/v', GUID], 'the argv is unchanged');
  // No call on another platform or with a download directory override.
  const before = started.length;
  mod.prewarmDownloadDir({ platform: 'linux', env: { SystemRoot: 'C:\\Windows' }, execFileFn: spy });
  mod.prewarmDownloadDir({ platform: 'win32', env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, execFileFn: spy });
  assert.equal(started.length, before);
});

test('S-1: the default prewarm (real execFile, spied) passes the system path from the process environment', () => {
  const seen = [];
  const mod = loadWithSpies(DOWNLOADS, ['execFile'], seen);
  withEnv(SYSTEM_ENV, () => {
    // The injected-less call resolves `execFile` at load time, so it must be the spy loaded above.
    mod.prewarmDownloadDir({ platform: 'win32', env: process.env });
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].file, 'Z:\\FakeWin\\System32\\reg.exe', 'on a win32 prewarm the path is the system one whatever the host OS');
});

test('S-1: downloads.defaultRun (the synchronous lookup) spawns the system reg by its full path', () => {
  const seen = [];
  const mod = loadWithSpies(DOWNLOADS, ['spawnSync'], seen);
  withEnv(SYSTEM_ENV, () => {
    // `platform: 'win32'` makes downloadDir() do the lookup; `run` is left out so the real defaultRun is used.
    mod.downloadDir({ platform: 'win32', env: {}, home: 'H:\\home' });
  });
  assert.equal(seen.length, 1, 'one lookup');
  assert.equal(seen[0].file, EXPECTED);
  assert.deepEqual(seen[0].args, ['query', SHELL_FOLDERS, '/v', GUID]);
});

test('S-1: downloads.defaultRun keeps BROWSERZAP_REG_BIN as the way to point at a stub', () => {
  const seen = [];
  const mod = loadWithSpies(DOWNLOADS, ['spawnSync'], seen);
  withEnv({ ...SYSTEM_ENV, BROWSERZAP_REG_BIN: 'D:\\tools\\stub-reg.exe' }, () => {
    mod.downloadDir({ platform: 'win32', env: {}, home: 'H:\\home' });
  });
  assert.equal(seen[0].file, 'D:\\tools\\stub-reg.exe');
});

test('S-1: chrome-launcher readRegistryDefault runs the system reg by its full path (and still returns null when it fails)', () => {
  const seen = [];
  const mod = loadWithSpies(LAUNCHER, ['execFileSync'], seen);
  let value;
  withEnv(SYSTEM_ENV, () => { value = mod.readRegistryDefault('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe'); });
  assert.equal(value, null);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].file, EXPECTED);
  assert.deepEqual(seen[0].args, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe', '/ve']);
});

test('S-1: setup.defaultRegistryRunner runs the system reg by its full path, and reports a failed start as status 1', () => {
  const seen = [];
  const mod = loadWithSpies(HOST_INSTALL, ['spawnSync'], seen);
  let result;
  withEnv(SYSTEM_ENV, () => { result = mod.defaultRegistryRunner(['query', 'HKCU\\Software\\X']); });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].file, EXPECTED);
  assert.deepEqual(seen[0].args, ['query', 'HKCU\\Software\\X']);
  assert.equal(result.status, 1);
  const stubbed = [];
  const again = loadWithSpies(HOST_INSTALL, ['spawnSync'], stubbed);
  withEnv({ ...SYSTEM_ENV, BROWSERZAP_REG_BIN: 'D:\\stub.cmd' }, () => again.defaultRegistryRunner(['add', 'K']));
  assert.equal(stubbed[0].file, 'D:\\stub.cmd', 'BROWSERZAP_REG_BIN still wins');
});

test('S-1: no source file under bridge-server/ starts `reg` by its bare name any more', () => {
  const dir = path.dirname(DOWNLOADS);
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    // A call whose first argument is the string 'reg' or "reg" (spawn/exec/execFile, sync or not), or `|| 'reg'` as a default.
    if (/(?:spawn|spawnSync|exec|execFile|execFileSync)\(\s*['"]reg(?:\.exe)?['"]/.test(text) || /\|\|\s*['"]reg(?:\.exe)?['"]/.test(text)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});

// ─── 3. Windows only: a planted reg.exe in the working directory does not run ────────────────────────────────────

/** Source of the helper the child node process runs. It records what every spawn of `reg` produced. */
const CHILD = `
'use strict';
const cp = require('child_process');
const [mode, repo] = process.argv.slice(2);
const seen = [];
const real = { spawnSync: cp.spawnSync, execFile: cp.execFile, execFileSync: cp.execFileSync };
cp.spawnSync = (file, args, opts) => {
  const r = real.spawnSync(file, args, opts);
  seen.push({ fn: 'spawnSync', file, status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), error: r.error ? String(r.error.message) : null });
  return r;
};
cp.execFile = (file, args, opts, cb) => real.execFile(file, args, opts, (error, stdout, stderr) => {
  seen.push({ fn: 'execFile', file, status: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error ? String(error.message) : null });
  cb(error, stdout, stderr);
});
cp.execFileSync = (file, args, opts) => {
  try {
    const out = real.execFileSync(file, args, opts);
    seen.push({ fn: 'execFileSync', file, status: 0, stdout: String(out ?? ''), stderr: '', error: null });
    return out;
  } catch (e) {
    seen.push({ fn: 'execFileSync', file, status: typeof e.status === 'number' ? e.status : null, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? ''), error: String(e.message).slice(0, 200) });
    throw e;
  }
};
const out = { mode, cwd: process.cwd(), noDefaultCwd: process.env.NoDefaultCurrentDirectoryInExePath ?? null };
(async () => {
  if (mode === 'control') {
    const r = cp.spawnSync('reg', ['query', 'HKCU\\\\Software', '/ve'], { encoding: 'utf8', windowsHide: true });
    out.value = r.status;
  } else if (mode === 'downloads-sync') {
    out.value = require(repo + '/bridge-server/downloads.js').downloadDir({});
  } else if (mode === 'downloads-sync-default') {
    out.value = require(repo + '/bridge-server/downloads.js').downloadDir();
  } else if (mode === 'downloads-prewarm') {
    const mod = require(repo + '/bridge-server/downloads.js');
    mod.prewarmDownloadDir();
    for (const end = Date.now() + 15000; Date.now() < end && !seen.some((s) => s.fn === 'execFile');) await new Promise((r) => setTimeout(r, 25));
    out.value = mod.downloadDir();
  } else if (mode === 'launcher') {
    const mod = require(repo + '/bridge-server/chrome-launcher.js');
    out.value = mod.readRegistryDefault('HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\App Paths\\\\chrome.exe');
  } else if (mode === 'setup') {
    const mod = require(repo + '/bridge-server/setup.js');
    const r = mod.defaultRegistryRunner(['query', 'HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Explorer\\\\User Shell Folders', '/v', '{374DE290-123F-4565-9164-39C4925E467B}']);
    out.value = r.status;
  }
  out.seen = seen;
  process.stdout.write('\\n@@RESULT@@' + JSON.stringify(out) + '\\n');
})();
`;

/** The planted file is a copy of find.exe: it runs, prints this on stderr and exits 2. The real reg never exits 2. */
const FAKE_SIGNATURE = /FIND: Parameter format not correct/;
const ranFake = (entry) => FAKE_SIGNATURE.test(entry.stderr) || entry.status === 2;

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NoDefaultCurrentDirectoryInExePath|BROWSERZAP_REG_BIN|BROWSERZAP_DOWNLOAD_DIR)$/i.test(key)) delete env[key];
  }
  return env;
}

function runChild(mode, cwd, scriptPath) {
  const run = childProcess.spawnSync(process.execPath, [scriptPath, mode, path.resolve(path.dirname(DOWNLOADS), '..').replace(/\\/g, '/')], {
    cwd, env: cleanEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true,
  });
  const line = (run.stdout ?? '').split('\n').find((l) => l.startsWith('@@RESULT@@'));
  assert.ok(line, `the child ran (${mode}): status ${run.status}, stdout ${JSON.stringify(run.stdout)}, stderr ${JSON.stringify(run.stderr)}`);
  return JSON.parse(line.slice('@@RESULT@@'.length));
}

test('S-1 (Windows only, real behaviour): a reg.exe planted in the working directory does not run, with NoDefaultCurrentDirectoryInExePath unset', { skip: !WIN && 'needs Windows' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-sec-regbin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const planted = path.join(root, 'planted');
  const clean = path.join(root, 'clean');
  fs.mkdirSync(planted);
  fs.mkdirSync(clean);
  const script = path.join(root, 'child.cjs');
  fs.writeFileSync(script, CHILD);
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  fs.copyFileSync(path.join(system32, 'find.exe'), path.join(planted, 'reg.exe'));

  // Control: in this exact setup the bare name DOES pick the planted file. Without this a green result could mean the plant is
  // unreachable on this machine (policy, AppLocker, the variable still set), and the test would prove nothing.
  const control = runChild('control', planted, script);
  assert.equal(control.noDefaultCwd, null, 'the child has no NoDefaultCurrentDirectoryInExePath');
  const controlRun = control.seen[0];
  if (!(controlRun && (ranFake(controlRun) || /EPERM|EACCES/.test(controlRun.error ?? '')))) {
    t.skip(`the planted reg.exe is not reachable by a bare name here, so the check would prove nothing: ${JSON.stringify(controlRun)}`);
    return;
  }
  assert.ok(controlRun.file === 'reg', 'the control used the bare name');
  assert.ok(ranFake(controlRun) || /EPERM|EACCES/.test(controlRun.error), 'control: the planted binary was the one chosen');

  const expectedDir = runChild('downloads-sync', clean, script).value;
  const wanted = path.join(system32, 'reg.exe').toLowerCase();

  const checks = {
    'downloads defaultRun (sync lookup)': 'downloads-sync',
    'downloads prewarm (background lookup)': 'downloads-prewarm',
    'downloads default call (no options)': 'downloads-sync-default',
    'chrome-launcher readRegistryDefault': 'launcher',
    'setup defaultRegistryRunner': 'setup',
  };
  for (const [label, mode] of Object.entries(checks)) {
    const result = runChild(mode, planted, script);
    assert.equal(result.noDefaultCwd, null, `${label}: variable unset in the child`);
    assert.ok(result.seen.length >= 1, `${label}: reg was started`);
    for (const run of result.seen) {
      assert.equal(run.file.toLowerCase(), wanted, `${label}: ran ${run.file}, not the system reg.exe`);
      assert.ok(!ranFake(run), `${label}: the planted reg.exe ran: ${JSON.stringify(run)}`);
      assert.ok(!/EPERM|EACCES/.test(run.error ?? ''), `${label}: ${run.error}`);
    }
    if (mode === 'downloads-sync' || mode === 'downloads-prewarm') {
      assert.equal(result.value, expectedDir, `${label}: the Downloads folder is the same as from a clean directory`);
    }
    if (mode === 'setup') assert.ok(result.value === 0 || result.value === 1, `${label}: the real reg answered (status ${result.value})`);
  }
  // The same lookup from the clean directory agrees (so "planted" changed nothing).
  assert.equal(runChild('downloads-prewarm', clean, script).value, expectedDir);
});

// ─── 4. SEC-H2: the other Windows programs (tasklist, taskkill, netstat, cmd) are system ones too ────────────────────

test('SEC-H2: systemExecutable gives <SystemRoot>\\System32\\<name>.exe on win32 and the bare name elsewhere', () => {
  const { systemExecutable, cmdExecutable } = require(SYSTEM_BIN);
  assert.equal(systemExecutable('tasklist', { SystemRoot: 'C:\\Windows' }, 'win32'), 'C:\\Windows\\System32\\tasklist.exe');
  assert.equal(systemExecutable('netstat', { windir: 'E:\\W' }, 'win32'), 'E:\\W\\System32\\netstat.exe');
  assert.equal(systemExecutable('taskkill', {}, 'win32'), 'C:\\Windows\\System32\\taskkill.exe');
  assert.equal(systemExecutable('tasklist', { SystemRoot: 'C:\\Windows' }, 'linux'), 'tasklist');
  assert.equal(cmdExecutable({ ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32'), 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(cmdExecutable({ SystemRoot: 'D:\\WIN' }, 'win32'), 'D:\\WIN\\System32\\cmd.exe', 'no ComSpec: the system cmd, never a bare "cmd.exe"');
});

test('SEC-H2: probe.js runs netstat by its full system path', { skip: !WIN && 'needs Windows' }, () => {
  const PROBE = require.resolve('../bridge-server/probe.js');
  const seen = [];
  const mod = loadWithSpies(PROBE, ['execFileSync'], seen);
  withEnv({ SystemRoot: 'Z:\\FakeWin' }, () => { mod.nodePidsOnPort(1); });
  assert.equal(seen[0].file, 'Z:\\FakeWin\\System32\\netstat.exe');
});

test('SEC-H2: no source under bridge-server/ starts tasklist, taskkill, netstat or cmd.exe by a bare name', () => {
  const dir = path.dirname(DOWNLOADS);
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    if (/(?:spawn|spawnSync|exec|execFile|execFileSync)\(\s*['"](?:tasklist|taskkill|netstat|cmd|cmd\.exe|reg|where|wsl|powershell)(?:\.exe)?['"]/.test(text)
      || /\|\|\s*['"]cmd(?:\.exe)?['"]/.test(text)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
