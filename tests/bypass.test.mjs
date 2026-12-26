/**
 * Human-only Bypass Mode rules (src/permissions/bypass.ts, D-0.10-1).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const {
  DEFAULT_BYPASS,
  normalizeBypass,
  isBypassActive,
  bypassAllowsCategory,
  resolvePermissionDecision,
} = await import('../src/permissions/bypass.ts');
const {
  DEFAULT_PERMISSIONS,
  withCategory,
  withSiteAllowed,
} = await import('../src/permissions/rules.ts');

const SITE = 'https://app.example.com';

test('bypass is OFF by default and normalizes invalid or removed sub-fields safely', () => {
  assert.equal(isBypassActive(DEFAULT_BYPASS), false);
  for (const raw of [undefined, null, 'on', 1, { enabled: false, includePayments: true, includeSensitive: true }]) {
    assert.deepEqual(normalizeBypass(raw), DEFAULT_BYPASS);
  }
  const stripped = normalizeBypass({ enabled: true, includePayments: true, includeSensitive: true, enabledAt: 1000, expiresAt: null });
  assert.deepEqual(stripped, { enabled: true, enabledAt: 1000, expiresAt: null });
});

test('active bypass allows submit, delete and upload, never payments, and expires at exact deadline', () => {
  const timed = normalizeBypass({ enabled: true, enabledAt: 1000, expiresAt: 5000 });
  assert.equal(isBypassActive(timed, 4999), true);
  assert.equal(bypassAllowsCategory(timed, 'upload', 4999), true);
  assert.equal(bypassAllowsCategory(timed, 'submit', 4999), true);
  assert.equal(bypassAllowsCategory(timed, 'delete', 4999), true);
  assert.equal(bypassAllowsCategory(timed, 'payment', 4999), false, 'payments can never be bypassed');

  assert.equal(isBypassActive(timed, 5000), false, 'expired at exact deadline');
  assert.equal(bypassAllowsCategory(timed, 'submit', 5000), false);
  assert.equal(bypassAllowsCategory(timed, 'delete', 5000), false);
  assert.equal(bypassAllowsCategory(timed, 'upload', 5000), false);
  assert.equal(bypassAllowsCategory(timed, 'payment', 5000), false);
});

test('an end time that cannot be read means off, and a clock set back ends a timer', () => {
  for (const expiresAt of ['5000', NaN, 0, -1, Infinity, {}, true]) {
    assert.deepEqual(normalizeBypass({ enabled: true, enabledAt: 1000, expiresAt }), DEFAULT_BYPASS, String(expiresAt));
  }
  assert.equal(normalizeBypass({ enabled: true, enabledAt: 1000 }).enabled, true, 'no end time: until Chrome closes');
  const timed = normalizeBypass({ enabled: true, enabledAt: 1_000_000, expiresAt: 2_000_000 });
  assert.equal(isBypassActive(timed, 970_000), true, 'a small correction of the clock');
  assert.equal(isBypassActive(timed, 900_000), false, 'set back by more than a minute');
});

test('Block always wins over Bypass Mode and payments always ask or block', () => {
  const bypassOn = normalizeBypass({ enabled: true, enabledAt: 1000, expiresAt: null });
  const blockedAll = {
    categories: { upload: 'block', submit: 'block', delete: 'block', payment: 'block' },
    sites: [],
  };
  for (const category of ['upload', 'submit', 'delete', 'payment']) {
    assert.deepEqual(
      resolvePermissionDecision(blockedAll, bypassOn, category, SITE, 2000),
      { choice: 'block' },
      `Block must beat bypass for ${category}`,
    );
  }

  // With default settings (upload: allow; submit/delete/payment: ask), already-allowed categories keep 'setting',
  // asked non-payment categories use 'bypass', and payments still ask.
  assert.deepEqual(resolvePermissionDecision(DEFAULT_PERMISSIONS, bypassOn, 'upload', SITE, 2000), { choice: 'allow', by: 'setting' });
  assert.deepEqual(resolvePermissionDecision(DEFAULT_PERMISSIONS, bypassOn, 'submit', SITE, 2000), { choice: 'allow', by: 'bypass' });
  assert.deepEqual(resolvePermissionDecision(DEFAULT_PERMISSIONS, bypassOn, 'delete', SITE, 2000), { choice: 'allow', by: 'bypass' });
  assert.deepEqual(resolvePermissionDecision(DEFAULT_PERMISSIONS, bypassOn, 'payment', SITE, 2000), { choice: 'ask' });

  // When upload is set to Ask, Bypass Mode allows it via 'bypass'.
  const askUpload = withCategory(DEFAULT_PERMISSIONS, 'upload', 'ask');
  assert.deepEqual(resolvePermissionDecision(askUpload, bypassOn, 'upload', SITE, 2000), { choice: 'allow', by: 'bypass' });

  // When bypass is OFF, settings rule as usual (site allowlist -> setting, otherwise ask).
  const siteAllowed = withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'submit', 1000);
  assert.deepEqual(resolvePermissionDecision(siteAllowed, DEFAULT_BYPASS, 'submit', SITE, 2000), { choice: 'allow', by: 'setting' });
  assert.deepEqual(resolvePermissionDecision(siteAllowed, bypassOn, 'submit', SITE, 2000), { choice: 'allow', by: 'setting' });
  assert.deepEqual(resolvePermissionDecision(siteAllowed, DEFAULT_BYPASS, 'delete', SITE, 2000), { choice: 'ask' });
});
