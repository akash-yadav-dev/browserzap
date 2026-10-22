/**
 * Plan and licence tests (bridge-server/entitlements.js, docs/PRO.md).
 *
 * Tokens are signed here with throwaway keys passed in through `keys`, so the
 * real signing key is never needed and never touched.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-entitlements-test-'));
process.env.BROWSERZAP_HOME = sandbox;
const ent = require('../bridge-server/entitlements.js');

test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const other = crypto.generateKeyPairSync('ed25519');
const keys = new Map([['t1', publicKey.export({ type: 'spki', format: 'pem' })]]);
const DAY = 86400;
const nowS = Math.floor(Date.now() / 1000);

function sign(payload, key = privateKey) {
  const body = `${ent.TOKEN_PREFIX}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${body}.${crypto.sign(null, Buffer.from(body), key).toString('base64url')}`;
}
const pro = (over = {}) => ({ v: 1, kid: 't1', lid: 'lic_t', plan: 'pro', iat: nowS - DAY, exp: nowS + 30 * DAY, ...over });

test('a signed, current licence is valid and grants every Pro feature', () => {
  const token = sign(pro());
  assert.equal(ent.verifyLicense(token, { keys }).status, 'valid');
  const plan = ent.currentPlan({ token, keys });
  assert.equal(plan.plan, 'pro');
  assert.deepEqual(plan.features.sort(), Object.keys(ent.PRO_FEATURES).sort());
  assert.deepEqual(plan.limits, {}, 'no workflow limit with workflow.unlimited');
});

test('after expiry the licence stays usable for the grace period, then falls back to free', () => {
  const inGrace = sign(pro({ exp: nowS - 3 * DAY }));
  const plan = ent.currentPlan({ token: inGrace, keys });
  assert.equal(plan.licenseStatus, 'grace');
  assert.equal(plan.plan, 'pro');
  assert.match(plan.notice, /Renew/);

  const lapsed = sign(pro({ exp: nowS - (ent.GRACE_DAYS + 1) * DAY }));
  const after = ent.currentPlan({ token: lapsed, keys });
  assert.equal(after.licenseStatus, 'expired');
  assert.equal(after.plan, 'free');
  assert.deepEqual(after.features, []);
  assert.equal(after.limits.workflows, ent.FREE_LIMITS.workflows);
});

test('forged, tampered, foreign and malformed tokens are invalid and grant nothing', () => {
  const good = sign(pro());
  const [prefix, body, sig] = good.split('.');
  const tampered = `${prefix}.${Buffer.from(JSON.stringify(pro({ exp: nowS + 9999 * DAY }))).toString('base64url')}.${sig}`;
  const cases = {
    'signed with another key': sign(pro(), other.privateKey),
    'payload changed after signing': tampered,
    'unknown key id': sign(pro({ kid: 'nope' })),
    'unknown plan': sign(pro({ plan: 'enterprise-max' })),
    'non-integer exp': sign(pro({ exp: '2099-01-01' })),
    'wrong version': sign(pro({ v: 2 })),
    'wrong prefix': `other-lic-1.${body}.${sig}`,
    'two parts': `${prefix}.${body}`,
    'garbage payload': `${prefix}.!!!.${sig}`,
    'not a string': 42,
    'huge': 'x'.repeat(5000),
  };
  for (const [what, token] of Object.entries(cases)) {
    assert.equal(ent.verifyLicense(token, { keys }).status, 'invalid', what);
    assert.equal(ent.currentPlan({ token, keys }).plan, 'free', what);
  }
});

test('a licence limited to some features grants only those, and unknown feature names are ignored', () => {
  const token = sign(pro({ features: ['workflow.history', 'workflow.teleport'] }));
  const plan = ent.currentPlan({ token, keys });
  assert.deepEqual(plan.features, ['workflow.history']);
  assert.equal(plan.limits.workflows, ent.FREE_LIMITS.workflows, 'no workflow.unlimited → free limit applies');
  assert.equal(ent.hasFeature('workflow.bulk', { token, keys }), false);
});

test('activation stores only valid tokens, privately, and removal returns to free', () => {
  assert.equal(ent.activateLicense('browserzap-lic-1.bad.bad', { keys }).status, 'invalid');
  assert.equal(fs.existsSync(ent.licensePath()), false, 'an invalid token is never written');

  const token = sign(pro());
  assert.equal(ent.activateLicense(token, { keys }).status, 'valid');
  assert.equal(ent.readLicenseToken(), token);
  if (process.platform !== 'win32') assert.equal(fs.statSync(ent.licensePath()).mode & 0o777, 0o600);
  assert.equal(ent.currentPlan({ keys }).plan, 'pro');

  assert.equal(ent.removeLicense(), true);
  assert.equal(ent.currentPlan({ keys }).plan, 'free');
  assert.equal(ent.removeLicense(), false);
});

test('the shipped public key is a real Ed25519 key', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'bridge-server', 'entitlements.js'), 'utf8');
  const pem = src.match(/'(-----BEGIN PUBLIC KEY-----\\n[^']+)'/)[1].replace(/\\n/g, '\n');
  assert.equal(crypto.createPublicKey(pem).asymmetricKeyType, 'ed25519');
});
