/**
 * Download awareness (ROADMAP 0.5.4): the Downloads folder is found, a click
 * that starts a download says so, and browser_downloads lists and waits for
 * files — Chrome's ".crdownload then rename" sequence included. The folder is
 * a sandbox (BROWSERZAP_DOWNLOAD_DIR); the user's real Downloads is never read.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const require = createRequire(import.meta.url);
const downloads = require('../bridge-server/downloads.js');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-downloads-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const freshDir = () => fs.mkdtempSync(path.join(sandbox, 'dl-'));

test('the download folder: override, the Windows known folder, then ~/Downloads', () => {
  assert.equal(downloads.downloadDir({ env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, platform: 'win32' }), path.resolve('D:\\dl'));
  const reg = () => ({ status: 0, stdout: '\r\nHKEY_CURRENT_USER\\...\\User Shell Folders\r\n    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    %USERPROFILE%\\Downloads\r\n' });
  assert.equal(downloads.downloadDir({ env: { USERPROFILE: 'C:\\Users\\Pat' }, platform: 'win32', run: reg }), 'C:\\Users\\Pat\\Downloads');
  const moved = () => ({ status: 0, stdout: '    {374DE290-123F-4565-9164-39C4925E467B}    REG_SZ    E:\\My Downloads\r\n' });
  assert.equal(downloads.downloadDir({ env: {}, platform: 'win32', run: moved }), 'E:\\My Downloads');
  assert.equal(downloads.downloadDir({ env: {}, platform: 'win32', home: 'C:\\Users\\Pat', run: () => ({ status: 1, stdout: '' }) }), path.join('C:\\Users\\Pat', 'Downloads'));
  assert.equal(downloads.downloadDir({ env: {}, platform: 'linux', home: '/home/pat' }), path.join('/home/pat', 'Downloads'));
});

// ─── B1 (perf wave 2): the Windows lookup runs in the background, off the first call's path ───

test('prewarmDownloadDir: the background answer is used by the real lookup, never by one that injects its own', () => {
  const saved = process.env.BROWSERZAP_DOWNLOAD_DIR;
  delete process.env.BROWSERZAP_DOWNLOAD_DIR;
  try {
    // Not Windows, or an override set: nothing is started.
    let started = 0;
    const spy = () => { started += 1; };
    downloads.prewarmDownloadDir({ platform: 'linux', env: {}, execFileFn: spy });
    downloads.prewarmDownloadDir({ platform: 'win32', env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, execFileFn: spy });
    assert.equal(started, 0);

    // A failed lookup (or a throwing spawn) leaves the synchronous path in charge and never throws.
    downloads.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, args, opts, cb) => cb(new Error('reg missing'), '') });
    downloads.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: () => { throw new Error('spawn failed'); } });
    // An answer with an unexpanded variable is not used either.
    downloads.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, args, opts, cb) => cb(null, '    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    %NOPE%\\Downloads\r\n') });
    const injected = () => ({ status: 0, stdout: '    {374DE290-123F-4565-9164-39C4925E467B}    REG_SZ    F:\\Sync\r\n' });
    assert.equal(downloads.downloadDir({ env: {}, platform: 'win32', run: injected }), 'F:\\Sync', 'no usable answer yet: the lookup runs');

    // A good answer: the real lookup (no options) returns it without running reg; an injected lookup still runs its own.
    let args;
    downloads.prewarmDownloadDir({ platform: 'win32', env: {}, execFileFn: (cmd, a, opts, cb) => { args = a; cb(null, '    {374DE290-123F-4565-9164-39C4925E467B}    REG_SZ    E:\\Pre Warmed\r\n'); } });
    assert.deepEqual(args.slice(0, 2), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders']);
    assert.equal(downloads.downloadDir(), 'E:\\Pre Warmed');
    assert.equal(downloads.downloadDir({ env: {}, platform: 'win32', run: injected }), 'F:\\Sync');
    // An override still wins over the background answer.
    assert.equal(downloads.downloadDir({ env: { BROWSERZAP_DOWNLOAD_DIR: 'D:\\dl' }, platform: 'win32' }), path.resolve('D:\\dl'));
  } finally {
    if (saved !== undefined) process.env.BROWSERZAP_DOWNLOAD_DIR = saved;
  }
});

test('a download in progress, then finished: one entry that becomes complete', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'old-report.pdf'), 'old');
  const before = downloads.names(dir);
  fs.writeFileSync(path.join(dir, 'invoice-42.pdf.crdownload'), 'par');
  let started = downloads.arrived(before, dir);
  assert.equal(started.length, 1);
  assert.equal(started[0].fileName, 'invoice-42.pdf');
  assert.equal(started[0].state, 'in_progress');
  fs.renameSync(path.join(dir, 'invoice-42.pdf.crdownload'), path.join(dir, 'invoice-42.pdf'));
  fs.appendFileSync(path.join(dir, 'invoice-42.pdf'), 'tial');
  started = downloads.arrived(before, dir);
  assert.deepEqual(started.map((d) => [d.fileName, d.state, d.sizeBytes]), [['invoice-42.pdf', 'complete', 7]]);
  assert.equal(started[0].path, path.join(dir, 'invoice-42.pdf'));
  assert.match(downloads.describe(started[0]), /invoice-42\.pdf \(7 B\)/);
});

test('Chrome\'s "Unconfirmed" partial has no name yet; old files are never listed', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'Unconfirmed 123456.crdownload'), 'x');
  const [e] = downloads.since(dir, Date.now() - 60_000);
  assert.equal(e.fileName, null);
  assert.equal(e.state, 'in_progress');
  assert.match(downloads.describe(e), /a file \(still downloading\)/);
  const born = fs.statSync(path.join(dir, 'Unconfirmed 123456.crdownload')).birthtimeMs || Date.now();
  assert.deepEqual(downloads.since(dir, born + 5_000), [], 'files from before the session are not downloads of this session');
});

test('waitFor waits (bounded) until the download is complete, and says when it gave up', async () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'export.csv.crdownload'), 'a');
  let polls = 0;
  const sleep = async () => {
    polls++;
    if (polls === 2) fs.renameSync(path.join(dir, 'export.csv.crdownload'), path.join(dir, 'export.csv'));
  };
  const done = await downloads.waitFor(dir, Date.now() - 60_000, 10_000, { sleep });
  assert.equal(done.timedOut, false);
  assert.deepEqual(done.entries.map((e) => [e.fileName, e.state]), [['export.csv', 'complete']]);

  let t = 0;
  const stuck = freshDir();
  fs.writeFileSync(path.join(stuck, 'big.iso.crdownload'), 'a');
  const gaveUp = await downloads.waitFor(stuck, Date.now() - 60_000, 1_000, { sleep: async () => { t += 300; }, now: () => 1_000_000 + t });
  assert.equal(gaveUp.timedOut, true);
  assert.equal(gaveUp.entries[0].state, 'in_progress');
});

function pause(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/** Stat patch for a folder: names starting `old-` (and any `extra` test) look a minute old; counts every stat by name. */
function patchStat(isOld, birthZero = () => false) {
  const realStat = fs.statSync;
  const statted = new Map();
  fs.statSync = function patched(target, ...rest) {
    const st = realStat.call(this, target, ...rest);
    const name = path.basename(String(target));
    statted.set(name, (statted.get(name) ?? 0) + 1);
    if (!st.isFile() || !isOld(name, st)) return st;
    return { isFile: () => true, size: st.size, mtimeMs: st.mtimeMs - 60_000, birthtimeMs: birthZero(name) ? 0 : st.birthtimeMs - 60_000 };
  };
  return { statted, restore: () => { fs.statSync = realStat; } };
}

test('a wait does not stat the old files again while the folder is unchanged, and still sees growing and renamed files (perf 3a)', () => {
  const dir = freshDir();
  for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(dir, `old-${i}.bin`), 'x');
  // The old files look a minute old (a birth time cannot be set); everything made during the test is new.
  const { statted, restore } = patchStat((name) => name.startsWith('old-'));
  const reads = () => statted.get('old-0.bin') ?? 0;
  try {
    const sinceMs = Date.now() - 30_000;
    const old = new Set();
    assert.deepEqual(downloads.since(dir, sinceMs, old), []);
    assert.equal(old.size, 50, 'the 50 old files are remembered as old');
    assert.equal(reads(), 1);
    downloads.since(dir, sinceMs, old);
    downloads.since(dir, sinceMs, old);
    assert.equal(reads(), 1, 'two more polls of an unchanged folder read none of the old files again');

    pause(40);
    fs.writeFileSync(path.join(dir, 'a.zip.crdownload'), 'par');
    let got = downloads.since(dir, sinceMs, old);
    assert.deepEqual(got.map((e) => [e.fileName, e.state, e.sizeBytes]), [['a.zip', 'in_progress', 3]]);
    const afterCreate = reads();
    fs.appendFileSync(path.join(dir, 'a.zip.crdownload'), 'tial-more');
    got = downloads.since(dir, sinceMs, old);
    assert.deepEqual(got.map((e) => [e.fileName, e.state, e.sizeBytes]), [['a.zip', 'in_progress', 12]], 'a growing file is read every poll');
    assert.equal(reads(), afterCreate, 'growth does not change the folder, so the old files are still skipped');
    pause(40);
    fs.renameSync(path.join(dir, 'a.zip.crdownload'), path.join(dir, 'a.zip'));
    got = downloads.since(dir, sinceMs, old);
    assert.deepEqual(got.map((e) => [e.fileName, e.state, e.sizeBytes]), [['a.zip', 'complete', 12]], 'a renamed file is a new name and is read');

    // A name that left the folder is forgotten, so a new file reusing it is looked at.
    pause(40);
    fs.rmSync(path.join(dir, 'old-0.bin'));
    downloads.since(dir, sinceMs, old);
    assert.equal(old.has('old-0.bin'), false);
    assert.equal(old.size, 49);
    // Without the set the result is the same as with it.
    assert.deepEqual(downloads.since(dir, sinceMs), downloads.since(dir, sinceMs, old));
  } finally {
    restore();
  }
});

test('a new file renamed over a name the wait had skipped as old is a download (perf 3a)', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'report.pdf'), 'old');
  // Only the 3-byte original looks old; whatever replaces it has a fresh birth time.
  const { restore } = patchStat((name, st) => name === 'report.pdf' && st.size === 3);
  try {
    const sinceMs = Date.now() - 30_000;
    const old = new Set();
    assert.deepEqual(downloads.since(dir, sinceMs, old), []);
    assert.ok(old.has('report.pdf'), 'the old file is skipped from now on');
    pause(40);
    fs.writeFileSync(path.join(dir, 'report.pdf.crdownload'), 'the new content of the report');
    fs.renameSync(path.join(dir, 'report.pdf.crdownload'), path.join(dir, 'report.pdf'));
    const got = downloads.since(dir, sinceMs, old);
    assert.deepEqual(got.map((e) => [e.fileName, e.state, e.sizeBytes]), [['report.pdf', 'complete', 29]]);
  } finally {
    restore();
  }
});

test('a file with no birth time is read on every poll, never skipped (perf 3a)', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'old-1.bin'), 'x');
  const { statted, restore } = patchStat((name) => name.startsWith('old-'), () => true);
  try {
    const old = new Set();
    downloads.since(dir, Date.now() - 30_000, old);
    downloads.since(dir, Date.now() - 30_000, old);
    assert.equal(old.size, 0);
    assert.equal(statted.get('old-1.bin'), 2);
  } finally {
    restore();
  }
});

test('macOS detects a partial download before any watcher notification', () => {
  const dir = freshDir();
  let watched = false;
  const watcher = downloads.createArrivalWatcher(dir, {
    platform: 'darwin',
    watch: () => { watched = true; },
  });
  assert.equal(watcher, null);
  assert.equal(watched, false);
  fs.writeFileSync(path.join(dir, 'old.pdf'), 'existing');
  const before = downloads.names(dir);
  fs.writeFileSync(path.join(dir, 'invoice.pdf.crdownload'), 'partial');
  assert.deepEqual(downloads.arrived(before, dir).map(d => [d.fileName, d.state]), [['invoice.pdf', 'in_progress']]);
});

test('through the MCP server: a click that downloads says so, and browser_downloads lists and waits', async () => {
  const dir = freshDir();
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  const s = await startStdioStack({
    sandbox,
    home,
    env: { BROWSERZAP_DOWNLOAD_DIR: dir },
    onAction: (msg, reply) => {
      if (msg.action === 'click') {
        // The page's "Download invoice" button: Chrome starts writing the file during the click.
        fs.writeFileSync(path.join(dir, 'invoice-7.pdf.crdownload'), 'partial');
        setTimeout(() => fs.renameSync(path.join(dir, 'invoice-7.pdf.crdownload'), path.join(dir, 'invoice-7.pdf')), 400);
      }
      reply({ success: true, data: { summary: 'Clicked button "Download invoice".', evidence: { verified: true } }, pageState: { url: 'https://shop.example/orders', title: 'Orders' } });
    },
  });
  try {
    const none = await s.call('browser_downloads');
    assert.equal(none.envelope.ok, true);
    assert.deepEqual(none.envelope.downloads, []);
    assert.equal(none.envelope.folder, dir);

    const click = await s.call('element_click', { target: { role: 'button', name: 'Download invoice' } });
    assert.equal(click.envelope.ok, true);
    assert.match(click.envelope.summary, /It started a download: invoice-7\.pdf \(still downloading\)\./);
    assert.equal(click.envelope.evidence.downloads[0].state, 'in_progress');
    assert.match(click.envelope.nextAction, /browser_downloads with waitForMs/);

    const waited = await s.call('browser_downloads', { waitForMs: 5000 });
    assert.equal(waited.envelope.ok, true);
    assert.deepEqual(waited.envelope.downloads.map((d) => [d.fileName, d.state]), [['invoice-7.pdf', 'complete']]);
    assert.equal(waited.envelope.downloads[0].path, path.join(dir, 'invoice-7.pdf'));
    assert.match(waited.envelope.summary, /1 download\(s\), all complete: invoice-7\.pdf/);

    const bad = await s.call('browser_downloads', { since: 'yesterday-ish' });
    assert.equal(bad.envelope.error.code, 'INVALID_ARGUMENT');
  } finally {
    await s.stop();
  }
});

test('Chrome\'s "Ask where to save each file" setting is read from the profile Chrome used last', () => {
  const files = {
    [path.join('UD', 'Local State')]: JSON.stringify({ profile: { last_used: 'Profile 1' } }),
    [path.join('UD', 'Profile 1', 'Preferences')]: JSON.stringify({ download: { prompt_for_download: true } }),
    [path.join('UD', 'Default', 'Preferences')]: JSON.stringify({ download: { prompt_for_download: false } }),
  };
  const readFile = (f) => {
    if (!(f in files)) throw new Error('ENOENT');
    return files[f];
  };
  assert.equal(downloads.asksWhereToSave({ dataDir: 'UD', readFile }), true);
  assert.equal(downloads.asksWhereToSave({ dataDir: 'UD', profileDir: 'Default', readFile }), false);
  assert.equal(downloads.asksWhereToSave({ dataDir: 'missing', readFile }), null, 'unknown, never a guess');
  assert.match(downloads.ASK_HINT, /chrome:\/\/settings\/downloads/);
});

// ─── The Windows Downloads lookup runs in the background, off the first call's path (0.9.3) ───
// bridge-server/downloads.js `prewarmDownloadDir`, written from the contract, not from the code: the `reg query` runs
// asynchronously at start-up, so the first `downloadDir()` (no options) does not run a synchronous one; `downloadDir(options)`
// never uses the prewarmed value; a failed or timed-out lookup falls back to what it did before; bridge-server/mcp-server.js
// starts the lookup (so `browserzap run`, which spawns it directly, gets it too).
//
// Every test loads a FRESH copy of downloads.js (the prewarmed value is module state) and, where the point is "no
// synchronous reg query", wraps child_process.spawnSync before that load so the call is counted, not inferred. The
// fresh copies never replace the `downloads` instance above that the other tests in this file use.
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

test('B1: the lookup is the documented one: the system reg.exe by its full path (or BROWSERZAP_REG_BIN) query of the Downloads GUID, hidden window, bounded by a timeout', () => withEnv(() => {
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
  // No bare `reg` (S-1, 0.9.3): the system one, by full path, so a reg.exe in the working directory is never run.
  assert.equal(plain, 'C:\\Windows\\System32\\reg.exe');

  let rooted;
  mod.prewarmDownloadDir({ platform: 'win32', env: { SystemRoot: 'D:\\Win' }, execFileFn: (cmd) => { rooted = cmd; } });
  assert.equal(rooted, 'D:\\Win\\System32\\reg.exe');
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

/**
 * The lines of `source` that are real top-level code: not inside a block comment, not a line comment, not indented (so not in
 * a function, an if or a callback). A line-based reading, enough to tell a statement from a mention in a comment.
 */
function topLevelLines(source) {
  const out = [];
  let inBlock = false;
  source.split(/\r?\n/).forEach((line, n) => {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false;
      return;
    }
    if (trimmed.startsWith('/*')) {
      inBlock = !trimmed.includes('*/');
      return;
    }
    if (/^\S/.test(line) && !trimmed.startsWith('//')) out.push({ n, text: line });
  });
  return out;
}

const CALL = /^downloads\.prewarmDownloadDir\(\);/;

test('B1 (b2): mcp-server.js, which `browserzap run` starts directly, calls prewarmDownloadDir() at module top level, right after requiring downloads; index.js no longer does', () => {
  const bridgeDir = path.dirname(MODULE);
  const mcp = topLevelLines(fs.readFileSync(path.join(bridgeDir, 'mcp-server.js'), 'utf8'));
  const requireAt = mcp.findIndex((l) => /^const downloads = require\('\.\/downloads'\);/.test(l.text));
  assert.ok(requireAt >= 0, "mcp-server.js requires './downloads' as `downloads` at top level");
  const calls = mcp.filter((l) => CALL.test(l.text));
  assert.equal(calls.length, 1, 'exactly one real, top-level (unindented, uncommented) call');
  assert.ok(calls[0].n > mcp[requireAt].n, 'after the require');
  // Not nested in dead code after the declarations: it runs before the first function declaration is even reached.
  const firstFunction = mcp.find((l) => /^(async )?function\b/.test(l.text));
  assert.ok(firstFunction && calls[0].n < firstFunction.n, 'before the first function declaration, so it runs at load, not from a handler');
  assert.ok(calls[0].n - mcp[requireAt].n <= 4, 'close to the require (nothing in between that could throw or return first)');

  // index.js is only a launcher for the MCP server (and the CLI subcommands): it must not start the lookup itself, or a
  // run through cli-run.js (which spawns mcp-server.js directly) would be the one path without it, and index.js would do it twice.
  const index = fs.readFileSync(path.join(bridgeDir, 'index.js'), 'utf8');
  assert.doesNotMatch(index, /prewarmDownloadDir/, 'index.js does not mention prewarmDownloadDir at all');
  // And cli-run.js starts mcp-server.js directly, which is why the call has to live there.
  assert.match(fs.readFileSync(path.join(bridgeDir, 'cli-run.js'), 'utf8'), /spawn\(process\.execPath, \[path\.join\(__dirname, 'mcp-server\.js'\)\]/);
});

test('B1 (b2): the call is really made when the MCP server module loads, by either entry point (win32: one background reg query each), on a private bridge port, without touching port 9334 or starting a bridge that would outlive it', { skip: !WIN && 'the lookup only exists on Windows' }, async () => {
  const { createBridgeServer, DEFAULT_PORT } = require('../bridge-server/server.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-prewarm-'));
  const log = path.join(home, 'execfile.log');
  const spawnLog = path.join(home, 'spawn.log');
  const connectLog = path.join(home, 'connect.log');
  const preload = path.join(home, 'preload.cjs');
  // The test's own bridge on a port the OS picked, and a pairing secret in the throwaway home: the children find a bridge
  // already listening there, so ensureBridge never spawns a detached one, and nothing refers to the default port.
  const secret = 'e'.repeat(64);
  fs.writeFileSync(path.join(home, 'bridge-secret'), secret, { mode: 0o600 });
  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  const { port } = await bridge.ready;
  assert.notEqual(port, DEFAULT_PORT, 'the private port is not the default one');
  // Records every execFile of a registry query, every spawn (a detached bridge would be a spawn of server.js) and every
  // socket connect, then lets the process end after a few seconds.
  fs.writeFileSync(preload, `
const cp = require('child_process');
const net = require('net');
const fs = require('fs');
const realExecFile = cp.execFile;
cp.execFile = function (file, args, ...rest) {
  if (Array.isArray(args) && args[0] === 'query') fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ file, args }) + '\\n');
  return realExecFile.call(this, file, args, ...rest);
};
const realSpawn = cp.spawn;
cp.spawn = function (file, args, ...rest) {
  fs.appendFileSync(${JSON.stringify(spawnLog)}, JSON.stringify({ file, args }) + '\\n');
  return realSpawn.call(this, file, args, ...rest);
};
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = args[0];
  const port = typeof first === 'object' && first !== null ? first.port : (typeof first === 'number' ? first : null);
  fs.appendFileSync(${JSON.stringify(connectLog)}, JSON.stringify({ port: port ?? null, path: typeof first === 'object' && first ? first.path ?? null : null }) + '\\n');
  return realConnect.apply(this, args);
};
setTimeout(() => process.exit(0), 4000).unref();
`);
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  /**
   * Runs one entry point. Its stdin stays open until the registry query has been seen and the bridge check (which runs at
   * load, right after it) has had time to act; with stdin closed at once the server exits within milliseconds, before
   * ensureBridge could spawn anything, and the isolation checks below would prove nothing.
   */
  const runEntry = async (entry) => {
    const env = {
      ...process.env,
      BROWSERZAP_HOME: home,
      BROWSERZAP_BRIDGE_PORT: String(port),
      BROWSERZAP_AUTO_LAUNCH: '0',
      BROWSERZAP_REG_BIN: path.join(home, 'no-such-reg'),
    };
    delete env.BRIDGE_PORT;
    delete env.BROWSERZAP_DOWNLOAD_DIR;
    delete env.BROWSERZAP_TRACE;
    const child = childProcess.spawn(process.execPath, ['-r', preload, path.join(path.dirname(MODULE), entry)], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    child.stdin.on('error', () => {});
    try {
      for (const end = Date.now() + 5000; Date.now() < end && lines(log).length === 0;) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 700));
    } finally {
      child.stdin.end();
    }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
    if (child.exitCode === null) child.kill();
    await exited;
  };
  try {
    for (const entry of ['mcp-server.js', 'index.js']) {
      for (const file of [log, spawnLog, connectLog]) fs.rmSync(file, { force: true });
      await runEntry(entry);
      const queries = lines(log);
      assert.equal(queries.length, 1, `${entry}: exactly one background registry query at load (got ${queries.length})`);
      const call = queries[0];
      assert.deepEqual(call.args.slice(0, 1), ['query']);
      assert.ok(call.args.some((a) => /User Shell Folders/.test(a)), 'it asks for the User Shell Folders key');

      // Isolation: the child talked to the test's bridge and to nothing else, and started nothing.
      const spawned = lines(spawnLog).filter((s) => JSON.stringify(s).includes('server.js'));
      assert.deepEqual(spawned, [], `${entry}: no bridge was spawned (a bridge was found on the private port)`);
      const connects = lines(connectLog).filter((c) => c.port !== null);
      assert.ok(connects.length > 0, `${entry}: it did connect to the private bridge (the check below is not vacuous)`);
      assert.ok(connects.every((c) => c.port === port), `${entry}: every connection went to the private port ${port}, got ${JSON.stringify(connects)}`);
      assert.ok(!connects.some((c) => c.port === DEFAULT_PORT), `${entry}: it never connected to the default port ${DEFAULT_PORT}`);
    }
  } finally {
    bridge.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
