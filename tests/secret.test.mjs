/**
 * Pairing-secret tests.
 *
 * The secret is the only thing standing between a local process and the user's
 * authenticated browser session, so its generation, storage and comparison all
 * get exercised here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Isolate the whole file from the developer's real secret before anything loads.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-secret-test-'));
process.env.BROWSERZAP_HOME = sandbox;

const secret = require('../bridge-server/secret.js');

test.after(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('creates a secret on first use and reuses it afterwards', () => {
  const first = secret.getOrCreateSecret();
  const second = secret.getOrCreateSecret();

  assert.equal(first, second, 'the secret must be stable across calls');
  assert.equal(first.length, secret.SECRET_BYTES * 2, 'hex encoding of 32 bytes is 64 characters');
  assert.match(first, /^[0-9a-f]{64}$/, 'the secret must be lowercase hex');
});

test('writes the secret to disk outside the repository', () => {
  const file = secret.secretPath();
  assert.ok(file.startsWith(sandbox), `secret must live under BROWSERZAP_HOME, got ${file}`);
  assert.ok(fs.existsSync(file), 'secret file must exist after creation');
});

test('readSecret does not create a file when none exists', () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-secret-empty-'));
  const previous = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = emptyHome;
  try {
    assert.equal(secret.readSecret(), null);
    assert.equal(fs.readdirSync(emptyHome).length, 0, 'reading must have no side effects');
  } finally {
    process.env.BROWSERZAP_HOME = previous;
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test('secretMatches accepts the correct secret and rejects everything else', () => {
  const value = secret.getOrCreateSecret();

  assert.equal(secret.secretMatches(value, value), true);
  assert.equal(secret.secretMatches('', value), false);
  assert.equal(secret.secretMatches(value, ''), false);
  assert.equal(secret.secretMatches(value.slice(0, -1), value), false, 'truncated secret must fail');
  assert.equal(secret.secretMatches(`${value}0`, value), false, 'longer secret must fail');
  assert.equal(secret.secretMatches(value.toUpperCase(), value), false, 'comparison is case-sensitive');
  assert.equal(secret.secretMatches(null, value), false);
  assert.equal(secret.secretMatches(undefined, value), false);
  assert.equal(secret.secretMatches(12345, value), false, 'non-strings must not throw');
});

test('two separate installs generate different secrets', () => {
  const homeA = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-a-'));
  const homeB = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-b-'));
  const previous = process.env.BROWSERZAP_HOME;

  try {
    process.env.BROWSERZAP_HOME = homeA;
    const a = secret.getOrCreateSecret();
    process.env.BROWSERZAP_HOME = homeB;
    const b = secret.getOrCreateSecret();
    assert.notEqual(a, b);
  } finally {
    process.env.BROWSERZAP_HOME = previous;
    fs.rmSync(homeA, { recursive: true, force: true });
    fs.rmSync(homeB, { recursive: true, force: true });
  }
});

test('the secret is never written back when it already exists', () => {
  const file = secret.secretPath();
  const before = fs.readFileSync(file, 'utf8');
  const value = secret.getOrCreateSecret();
  const after = fs.readFileSync(file, 'utf8');
  assert.equal(before, after, 'existing secret file must not be rewritten');
  assert.equal(after.trim(), value);
});

test('a pre-rename "Browsio" folder is moved to "BrowserZap" once, and never over an existing one', async () => {
  const { execFileSync } = await import('node:child_process');
  const secretModule = path.join(import.meta.dirname, '..', 'bridge-server', 'secret.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-legacy-'));
  // A child process, so the real LOCALAPPDATA / XDG_CONFIG_HOME are never touched.
  const run = () => execFileSync(process.execPath, ['-e', `process.stdout.write(require(${JSON.stringify(secretModule)}).readSecret() ?? 'none')`], {
    env: { ...process.env, BROWSERZAP_HOME: '', LOCALAPPDATA: base, XDG_CONFIG_HOME: base },
  }).toString();
  try {
    fs.mkdirSync(path.join(base, 'Browsio'));
    fs.writeFileSync(path.join(base, 'Browsio', 'bridge-secret'), 'legacy-secret');
    assert.equal(run(), 'legacy-secret', 'the existing pairing secret is kept');
    assert.equal(fs.existsSync(path.join(base, 'Browsio')), false);
    assert.equal(fs.readFileSync(path.join(base, 'BrowserZap', 'bridge-secret'), 'utf8'), 'legacy-secret');

    fs.mkdirSync(path.join(base, 'Browsio'));
    fs.writeFileSync(path.join(base, 'Browsio', 'bridge-secret'), 'older');
    assert.equal(run(), 'legacy-secret', 'an existing BrowserZap folder wins');
    assert.equal(fs.existsSync(path.join(base, 'Browsio', 'bridge-secret')), true, 'and the old one is left alone');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
