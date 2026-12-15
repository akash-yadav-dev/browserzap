/**
 * Perf wave 2, Phase B1 (0.9.3): independent tests for bridge-server/downloads.js `prewarmDownloadDir`.
 *
 * Written from the contract, not from the code: the Windows Downloads lookup (`reg query`) runs asynchronously at
 * start-up, so the first `downloadDir()` (no options) does not run a synchronous one; `downloadDir(options)` with an
 * options object never uses the prewarmed value; a failed or timed-out lookup falls back to what it did before;
 * bridge-server/index.js starts the lookup.
 *
 * Every test loads a FRESH copy of downloads.js (the prewarmed value is module state) and, where the point is "no
 * synchronous reg query", wraps child_process.spawnSync before that load so the call is counted, not inferred.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MODULE = require.resolve('../bridge-server/downloads.js');
const GUID_LINE = (type, value) => `\r\nHKEY_CURRENT_USER\\...\\User Shell Folders\r\n    {374DE290-123F-4565-9164-39C4925E467B}    ${type}    ${value}\r\n`;
const HOME_DOWNLOADS = path.join(os.homedir(), 'Downloads');
const WIN = process.platform === 'win32';

/** A fresh downloads.js with a counted spawnSync; the environment is the test's own. */
function load() {
  const realSpawnSync = childProcess.spawnSync;
  const counter = { spawnSync: 0, argv: [] };
  childProcess.spawnSync = (...args) => {
    counter.spawnSync += 1;
    counter.argv.push(args);
    return realSpawnSync(...args);
  };
  delete require.cache[MODULE];
  try {
    const mod = require(MODULE);
    return { mod, counter };
  } finally {
    childProcess.spawnSync = realSpawnSync;
    delete require.cache[MODULE];
  }
}

/** Run `fn` with a clean download environment: no override, and a `reg` that cannot be found (a sync lookup fails). */
async function withEnv(fn) {
  const saved = { dir: process.env.BROWSERZAP_DOWNLOAD_DIR, reg: process.env.BROWSERZAP_REG_BIN };
  delete process.env.BROWSERZAP_DOWNLOAD_DIR;
  process.env.BROWSERZAP_REG_BIN = path.join(os.tmpdir(), 'browserzap-no-such-reg-binary');
  try {
    return await fn();
  } finally {
    for (const [key, name] of [['dir', 'BROWSERZAP_DOWNLOAD_DIR'], ['reg', 'BROWSERZAP_REG_BIN']]) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  }
}

const answers = (stdout) => (cmd, args, opts, cb) => cb(null, stdout);

test('B1: a prewarmed answer is returned by downloadDir() with no synchronous reg query at all', () => withEnv(() => {
  const { mod, counter } = load();
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(GUID_LINE('REG_SZ', 'E:\\Fast Downloads')) });
  assert.equal(mod.downloadDir(), 'E:\\Fast Downloads');
  assert.equal(counter.spawnSync, 0, 'the first call must not spawn reg synchronously');
}));

test('B1: before the background lookup answers, downloadDir() does the lookup it always did; afterwards it does not', () => withEnv(() => {
  const { mod, counter } = load();
  let answer;
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, args, opts, cb) => { answer = cb; } });
  assert.equal(typeof answer, 'function', 'the lookup was started');
  // Not answered yet: the old path (on Windows a sync reg spawn that finds nothing here; elsewhere no lookup at all).
  assert.equal(mod.downloadDir(), HOME_DOWNLOADS, 'pre-answer value is the pre-change value');
  assert.equal(counter.spawnSync, WIN ? 1 : 0);
  answer(null, GUID_LINE('REG_SZ', 'E:\\Late'));
  assert.equal(mod.downloadDir(), 'E:\\Late');
  assert.equal(counter.spawnSync, WIN ? 1 : 0, 'no further synchronous lookup once the answer is in');
}));

test('B1: downloadDir(options) never uses the prewarmed value, even an empty options object', () => withEnv(() => {
  const { mod } = load();
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(GUID_LINE('REG_SZ', 'E:\\Pre Warmed')) });
  assert.equal(mod.downloadDir(), 'E:\\Pre Warmed');
  const injected = () => ({ status: 0, stdout: GUID_LINE('REG_SZ', 'F:\\Injected') });
  assert.equal(mod.downloadDir({ env: {}, platform: 'win32', run: injected }), 'F:\\Injected');
  assert.equal(mod.downloadDir({ env: {}, platform: 'win32', run: () => ({ status: 1, stdout: '' }), home: 'H:\\home' }), path.join('H:\\home', 'Downloads'));
  assert.equal(mod.downloadDir({ env: {}, platform: 'linux', home: '/h' }), path.join('/h', 'Downloads'));
  // `{}` is an options object: it takes the real lookup (here a reg that cannot be found), not the background answer.
  assert.equal(mod.downloadDir({}), HOME_DOWNLOADS);
}));

test('B1: a platform that is not win32 starts no lookup, whatever the environment', () => withEnv(() => {
  const { mod } = load();
  const spawned = [];
  const spy = (...args) => { spawned.push(args); };
  for (const platform of ['linux', 'darwin', 'freebsd']) mod.prewarmDownloadDir({ platform, env: { USERPROFILE: 'C:\\x' }, execFileFn: spy });
  assert.deepEqual(spawned, []);
  assert.equal(mod.downloadDir(), HOME_DOWNLOADS, 'and the value is unchanged');
}));

test('B1: an env override starts no lookup, and still wins over a prewarmed answer', () => withEnv(() => {
  const { mod } = load();
  let started = 0;
  mod.prewarmDownloadDir({ platform: 'win32', env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, execFileFn: () => { started += 1; } });
  assert.equal(started, 0, 'an override makes the lookup pointless');
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(GUID_LINE('REG_SZ', 'E:\\Pre Warmed')) });
  process.env.BROWSERZAP_DOWNLOAD_DIR = path.join(os.tmpdir(), 'bz-override');
  assert.equal(mod.downloadDir(), path.resolve(process.env.BROWSERZAP_DOWNLOAD_DIR));
  assert.equal(mod.downloadDir({ env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, platform: 'win32' }), path.resolve('D:\\dl'));
}));

test('B1: a failing, throwing, timing-out or garbled lookup never throws and leaves the old fallback in place', () => withEnv(() => {
  const { mod } = load();
  const timeout = Object.assign(new Error('spawn reg ETIMEDOUT'), { code: 'ETIMEDOUT', killed: true });
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, a, o, cb) => cb(new Error('reg missing'), '') }));
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, a, o, cb) => cb(timeout, GUID_LINE('REG_SZ', 'E:\\Half')) }));
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: () => { throw new Error('spawn EPERM'); } }));
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers('ERROR: The system was unable to find the specified registry key or value.') }));
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(undefined) }));
  assert.doesNotThrow(() => mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers('') }));
  assert.equal(mod.downloadDir(), HOME_DOWNLOADS, 'same value as before the change (no reg here)');
  // And the old synchronous path is still in charge: it finds what its own lookup finds.
  assert.equal(mod.downloadDir({ env: {}, platform: 'win32', run: () => ({ status: 0, stdout: GUID_LINE('REG_SZ', 'F:\\Sync') }) }), 'F:\\Sync');
}));

test('B1: a failed lookup after a good one does not unset the good one', () => withEnv(() => {
  const { mod } = load();
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(GUID_LINE('REG_SZ', 'E:\\Good')) });
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, a, o, cb) => cb(new Error('boom'), '') });
  assert.equal(mod.downloadDir(), 'E:\\Good');
}));

test('B1: REG_EXPAND_SZ values are expanded with the given env (any case); an unresolvable variable is not used', () => withEnv(() => {
  const { mod } = load();
  mod.prewarmDownloadDir({ platform: 'win32', env: { USERPROFILE: 'C:\\Users\\Pat' }, execFileFn: answers(GUID_LINE('REG_EXPAND_SZ', '%USERPROFILE%\\Downloads')) });
  assert.equal(mod.downloadDir(), 'C:\\Users\\Pat\\Downloads');

  const lower = load();
  lower.mod.prewarmDownloadDir({ platform: 'win32', env: { UserProfile: 'C:\\Users\\Sam' }, execFileFn: answers(GUID_LINE('REG_EXPAND_SZ', '%userprofile%\\Downloads')) });
  assert.equal(lower.mod.downloadDir(), 'C:\\Users\\Sam\\Downloads');

  const unresolved = load();
  unresolved.mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(GUID_LINE('REG_EXPAND_SZ', '%NOT_SET_ANYWHERE%\\Downloads')) });
  assert.equal(unresolved.mod.downloadDir(), HOME_DOWNLOADS, 'a path with a literal % variable is never returned');
}));

test('B1: a path with spaces and a trailing newline/space is taken whole and trimmed', () => withEnv(() => {
  const { mod } = load();
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: answers(`${GUID_LINE('REG_SZ', 'D:\\My Files\\Down loads  ')}\r\n\r\n`) });
  assert.equal(mod.downloadDir(), 'D:\\My Files\\Down loads');
}));

test('B1: the lookup is the documented one: reg (or BROWSERZAP_REG_BIN) query of the Downloads GUID, hidden window, bounded by a timeout', () => withEnv(() => {
  const { mod } = load();
  let seen;
  mod.prewarmDownloadDir({ platform: 'win32', env: { BROWSERZAP_REG_BIN: 'C:\\tools\\my-reg.exe' }, execFileFn: (cmd, args, opts) => { seen = { cmd, args, opts }; } });
  assert.equal(seen.cmd, 'C:\\tools\\my-reg.exe');
  assert.equal(seen.args[0], 'query');
  assert.match(seen.args[1], /User Shell Folders$/);
  assert.deepEqual(seen.args.slice(2), ['/v', '{374DE290-123F-4565-9164-39C4925E467B}']);
  assert.equal(seen.opts.windowsHide, true);
  assert.ok(Number.isFinite(seen.opts.timeout) && seen.opts.timeout > 0, `a time limit is set: ${seen.opts.timeout}`);

  let plain;
  mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd) => { plain = cmd; } });
  assert.equal(plain, 'reg');
}));

test('B1: prewarmDownloadDir returns at once and does not run reg itself in the calling thread', () => withEnv(() => {
  const { mod, counter } = load();
  const result = mod.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: () => {} });
  assert.equal(result, undefined);
  assert.equal(counter.spawnSync, 0);
}));

test('B1 (Windows only): the real background lookup finds the same folder as the synchronous one and the first call spawns nothing', { skip: !WIN && 'needs reg.exe' }, async () => {
  const saved = process.env.BROWSERZAP_DOWNLOAD_DIR;
  delete process.env.BROWSERZAP_DOWNLOAD_DIR;
  const savedReg = process.env.BROWSERZAP_REG_BIN;
  delete process.env.BROWSERZAP_REG_BIN;
  try {
    const { mod, counter } = load();
    const expected = mod.downloadDir({}); // the old synchronous lookup, for the expected value
    const before = counter.spawnSync;
    assert.equal(before, 1);
    let finished;
    const done = new Promise((resolve) => { finished = resolve; });
    mod.prewarmDownloadDir({ execFileFn: (cmd, args, opts, cb) => childProcess.execFile(cmd, args, opts, (error, stdout) => { cb(error, stdout); finished(); }) });
    assert.equal(counter.spawnSync, before, 'starting the lookup spawns nothing synchronously');
    await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 15_000))]);
    const started = Date.now();
    assert.equal(mod.downloadDir(), expected);
    assert.equal(counter.spawnSync, before, 'the first downloadDir() after the answer runs no reg');
    assert.ok(Date.now() - started < 50, 'and is instant');
  } finally {
    if (saved !== undefined) process.env.BROWSERZAP_DOWNLOAD_DIR = saved;
    if (savedReg !== undefined) process.env.BROWSERZAP_REG_BIN = savedReg;
  }
});

test('B1: the MCP server entry point requires downloads.js and calls prewarmDownloadDir() at start-up', () => {
  const source = fs.readFileSync(path.join(path.dirname(MODULE), 'index.js'), 'utf8');
  const lines = source.split('\n');
  const call = lines.findIndex((line) => /prewarmDownloadDir\(\)/.test(line));
  assert.ok(call >= 0, 'index.js calls prewarmDownloadDir()');
  assert.doesNotMatch(lines[call], /^\s*(\/\/|\*)/, 'and not in a comment');
  assert.match(lines[call], /require\('\.\/downloads'\)|downloads\.prewarmDownloadDir|prewarmDownloadDir\(\)/);
});
