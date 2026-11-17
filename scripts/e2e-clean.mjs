/**
 * Reclaim what stopped E2E runs left behind.
 *
 * Measured 2026-11-17: 40 leftover `browserzap-e2e-*` temp folders holding 6,962 files and 246.6 MB on disk, and the
 * harness's own cleanup log recorded 88 runs that all failed to remove their temp dir — Windows keeps handles open on
 * a just-killed Chromium's profile, so `fs.rmSync` loses the race every time.
 *
 * What this does NOT do: it never touches a running stack's folder, never matches on a process name, and never closes a
 * process. Only directories older than an hour (so a live run is impossible) are removed, and only under the OS temp
 * directory with the harness's own prefix.
 *
 *   node scripts/e2e-clean.mjs           report what would be removed, change nothing
 *   node scripts/e2e-clean.mjs --yes     remove it
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'browserzap-e2e-';
/** A stack lives for minutes, not hours: anything older is from a run that is over. */
const MIN_AGE_MS = 60 * 60 * 1000;

/** Folders the harness left behind, with age and size. Never touches a fresh one. */
export function findLeftovers({ tmp = os.tmpdir(), now = Date.now(), minAgeMs = MIN_AGE_MS } = {}) {
  const found = [];
  let entries = [];
  try { entries = fs.readdirSync(tmp, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
    const dir = path.join(tmp, entry.name);
    let stat = null;
    try { stat = fs.statSync(dir); } catch { continue; }
    const ageMs = now - stat.mtimeMs;
    let files = 0;
    let bytes = 0;
    const walk = (at) => {
      let list = [];
      try { list = fs.readdirSync(at, { withFileTypes: true }); } catch { return; }
      for (const item of list) {
        const full = path.join(at, item.name);
        try {
          if (item.isDirectory()) walk(full);
          else { files += 1; bytes += fs.statSync(full).size; }
        } catch { /* a handle we cannot read is still counted as present */ }
      }
    };
    walk(dir);
    found.push({ dir, ageMs, files, bytes, reapable: ageMs >= minAgeMs });
  }
  return found.sort((a, b) => b.bytes - a.bytes);
}

/** Remove the reapable leftovers. Returns what was removed and what survived (and why). */
export function reapLeftovers(leftovers) {
  const removed = [];
  const kept = [];
  for (const item of leftovers) {
    if (!item.reapable) { kept.push({ ...item, reason: 'younger than an hour — probably a live run' }); continue; }
    // maxRetries/longer delay: the reason the harness fails is a handle still open; a moment later it is released.
    try {
      fs.rmSync(item.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      removed.push(item);
    } catch (err) {
      kept.push({ ...item, reason: err?.code ?? 'unreadable' });
    }
  }
  return { removed, kept };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const yes = process.argv.includes('--yes');
  const leftovers = findLeftovers();
  const bytes = leftovers.reduce((a, item) => a + item.bytes, 0);
  const files = leftovers.reduce((a, item) => a + item.files, 0);
  process.stdout.write(`[e2e-clean] ${leftovers.length} leftover folder(s), ${files} file(s), ${(bytes / 1048576).toFixed(1)} MB\n`);
  for (const item of leftovers.slice(0, 10)) {
    process.stdout.write(`  ${item.reapable ? 'reap' : 'keep'}  ${(item.bytes / 1048576).toFixed(1).padStart(6)} MB  ` +
      `${Math.round(item.ageMs / 60000)} min old  ${path.basename(item.dir)}\n`);
  }
  if (leftovers.length > 10) process.stdout.write(`  … and ${leftovers.length - 10} more\n`);

  if (!yes) {
    process.stdout.write('[e2e-clean] nothing removed (pass --yes to remove the "reap" ones)\n');
    process.exit(0);
  }
  const { removed, kept } = reapLeftovers(leftovers);
  const freed = removed.reduce((a, item) => a + item.bytes, 0);
  process.stdout.write(`[e2e-clean] removed ${removed.length} folder(s), freed ${(freed / 1048576).toFixed(1)} MB\n`);
  for (const item of kept) process.stdout.write(`[e2e-clean] kept ${path.basename(item.dir)}: ${item.reason}\n`);
  process.exit(0);
}
