/**
 * Device identity, device-bound licences and automatic pairing.
 *
 * The licence half proves that a token bound to one install cannot unlock
 * another; the pairing half proves the trust-on-first-use window closes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-device-test-'));
process.env.BROWSERZAP_HOME = sandbox;

const ent = require('../bridge-server/entitlements.js');
const device = require('../bridge-server/device.js');
const pairing = require('../bridge-server/pairing.js');

test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const keys = new Map([['t1', publicKey.export({ type: 'spki', format: 'pem' })]]);
const DAY = 86400;
const nowS = Math.floor(Date.now() / 1000);

function sign(payload) {
  const body = `${ent.TOKEN_PREFIX}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${body}.${crypto.sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}
const pro = (over = {}) => ({ v: 1, kid: 't1', lid: 'lic_t', plan: 'pro', iat: nowS - DAY, exp: nowS + 30 * DAY, ...over });

// ─── Device identity ─────────────────────────────────────────────────────────

test('the install identity is created automatically and never changes', () => {
  const first = device.getDevice();
  assert.match(first.id, /^[a-f0-9]{32}$/);
  assert.ok(first.createdAt, 'records when it was first seen');
  assert.equal(device.getDevice().id, first.id, 'stable across calls');
  const onDisk = JSON.parse(fs.readFileSync(device.devicePath(), 'utf8'));
  assert.equal(onDisk.id, first.id, 'the file is the source of truth');
});

test('the side panel only ever sees a short device id', () => {
  const { id } = device.getDevice();
  const short = device.shortId(id);
  assert.ok(short.length < id.length);
  assert.ok(!short.includes(id));
  assert.equal(device.shortId('not-an-id'), '');
});

// ─── Device-bound licences ───────────────────────────────────────────────────

test('an unbound licence still unlocks Pro on any install', () => {
  const plan = ent.currentPlan({ token: sign(pro()), keys });
  assert.equal(plan.plan, 'pro');
});

test('a licence bound to this device unlocks Pro', () => {
  const plan = ent.currentPlan({ token: sign(pro({ device: device.getDevice().id })), keys });
  assert.equal(plan.plan, 'pro');
  assert.equal(plan.licenseStatus, 'valid');
});

test('a licence bound to another device falls back to free and says why', () => {
  const elsewhere = 'f'.repeat(32);
  const plan = ent.currentPlan({ token: sign(pro({ device: elsewhere })), keys });
  assert.equal(plan.plan, 'free');
  assert.equal(plan.licenseStatus, 'wrong_device');
  assert.deepEqual(plan.features, []);
  assert.match(plan.reason, /bound to a different device/);
});

// ─── Automatic pairing ───────────────────────────────────────────────────────

test('the first profile pairs; after that a second profile needs --pair', () => {
  pairing.clear();
  assert.equal(pairing.canAutoPair('inst-a'), true, 'fresh install is open');

  pairing.recordPairing('inst-a');
  assert.equal(pairing.canAutoPair('inst-a'), true, 'a paired profile stays paired');
  assert.equal(pairing.canAutoPair('inst-b'), false, 'the door closes for everyone else');

  pairing.openWindow(60_000);
  assert.equal(pairing.canAutoPair('inst-b'), true, '--pair reopens it');
});

test('a pairing window expires on its own', () => {
  pairing.clear();
  pairing.recordPairing('inst-a');
  pairing.openWindow(1);
  assert.equal(pairing.canAutoPair('inst-b', Date.now() + 10_000), false);
});

test('clearing forgets every paired profile', () => {
  pairing.clear();
  pairing.recordPairing('inst-a');
  pairing.clear();
  assert.equal(pairing.canAutoPair('inst-b'), true);
});
