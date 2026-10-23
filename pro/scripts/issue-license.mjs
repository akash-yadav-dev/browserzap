#!/usr/bin/env node
/**
 * Issue a BrowserZap licence token (seller side — docs/PRO.md → "Issuing licences").
 *
 * Proprietary, like the rest of pro/. Run it where the signing key lives: on
 * your own machine for pilots, or inside the licence service once payments are
 * automated (a Paddle / Lemon Squeezy webhook calls the same signing code).
 *
 *   node pro/scripts/issue-license.mjs --id lic_0001 --days 31
 *   node pro/scripts/issue-license.mjs --id lic_0002 --until 2027-01-31 --plan pro
 *   node pro/scripts/issue-license.mjs --id lic_0003 --days 31 --features workflow.history,workflow.reports
 *
 *   node pro/scripts/issue-license.mjs --id lic_0004 --until 2100-01-01 --device a1b2c3…  (lifetime, one machine)
 *
 * Options:
 *   --id        licence id (required; never an email — it is visible to the user)
 *   --days      paid period from now                     (or --until YYYY-MM-DD)
 *   --until     expiry date, YYYY-MM-DD
 *   --plan      plan name (default "pro")
 *   --features  comma list; omit for every feature of the plan
 *   --device    bind the licence to one install (the id shown in the side panel).
 *               Optional: without it the token works on any install.
 *   --key       signing key PEM (default ~/.browserzap-licensing/signing-key-k1.pem)
 *   --kid       key id matching TRUSTED_KEYS in bridge-server/entitlements.js (default k1)
 *
 * Prints the token on stdout and nothing else, so it can be piped.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TOKEN_PREFIX, PLAN_FEATURES, PRO_FEATURES, verifyLicense } = require('../../bridge-server/entitlements.js');
const { ID_PATTERN } = require('../../bridge-server/device.js');

const { values } = parseArgs({
  options: {
    id: { type: 'string' },
    days: { type: 'string' },
    until: { type: 'string' },
    plan: { type: 'string', default: 'pro' },
    features: { type: 'string' },
    device: { type: 'string' },
    key: { type: 'string', default: path.join(os.homedir(), '.browserzap-licensing', 'signing-key-k1.pem') },
    kid: { type: 'string', default: 'k1' },
  },
});

function fail(message) {
  process.stderr.write(`issue-license: ${message}\n`);
  process.exit(2);
}

if (!values.id || !/^[A-Za-z0-9_-]{3,64}$/.test(values.id)) fail('--id is required (3–64 of A-Z a-z 0-9 _ -)');
if (!PLAN_FEATURES[values.plan] || values.plan === 'free') fail(`unknown plan "${values.plan}"`);
const nowS = Math.floor(Date.now() / 1000);
let exp;
if (values.until) {
  const t = Date.parse(`${values.until}T23:59:59Z`);
  if (Number.isNaN(t)) fail('--until must be YYYY-MM-DD');
  exp = Math.floor(t / 1000);
} else if (values.days) {
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 400) fail('--days must be 1–400');
  exp = nowS + days * 86400;
} else {
  fail('give --days or --until');
}

const payload = { v: 1, kid: values.kid, lid: values.id, plan: values.plan, iat: nowS, exp };
if (values.device) {
  if (!ID_PATTERN.test(values.device)) fail('--device must be the 32-character install id shown in the side panel');
  payload.device = values.device;
}
if (values.features) {
  const features = values.features.split(',').map((f) => f.trim()).filter(Boolean);
  for (const f of features) if (!Object.hasOwn(PRO_FEATURES, f)) fail(`unknown feature "${f}"`);
  payload.features = features;
}

let privateKey;
try {
  privateKey = crypto.createPrivateKey(fs.readFileSync(values.key));
} catch (err) {
  fail(`cannot read signing key ${values.key}: ${err.message}`);
}

const body = `${TOKEN_PREFIX}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
const signature = crypto.sign(null, Buffer.from(body), privateKey).toString('base64url');
const token = `${body}.${signature}`;

// Self-check against the keys the product trusts, so a wrong key or kid is caught here, not by a customer.
const check = verifyLicense(token);
if (check.status !== 'valid') fail(`the issued token does not verify against bridge-server/entitlements.js (${check.reason ?? check.status}); wrong --key or --kid?`);

process.stdout.write(`${token}\n`);
