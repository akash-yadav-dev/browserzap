/**
 * BrowserZap — screenshots kept on this device, with retention (docs/AUDIT.md AU-18).
 *
 * A screenshot is an image of the user's own page (mail, banking, admin
 * screens), so it never leaves the machine and is not kept forever:
 *
 *   <config dir>/screenshots/screenshot-<time>-<id>.jpg   (folder 0700, files 0600)
 *
 *   - kept BROWSERZAP_SCREENSHOT_DAYS days (default 7, 0 = deleted when the MCP
 *     server exits) and at most MAX_FILES files; the oldest go first
 *   - pruned when the MCP server starts and after each new screenshot
 *   - the per-session %TEMP%\browserzap-screenshots-* folders that releases up
 *     to 0.3.0 left behind are cleaned with the same retention
 *
 * `node bridge-server/index.js --screenshots` shows the folder and what it holds.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { configDir } = require('./secret');

const DEFAULT_KEEP_DAYS = 7;
const MAX_FILES = 200;
const LEGACY_PREFIX = 'browserzap-screenshots-';
// HAR exports (page_har { save }) live beside the screenshots and share their retention.
const FILE_RE = /^(?:screenshot-\d+-[0-9a-f]{8}\.(?:jpg|png)|har-\d+-[0-9a-f]{8}\.har)$/;

const screenshotDir = () => path.join(configDir(), 'screenshots');

/** Days to keep screenshots: BROWSERZAP_SCREENSHOT_DAYS (0–365), default 7. */
function keepDays() {
  const raw = process.env.BROWSERZAP_SCREENSHOT_DAYS;
  if (raw === undefined || raw === '') return DEFAULT_KEEP_DAYS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 365 ? n : DEFAULT_KEEP_DAYS;
}

function listShots(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => FILE_RE.test(f))
      .map((f) => {
        const file = path.join(dir, f);
        try {
          return { file, mtime: fs.statSync(file).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.mtime - b.mtime);
  } catch {
    return [];
  }
}

function remove(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete screenshots older than the retention, and the oldest beyond MAX_FILES.
 * Never throws. Returns how many files were removed.
 */
function prune({ now = Date.now(), days = keepDays(), legacy = true } = {}) {
  const cutoff = now - days * 86_400_000;
  let removed = 0;
  const shots = listShots(screenshotDir());
  const keep = [];
  for (const shot of shots) {
    if (shot.mtime < cutoff && remove(shot.file)) removed++;
    else keep.push(shot);
  }
  while (keep.length > MAX_FILES) if (remove(keep.shift().file)) removed++;

  if (legacy) {
    let entries = [];
    try {
      entries = fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith(LEGACY_PREFIX));
    } catch { /* no temp listing */ }
    for (const name of entries) {
      const dir = path.join(os.tmpdir(), name);
      for (const shot of listShots(dir)) if (shot.mtime < cutoff && remove(shot.file)) removed++;
      try {
        if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch { /* in use or gone */ }
    }
  }
  return removed;
}

/** Write one screenshot and return its path. */
function save(base64Data, format) {
  const dir = screenshotDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filename = `screenshot-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${format === 'jpeg' ? 'jpg' : 'png'}`;
  const file = path.join(dir, filename);
  fs.writeFileSync(file, Buffer.from(base64Data, 'base64'), { mode: 0o600 });
  // With 0 days the files live until the MCP server exits (pruneOnExit).
  if (keepDays() > 0) prune({ legacy: false });
  return file;
}

/** What the folder holds, for --screenshots and browser_status. */
function summary() {
  const shots = listShots(screenshotDir());
  let bytes = 0;
  for (const s of shots) {
    try {
      bytes += fs.statSync(s.file).size;
    } catch { /* gone */ }
  }
  return { folder: screenshotDir(), files: shots.length, bytes, keepDays: keepDays(), maxFiles: MAX_FILES };
}

/** With BROWSERZAP_SCREENSHOT_DAYS=0, delete every screenshot when the MCP server exits. */
function pruneOnExit() {
  if (keepDays() === 0) prune({ days: 0, now: Date.now() + 1000, legacy: false });
}

module.exports = { save, prune, pruneOnExit, summary, screenshotDir, keepDays, MAX_FILES };
