/**
 * BrowserZap — what the browser downloaded during a session (ROADMAP 0.5.4).
 *
 * Chrome writes downloads to the user's Downloads folder, first as
 * `<name>.crdownload` (or `Unconfirmed <n>.crdownload`), then renamed to the
 * final name. The MCP server watches that folder, so a click that starts a
 * download can say so and `browser_downloads` can list and wait for files —
 * with no new extension permission (a `downloads` permission would mean a new
 * Chrome Web Store review).
 *
 *   - Folder: BROWSERZAP_DOWNLOAD_DIR, else the Windows "Downloads" known
 *     folder (User Shell Folders), else ~/Downloads.
 *   - Only files that arrived after a given time are reported: names, sizes,
 *     paths and state. File contents are never read.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFile } = require('child_process');
const { regExecutable } = require('./system-bin');

const DOWNLOADS_GUID = '{374DE290-123F-4565-9164-39C4925E467B}';
const SHELL_FOLDERS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
const PARTIAL_RE = /\.(crdownload|part|download|tmp)$/i;
const POLL_MS = 250;
const MAX_WAIT_MS = 120_000;
const MAX_LISTED = 50;

function defaultRun(argv) {
  const result = spawnSync(regExecutable(), argv, { encoding: 'utf8', windowsHide: true });
  return { status: result.status ?? 1, stdout: result.stdout ?? '' };
}

/** Expand %VAR% the way Windows does for REG_EXPAND_SZ values. */
function expandWindowsVars(value, env) {
  return value.replace(/%([^%]+)%/g, (whole, name) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? env[key] : whole;
  });
}

/** The Downloads folder out of `reg query` output, or null. */
function folderFromRegistry(stdout, env) {
  const match = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout ?? '');
  if (!match) return null;
  const dir = expandWindowsVars(match[1], env);
  return /%/.test(dir) ? null : dir;
}

/** The Windows Downloads folder as `prewarmDownloadDir` found it, or null while it has not (or could not). */
let prewarmed = null;

/**
 * Look the Windows Downloads folder up in the background (perf wave 2, B1). Without it the first click or Enter of an MCP
 * server ran `reg query` synchronously on the call's own path: about 0.65 s measured, with the event loop blocked.
 * Called once when the MCP server starts; a call that arrives before the answer does the same lookup as before, so this
 * can only make the first call faster.
 */
function prewarmDownloadDir({ env = process.env, platform = process.platform, execFileFn = execFile } = {}) {
  if (platform !== 'win32' || env.BROWSERZAP_DOWNLOAD_DIR) return;
  try {
    execFileFn(regExecutable(env, platform), ['query', SHELL_FOLDERS, '/v', DOWNLOADS_GUID],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 }, (error, stdout) => {
        if (error) return;
        const dir = folderFromRegistry(stdout, env);
        if (dir) prewarmed = dir;
      });
  } catch {
    // The synchronous lookup in downloadDir() still works.
  }
}

/** Where the browser saves downloads. */
function downloadDir(options) {
  const { env = process.env, platform = process.platform, home = os.homedir(), run = defaultRun } = options ?? {};
  if (env.BROWSERZAP_DOWNLOAD_DIR) return path.resolve(env.BROWSERZAP_DOWNLOAD_DIR);
  // Only the real lookup (no options) may use the background answer; a test or caller that injects its own never does.
  if (options === undefined && prewarmed) return prewarmed;
  if (platform === 'win32') {
    const result = run(['query', SHELL_FOLDERS, '/v', DOWNLOADS_GUID]);
    const dir = result.status === 0 ? folderFromRegistry(result.stdout, env) : null;
    if (dir) return dir;
  }
  return path.join(home, 'Downloads');
}

/** name → { size, mtimeMs } for the folder's files (top level only). Never throws. */
function snapshot(dir) {
  const out = new Map();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) out.set(name, { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs });
    } catch { /* gone meanwhile */ }
  }
  return out;
}

function finalName(name) {
  return name.replace(PARTIAL_RE, '');
}

/** The folder's file names: one directory read, cheap enough to take before every click. Never throws. */
function names(dir) {
  try {
    return new Set(fs.readdirSync(dir));
  } catch {
    return new Set();
  }
}

/** Downloads that appeared since `before` (a Set from names()): only the new names are looked at. */
function arrived(before, dir) {
  const entries = [];
  for (const name of names(dir)) {
    if (before.has(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (st.isFile()) entries.push(entry(dir, name, { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs }));
    } catch { /* gone meanwhile (a .crdownload renamed) */ }
  }
  return collapse(entries);
}

/** Names a watcher remembers; a Downloads folder churning faster than this between two calls loses the oldest. */
const MAX_WATCHED_NAMES = 500;

/**
 * Downloads without reading the folder on every click (F17): one `fs.watch` on the folder, started on the first
 * click, keeps the names created or renamed and when. After a call, only those names are looked at, so a Downloads
 * folder with thousands of files costs nothing per click. Returns null when the folder cannot be watched (missing,
 * a network drive, a platform without it); the caller then reads the folder before and after, as before.
 *
 * `arrivedSince(ms)` follows `arrived`: files that appeared during the call, partial ones collapsed into their final
 * name. A name touched but born before the call (an old file rewritten) is not a download, like `since`.
 */
function createArrivalWatcher(dir, { watch = fs.watch, now = Date.now, platform = process.platform } = {}) {
  // macOS can batch notifications past the click reply. Use the caller's
  // before/after name snapshots so even an immediate reply sees a new file.
  if (platform === 'darwin') return null;
  /** name → when it was last created or renamed. Insertion order is age order (re-set on every event). */
  const seen = new Map();
  let healthy = true;
  let watcher;
  try {
    watcher = watch(dir, { persistent: false }, (event, name) => {
      if (event !== 'rename' || typeof name !== 'string' || !name) return;
      seen.delete(name);
      seen.set(name, now());
      if (seen.size > MAX_WATCHED_NAMES) seen.delete(seen.keys().next().value);
    });
  } catch {
    return null;
  }
  watcher.on('error', () => {
    healthy = false;
    try { watcher.close(); } catch { /* already closed */ }
  });
  return {
    healthy: () => healthy,
    arrivedSince(sinceMs) {
      const entries = [];
      for (const [name, at] of seen) {
        if (at < sinceMs) continue;
        try {
          const st = fs.statSync(path.join(dir, name));
          const born = st.birthtimeMs || st.mtimeMs;
          if (st.isFile() && born + 1000 >= sinceMs) entries.push(entry(dir, name, { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: born }));
        } catch { /* gone meanwhile (a .crdownload renamed) */ }
      }
      return collapse(entries);
    },
    close() {
      healthy = false;
      try { watcher.close(); } catch { /* already closed */ }
    },
  };
}

function entry(dir, name, info) {
  const partial = PARTIAL_RE.test(name);
  return {
    fileName: partial ? (/^Unconfirmed \d+\./i.test(name) ? null : finalName(name)) : name,
    path: path.join(dir, name),
    sizeBytes: info.size,
    state: partial ? 'in_progress' : 'complete',
    at: new Date(info.birthtimeMs || info.mtimeMs).toISOString(),
  };
}

/** A finished file replaces its own partial entry. */
function collapse(entries) {
  const done = new Set(entries.filter((e) => e.state === 'complete').map((e) => e.fileName));
  return entries
    .filter((e) => e.state === 'complete' || !e.fileName || !done.has(e.fileName))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The folder's modification stamp each `old` set was last checked against (see `since`). */
const oldStamps = new WeakMap();

/**
 * Downloads that arrived at or after `sinceMs` (new files only; touched old files are not downloads).
 *
 * `old` is optional: a Set the caller keeps between polls of the same wait. A file whose birth time is known and
 * before `sinceMs` is kept there and later polls skip its stat. A name that is new, renamed (a finished .crdownload)
 * or still growing is not in the set and is read every poll, so growth and renames are seen as before. A name that left
 * the folder is dropped from the set. The set is emptied whenever the folder itself changed (a file created, renamed or
 * deleted; file growth does not change it): a new file renamed over an old name keeps the name but not the birth time,
 * and without this it would be skipped for the rest of the wait. A quiet folder costs one stat per poll.
 */
function since(dir, sinceMs, old) {
  const entries = [];
  if (old) {
    // Read before the listing, so a change after this point shows up as a different stamp at the next poll.
    let stamp = null;
    try { const d = fs.statSync(dir); stamp = `${d.mtimeMs}:${d.ctimeMs}`; } catch { /* unreadable: nothing is trusted */ }
    if (stamp === null || oldStamps.get(old) !== stamp) old.clear();
    oldStamps.set(old, stamp);
  }
  let listed = [];
  try { listed = fs.readdirSync(dir); } catch { return entries; }
  if (old && old.size) {
    const present = new Set(listed);
    for (const name of old) if (!present.has(name)) old.delete(name);
  }
  for (const name of listed) {
    if (old && old.has(name)) continue;
    try {
      const st = fs.statSync(path.join(dir, name));
      if (!st.isFile()) continue;
      const birth = st.birthtimeMs || 0;
      // A rename keeps the birth time of the .crdownload, which is after sinceMs.
      if ((birth || st.mtimeMs) + 1000 < sinceMs) {
        if (old && birth > 0) old.add(name);
        continue;
      }
      entries.push(entry(dir, name, { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: birth || st.mtimeMs }));
    } catch { /* gone meanwhile */ }
  }
  return collapse(entries).slice(-MAX_LISTED);
}

/**
 * Wait (bounded poll) until no download that arrived since `sinceMs` is still
 * in progress and at least one exists, or `waitMs` passes. Returns the entries
 * and whether it timed out.
 */
async function waitFor(dir, sinceMs, waitMs, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const deadline = now() + Math.min(Math.max(waitMs, 0), MAX_WAIT_MS);
  const old = new Set();
  let entries = since(dir, sinceMs, old);
  while (now() < deadline && (entries.length === 0 || entries.some((e) => e.state === 'in_progress'))) {
    await sleep(POLL_MS);
    entries = since(dir, sinceMs, old);
  }
  const settled = entries.length > 0 && entries.every((e) => e.state === 'complete');
  return { entries, timedOut: !settled && waitMs > 0 };
}

/**
 * Whether Chrome asks where to save each download (Settings → Downloads), which
 * opens a "Save as" dialog BrowserZap cannot answer. Read from the Preferences of
 * the profile Chrome used last (Local State), or the one named. Null when unknown.
 */
let asksCache = { file: '', mtimeMs: -1, ctimeMs: -1, size: -1, ino: -1, value: null };

function asksWhereToSave({ dataDir, profileDir = null, readFile } = {}) {
  if (!dataDir) return null;
  const read = readFile ?? ((f) => fs.readFileSync(f, 'utf8'));
  try {
    let dir = profileDir;
    if (!dir) {
      const state = JSON.parse(read(path.join(dataDir, 'Local State')));
      dir = state?.profile?.last_used || 'Default';
    }
    const prefsPath = path.join(dataDir, dir, 'Preferences');
    // Cache the parsed Preferences result by stat fingerprint when reading from disk (Chrome Preferences can be several MB).
    if (!readFile) {
      const st = fs.statSync(prefsPath);
      if (asksCache.file === prefsPath && asksCache.mtimeMs === st.mtimeMs && asksCache.ctimeMs === st.ctimeMs
        && asksCache.size === st.size && asksCache.ino === st.ino) {
        return asksCache.value;
      }
      const prefs = JSON.parse(read(prefsPath));
      const value = prefs?.download?.prompt_for_download === true;
      asksCache = { file: prefsPath, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, value };
      return value;
    }
    const prefs = JSON.parse(read(prefsPath));
    return prefs?.download?.prompt_for_download === true;
  } catch {
    return null;
  }
}

const ASK_HINT = 'Chrome is set to ask where to save each download, so every download opens a "Save as" dialog that ' +
  'BrowserZap cannot answer. Turn off "Ask where to save each file before downloading" in chrome://settings/downloads.';

function describe(e) {
  const kb = e.sizeBytes < 1024 ? `${e.sizeBytes} B` : e.sizeBytes < 1048576 ? `${Math.round(e.sizeBytes / 1024)} KB` : `${(e.sizeBytes / 1048576).toFixed(1)} MB`;
  return `${e.fileName ?? 'a file'} (${e.state === 'complete' ? kb : 'still downloading'})`;
}

module.exports = {
  asksWhereToSave, ASK_HINT, downloadDir, prewarmDownloadDir, snapshot, names, arrived, createArrivalWatcher, since, waitFor, describe, finalName,
  expandWindowsVars, PARTIAL_RE,
};
