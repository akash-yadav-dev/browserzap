/**
 * Screenshots stay on this device, in the config folder, with retention
 * (bridge-server/screenshots.js, docs/AUDIT.md AU-18).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-screenshots-test-home-'));
process.env.BROWSERZAP_HOME = sandbox;
const shots = require('../bridge-server/screenshots.js');

test.after(() => {
  delete process.env.BROWSERZAP_SCREENSHOT_DAYS;
  fs.rmSync(sandbox, { recursive: true, force: true });
});

const PIXEL = Buffer.from('ffd8ffd9', 'hex').toString('base64');
const age = (file, days) => {
  const t = new Date(Date.now() - days * 86_400_000);
  fs.utimesSync(file, t, t);
};

test('a screenshot is written into the config folder, privately', () => {
  const file = shots.save(PIXEL, 'jpeg');
  assert.equal(path.dirname(file), path.join(sandbox, 'screenshots'));
  assert.match(path.basename(file), /^screenshot-\d+-[0-9a-f]{8}\.jpg$/);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
});

test('screenshots older than the retention are deleted; recent ones stay', () => {
  const old = shots.save(PIXEL, 'jpeg');
  const recent = shots.save(PIXEL, 'png');
  age(old, 8);
  shots.prune();
  assert.equal(fs.existsSync(old), false, 'older than 7 days');
  assert.equal(fs.existsSync(recent), true);

  process.env.BROWSERZAP_SCREENSHOT_DAYS = '30';
  const month = shots.save(PIXEL, 'jpeg');
  age(month, 8);
  shots.prune();
  assert.equal(fs.existsSync(month), true, 'kept with a 30-day retention');
  delete process.env.BROWSERZAP_SCREENSHOT_DAYS;
});

test(`at most ${shots.MAX_FILES} are kept, oldest first`, () => {
  const dir = shots.screenshotDir();
  for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
  const first = shots.save(PIXEL, 'jpeg');
  age(first, 1);
  for (let i = 0; i < shots.MAX_FILES; i++) shots.save(PIXEL, 'jpeg');
  assert.equal(fs.existsSync(first), false);
  assert.equal(shots.summary().files, shots.MAX_FILES);
});

test('the per-session temp folders of earlier releases are cleaned with the same retention', () => {
  const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-screenshots-'));
  const file = path.join(legacy, 'screenshot-1700000000000-abcdef12.jpg');
  fs.writeFileSync(file, 'x');
  age(file, 30);
  shots.prune();
  assert.equal(fs.existsSync(legacy), false, 'old file and the then-empty folder removed');
});

test('with 0 days, screenshots live until the MCP server exits', () => {
  process.env.BROWSERZAP_SCREENSHOT_DAYS = '0';
  const file = shots.save(PIXEL, 'jpeg');
  assert.equal(fs.existsSync(file), true);
  shots.pruneOnExit();
  assert.equal(fs.existsSync(file), false);
  delete process.env.BROWSERZAP_SCREENSHOT_DAYS;
});
