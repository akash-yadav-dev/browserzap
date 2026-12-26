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
  bypassAllowsSensitive,
} = await import('../src/permissions/bypass.ts');

test('bypass is OFF by default and normalizes invalid input safely', () => {
  assert.equal(isBypassActive(DEFAULT_BYPASS), false);
  for (const raw of [undefined, null, 'on', 1, { enabled: false, includePayments: true, includeSensitive: true }]) {
    assert.deepEqual(normalizeBypass(raw), DEFAULT_BYPASS);
  }
});

test('standard bypass allows submit, delete and upload, but keeps payments and sensitive fields protected by default', () => {
  const on = normalizeBypass({ enabled: true, enabledAt: 1000, expiresAt: null });
  assert.equal(isBypassActive(on, 2000), true);
  assert.equal(bypassAllowsCategory(on, 'upload', 2000), true);
  assert.equal(bypassAllowsCategory(on, 'submit', 2000), true);
  assert.equal(bypassAllowsCategory(on, 'delete', 2000), true);
  assert.equal(bypassAllowsCategory(on, 'payment', 2000), false);
  assert.equal(bypassAllowsSensitive(on, 2000), false);
});

test('opt-in sub-flags allow payments and sensitive fields only when explicitly enabled and not expired', () => {
  const timed = normalizeBypass({ enabled: true, includePayments: true, includeSensitive: true, enabledAt: 1000, expiresAt: 5000 });
  assert.equal(isBypassActive(timed, 4999), true);
  assert.equal(bypassAllowsCategory(timed, 'payment', 4999), true);
  assert.equal(bypassAllowsSensitive(timed, 4999), true);

  assert.equal(isBypassActive(timed, 5000), false, 'expired at exact deadline');
  assert.equal(bypassAllowsCategory(timed, 'submit', 5000), false);
  assert.equal(bypassAllowsCategory(timed, 'payment', 5000), false);
  assert.equal(bypassAllowsSensitive(timed, 5000), false);
});
