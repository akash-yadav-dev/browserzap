import test from 'node:test';
import assert from 'node:assert/strict';
import { fitsFullPage } from '../src/actions/capture-budget.ts';

test('full-page capture checks scaled and rounded pixel dimensions before rendering', () => {
  assert.equal(fitsFullPage(4096, 4096, 1), true);
  assert.equal(fitsFullPage(4096, 4097, 1), false);
  assert.equal(fitsFullPage(2048, 2048, 2), true);
  assert.equal(fitsFullPage(2049, 2048, 2), false);
  assert.equal(fitsFullPage(3277, 3277, 1.25), false);
  assert.equal(fitsFullPage(1440, 50000, 0.5), false);
  for (const invalid of [NaN, Infinity, 0, -1, undefined]) assert.equal(fitsFullPage(100, 100, invalid), false);
});
