/**
 * The leftover sweep must reclaim what a stopped run leaves, and touch nothing else.
 *
 * Measured 2026-11-17: 40 `browserzap-e2e-*` folders, 6,962 files, 246.6 MB, and 88/88 harness cleanups failed to
 * remove their temp dir on Windows. This pins the sweep's safety, not just its effect: it must never consider a folder
 * that is not the harness's, never remove a young one (that is a live run), and never fail because a handle is briefly
 * open.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findLeftovers, reapLeftovers } from '../scripts/e2e-clean.mjs';

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-sweep-'));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

/** Make a folder with the given age (ms before now) and some content. */
function makeDir(root, name, ageMs, files = 3) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(dir, `f${i}.bin`), 'x'.repeat(100));
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(dir, when, when);
  return dir;
}

test('only the harness folder prefix is considered', () => {
  const box = sandbox();
  try {
    makeDir(box.root, 'browserzap-e2e-old', 2 * 60 * 60 * 1000);
    makeDir(box.root, 'someone-elses-app', 2 * 60 * 60 * 1000);
    // Same prefix but a FILE, not a folder: a stray name must never be treated as a stack's profile dir.
    fs.writeFileSync(path.join(box.root, 'browserzap-e2e-file.txt'), 'not a directory');

    const found = findLeftovers({ tmp: box.root });
    assert.deepEqual(found.map((f) => path.basename(f.dir)), ['browserzap-e2e-old'], 'only our folders, only directories');
  } finally { box.cleanup(); }
});

test('a young folder is kept: it may be a live run', () => {
  const box = sandbox();
  try {
    makeDir(box.root, 'browserzap-e2e-young', 5 * 60 * 1000);
    const [item] = findLeftovers({ tmp: box.root });
    assert.equal(item.reapable, false, 'five minutes old is a live run');
    const { removed, kept } = reapLeftovers([item]);
    assert.equal(removed.length, 0);
    assert.match(kept[0].reason, /live run/);
    assert.equal(fs.existsSync(item.dir), true, 'and it is still on disk');
  } finally { box.cleanup(); }
});

test('an old folder is reaped, with its size reported', () => {
  const box = sandbox();
  try {
    const dir = makeDir(box.root, 'browserzap-e2e-old', 3 * 60 * 60 * 1000, 4);
    const found = findLeftovers({ tmp: box.root });
    assert.equal(found.length, 1);
    assert.equal(found[0].files, 4);
    assert.ok(found[0].bytes > 0);
    assert.equal(found[0].reapable, true);

    const { removed, kept } = reapLeftovers(found);
    assert.equal(removed.length, 1);
    assert.equal(kept.length, 0);
    assert.equal(fs.existsSync(dir), false, 'the folder is gone');
  } finally { box.cleanup(); }
});

test('every folder is accounted for, whatever the OS does', () => {
  const box = sandbox();
  try {
    const dir = makeDir(box.root, 'browserzap-e2e-old', 2 * 60 * 60 * 1000);
    const { removed, kept } = reapLeftovers(findLeftovers({ tmp: box.root }));
    // Either outcome is fine — a handle held by the OS is a fact of life — but the sweep must never throw, must never
    // report a folder twice, and must tell the truth about what is on disk.
    assert.equal(removed.length + kept.length, 1, 'every folder is accounted for either way');
    assert.equal(fs.existsSync(dir), removed.length === 0, 'a folder still on disk is reported as kept, not removed');
  } finally { box.cleanup(); }
});

test('an empty temp directory is a no-op, not an error', () => {
  const box = sandbox();
  try {
    assert.deepEqual(findLeftovers({ tmp: box.root }), []);
    const { removed, kept } = reapLeftovers([]);
    assert.equal(removed.length + kept.length, 0);
  } finally { box.cleanup(); }
});
