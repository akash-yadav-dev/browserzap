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
