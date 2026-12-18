/**
 * Find across profiles (bridge-server/profile-find.js): what may be searched, which addresses are never opened,
 * where the answers point, the per-session limit and the remembered site → profile hints.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pf = require('../bridge-server/profile-find.js');

const work = { id: 'w', label: 'work' };
const home = { id: 'h', label: 'private' };
const r = (profile, extra) => ({ profile, ok: true, classification: 'signedIn', ...extra });

test('find: 3–100 characters, spacing collapsed; absent is no find', () => {
  assert.deepEqual(pf.checkFind(undefined), { ok: true, find: null });
  assert.deepEqual(pf.checkFind('  my   project '), { ok: true, find: 'my project' });
  assert.equal(pf.checkFind('ab').ok, false);
  assert.equal(pf.checkFind('x'.repeat(101)).ok, false);
  assert.equal(pf.checkFind(42).ok, false);
});

test('addresses whose opening acts, or spends a code, are never opened in another profile', () => {
  for (const url of [
    'https://example.com/logout', 'https://example.com/account/sign-out', 'https://example.com/unsubscribe?u=1',
    'https://example.com/email/verify', 'https://example.com/confirm/abc', 'https://example.com/magic-link',
    'https://example.com/cb?code=abc', 'https://example.com/?access_token=x', 'https://example.com/?api_token=x',
    'https://user:pw@example.com/', 'ftp://example.com/', 'not a url',
  ]) assert.ok(pf.probeUrlRisk(url), url);
  for (const url of [
    'https://dash.cloudflare.com/', 'https://dash.cloudflare.com/abc123/workers-and-pages',
    'https://github.com/org/repo/issues?state=open', 'https://console.cloud.google.com/home/dashboard?project=xyz',
    'https://app.example.com/settings/profile',
  ]) assert.equal(pf.probeUrlRisk(url), null, url);
});

test('one exact match is chosen; two ask the person; partial matches never choose', () => {
  assert.deepEqual(pf.decideFind([r(work, { found: 'exact' }), r(home, { found: 'none' })], { find: 'xyz' }).profile, work);
  const two = pf.decideFind([r(work, { found: 'exact' }), r(home, { found: 'exact' })], { find: 'xyz' });
  assert.equal(two.action, 'ask');
  assert.deepEqual(two.profiles, [work, home]);
  const partial = pf.decideFind([r(work, { found: 'partial' }), r(home, { found: 'none' })], { find: 'xyz' });
  assert.equal(partial.action, 'report');
  assert.match(partial.reason, /longer name contains it in "work"/);
  // An exact match beats partials elsewhere.
  assert.equal(pf.decideFind([r(work, { found: 'partial' }), r(home, { found: 'exact' })], { find: 'xyz' }).profile, home);
});

test('unreadable and signed-out profiles never decide; without find, the one signed-in profile does', () => {
  const unread = { profile: home, ok: false, code: 'TIMEOUT', message: 'slow' };
  assert.equal(pf.decideFind([r(work, { found: 'exact' }), unread], { find: 'xyz' }).profile, work);
  assert.equal(pf.decideFind([unread], { find: 'xyz' }).action, 'report');
  assert.match(pf.decideFind([r(work, { found: 'none' })], { find: 'xyz' }).reason, /not on this page/);
  assert.match(pf.decideFind([r(work, { classification: 'signedOut', found: 'none' })], { find: 'xyz' }).reason, /no profile is signed in/);
  assert.equal(pf.decideFind([r(work), r(home, { classification: 'signedOut' })], { find: null }).profile, work);
  assert.equal(pf.decideFind([r(work), r(home)], { find: null }).action, 'ask');
  // "unknown" (an extension without find support) is never a match.
  assert.equal(pf.decideFind([r(work, { found: 'unknown' })], { find: 'xyz' }).action, 'report');
});

test('a session gets a bounded number of searches in a rolling window', () => {
  let now = 0;
  const limiter = pf.createRateLimiter({ max: 2, windowMs: 1000, now: () => now });
  assert.equal(limiter.take(), null);
  assert.equal(limiter.take(), null);
  assert.equal(limiter.take(), 1000, 'the third waits for the first to age out');
  now = 999;
  assert.equal(limiter.take(), 1);
  now = 1000;
  assert.equal(limiter.take(), null);
});

test('hints: site → profile only (never what was searched), expire, can be forgotten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-hints-'));
  const file = path.join(dir, 'profile-hints.json');
  let now = 1_000;
  const hints = pf.createHintStore({ file, now: () => now, ttlMs: 500 });
  assert.equal(hints.get('https://dash.cloudflare.com'), null);
  hints.remember('https://dash.cloudflare.com', work);
  assert.equal(hints.get('https://dash.cloudflare.com').profileId, 'w');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))['https://dash.cloudflare.com']).sort(), ['at', 'label', 'profileId']);
  now = 1_600;
  assert.equal(hints.get('https://dash.cloudflare.com'), null, 'expired');
  assert.deepEqual(hints.list(), []);
  hints.remember('https://a.example', work);
  hints.forget('https://a.example');
  assert.equal(hints.get('https://a.example'), null);
  hints.remember('https://b.example', home);
  hints.clear();
  assert.equal(fs.existsSync(file), false);
  // A broken file is no hint, not a crash.
  fs.writeFileSync(file, '{not json');
  assert.equal(hints.get('https://b.example'), null);
  assert.equal(hints.get('__proto__'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hints.get reads the file once per lookup (perf 3a)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-hints-'));
  const file = path.join(dir, 'profile-hints.json');
  const hints = pf.createHintStore({ file });
  hints.remember('https://dash.cloudflare.com', work);
  const real = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function patched(target, ...rest) {
    if (String(target) === file) reads += 1;
    return real.call(this, target, ...rest);
  };
  try {
    assert.equal(hints.get('https://dash.cloudflare.com').profileId, 'w');
    assert.equal(reads, 1, 'a hit reads the hints file once');
    assert.equal(hints.get('https://elsewhere.example'), null);
    assert.equal(reads, 2, 'a miss reads it once too');
  } finally {
    fs.readFileSync = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a profile that could not tell is never reported as signed out', () => {
  const unsure = { profile: work, ok: true, classification: 'unknown', found: 'none' };
  assert.match(pf.decideFind([unsure], { find: 'xyz' }).reason, /could not be told whether "work" is signed in/);
  assert.match(pf.decideFind([{ ...unsure, found: undefined }], { find: null }).reason, /could not be told/);
});
