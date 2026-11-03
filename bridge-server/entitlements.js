/**
 * BrowserZap — plan and entitlements (docs/ADR/ADR-006-free-pro-boundary.md).
 *
 * The free core is everything that keeps an agent safe and useful on its own:
 * every browser tool, approvals, handoff, honest errors and workflows.
 * Pro adds workflow history, bulk runs and run reports. Nothing here ever gates a safety check.
 *
 * A licence is a signed token issued by the licence service after payment:
 *
 *   browserzap-lic-1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>
 *   payload: { v: 1, kid, lid, plan: "pro", features?: [...], iat, exp }   (epoch seconds)
 *
 * It is verified offline against the public keys below, so BrowserZap keeps
 * working without network access and the licence service never sees page
 * content. After `exp` the licence stays usable for GRACE_DAYS (renewals can
 * lag, the service can be down), then the install falls back to free. Nothing
 * saved is ever deleted when a plan lapses; Pro-only actions just stop.
 *
 * Storage: <config dir>/license (same directory as the bridge secret).
 * The token is not a secret in the cryptographic sense but it is personal, so
 * it is stored 0600 and never logged.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { getDevice } = require('./device');

const TOKEN_PREFIX = 'browserzap-lic-1';
const LICENSE_FILENAME = 'license';
const GRACE_DAYS = 14;
const DAY_S = 24 * 60 * 60;

/**
 * Limits that apply without a licence. Early access (owner decision 2026-11-03, docs/DECISIONS.md D-0.8-1): no
 * limit on saved workflows; the site promises every shipped feature free. A cap returns only with notice on the site.
 */
const FREE_LIMITS = Object.freeze({});

/** Every Pro feature, with the text shown when it is missing. */
const PRO_FEATURES = Object.freeze({
  'workflow.history': 'keeps every saved version of a workflow and can run or restore an older one',
  'workflow.bulk': 'runs one workflow over many parameter sets in a single call',
  'workflow.reports': 'keeps a local report of every workflow run',
  'workflow.unlimited': 'saves any number of workflows',
});

const PLAN_FEATURES = Object.freeze({
  free: [],
  pro: Object.keys(PRO_FEATURES),
});

/**
 * Trusted licence-signing public keys, by key id. The matching private keys
 * live only with the licence issuer (see docs/PRO.md → "Signing keys"); add a
 * new kid here to rotate, and keep the old one until its licences expire.
 */
const TRUSTED_KEYS = new Map([
  ['k1', '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtrrljnmKlzX6KHASLztyfpATUdeA9Y/k5I6V8FHxDaQ=\n-----END PUBLIC KEY-----\n'],
]);

/** Tests only: trust an extra key. Equivalent to editing TRUSTED_KEYS; see ADR-006 on local enforcement. */
function trustKeyForTests(kid, publicKeyPem) {
  TRUSTED_KEYS.set(kid, publicKeyPem);
}

function licensePath() {
  return path.join(configDir(), LICENSE_FILENAME);
}

function b64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Verify a token. Never throws. Returns
 *   { status: 'valid' | 'grace' | 'expired' | 'invalid', reason?, payload? }
 */
function verifyLicense(token, { keys = TRUSTED_KEYS, now = Date.now() } = {}) {
  if (typeof token !== 'string' || token.length > 4096) return { status: 'invalid', reason: 'not a licence token' };
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return { status: 'invalid', reason: 'not a BrowserZap licence token' };

  let payload;
  try {
    payload = b64urlJson(parts[1]);
  } catch {
    return { status: 'invalid', reason: 'unreadable payload' };
  }
  if (!payload || typeof payload !== 'object' || payload.v !== 1) return { status: 'invalid', reason: 'unsupported licence version' };

  const publicKey = keys.get(payload.kid);
  if (!publicKey) return { status: 'invalid', reason: `unknown signing key "${payload.kid}"` };
  let signatureOk = false;
  try {
    signatureOk = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url'));
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return { status: 'invalid', reason: 'signature does not match' };

  if (!PLAN_FEATURES[payload.plan] || !Number.isInteger(payload.exp) || !Number.isInteger(payload.iat)) {
    return { status: 'invalid', reason: 'malformed licence fields' };
  }
  const nowS = Math.floor(now / 1000);
  if (nowS <= payload.exp) return { status: 'valid', payload };
  if (nowS <= payload.exp + GRACE_DAYS * DAY_S) return { status: 'grace', payload };
  return { status: 'expired', payload };
}

function readLicenseToken() {
  try {
    const value = fs.readFileSync(licensePath(), 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

/** Store a token after verifying it. Returns the verification result; invalid tokens are not written. */
function activateLicense(token, options) {
  const result = verifyLicense(token, options);
  if (result.status === 'invalid') return result;
  fs.mkdirSync(configDir(), { recursive: true });
  const tmp = `${licensePath()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${token.trim()}\n`, { mode: 0o600 });
  fs.renameSync(tmp, licensePath());
  return result;
}

function removeLicense() {
  try {
    fs.unlinkSync(licensePath());
    return true;
  } catch {
    return false;
  }
}

/** The install identity, read once: it never changes for the life of the process. */
let cachedDeviceId = null;
function localDeviceId() {
  if (!cachedDeviceId) cachedDeviceId = getDevice().id;
  return cachedDeviceId;
}

/**
 * The plan in force right now. Re-read on every call (cheap: one small file),
 * so activating or removing a licence takes effect without a restart.
 */
function currentPlan(options = {}) {
  const token = options.token !== undefined ? options.token : readLicenseToken();
  if (!token) return describe('free', 'none', null);
  const result = verifyLicense(token, options);
  if (result.status === 'valid' || result.status === 'grace') {
    // A token may be bound to one install (`device` claim). Any other install
    // gets the free plan, with a reason it can show the buyer.
    const boundTo = result.payload.device;
    if (typeof boundTo === 'string' && boundTo !== localDeviceId()) {
      return describe('free', 'wrong_device', result.payload, [], 'this licence is bound to a different device');
    }
    const features = Array.isArray(result.payload.features)
      ? result.payload.features.filter((f) => Object.hasOwn(PRO_FEATURES, f))
      : PLAN_FEATURES[result.payload.plan];
    return describe(result.payload.plan, result.status, result.payload, features);
  }
  return describe('free', result.status, result.payload ?? null, [], result.reason);
}

function describe(plan, status, payload, features = PLAN_FEATURES[plan] ?? [], reason) {
  const info = {
    plan,
    licenseStatus: status,
    features: [...features],
    limits: plan === 'free' || !features.includes('workflow.unlimited') ? { ...FREE_LIMITS } : {},
  };
  if (payload?.lid) info.licenseId = payload.lid;
  if (payload?.exp) {
    info.expiresAt = new Date(payload.exp * 1000).toISOString();
    info.graceEndsAt = new Date((payload.exp + GRACE_DAYS * DAY_S) * 1000).toISOString();
  }
  if (reason) info.reason = reason;
  if (status === 'grace') info.notice = `The licence expired on ${info.expiresAt}; Pro features stay on until ${info.graceEndsAt}. Renew to keep them.`;
  if (status === 'expired') info.notice = 'The licence has expired; BrowserZap is running the free plan. Saved workflows and history are kept.';
  return info;
}

function hasFeature(feature, options) {
  return currentPlan(options).features.includes(feature);
}

module.exports = {
  TOKEN_PREFIX,
  GRACE_DAYS,
  FREE_LIMITS,
  PRO_FEATURES,
  PLAN_FEATURES,
  verifyLicense,
  activateLicense,
  removeLicense,
  readLicenseToken,
  currentPlan,
  localDeviceId,
  hasFeature,
  licensePath,
  trustKeyForTests,
};
