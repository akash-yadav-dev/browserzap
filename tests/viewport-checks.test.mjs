/**
 * The responsive-check rules (src/engine/check-rules.ts, 0.9 §V and §SC).
 *
 * Pure, so the thresholds the page audit reports are pinned here without a
 * browser: a check is only useful if its boundary is the same every release.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_NAMES,
  CONTRAST_LARGE_MIN,
  CONTRAST_MIN,
  SMALL_TEXT_PX,
  TAP_TARGET_MIN_PX,
  blendOver,
  contrastPasses,
  contrastRatio,
  contrastThreshold,
  formatRatio,
  horizontalOverflow,
  isLargeText,
  isSmallTapTarget,
  isSmallText,
  parseColor,
  relativeLuminance,
} from '../src/engine/check-rules.ts';

test('the public check names are the five the tool documents', () => {
  assert.deepEqual([...CHECK_NAMES], ['overflow', 'contrast', 'tap-targets', 'images-without-alt', 'console-errors']);
  assert.equal(CONTRAST_MIN, 4.5);
  assert.equal(CONTRAST_LARGE_MIN, 3);
  assert.equal(SMALL_TEXT_PX, 12);
  assert.equal(TAP_TARGET_MIN_PX, 24);
});

test('colours are read the way Chrome writes a computed style', () => {
  assert.deepEqual(parseColor('rgb(255, 255, 255)'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('rgba(12, 34, 56, 0.5)'), { r: 12, g: 34, b: 56, a: 0.5 });
  assert.deepEqual(parseColor('rgb(100% 0% 50%)'), { r: 255, g: 0, b: 127.5, a: 1 });
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('#0a141e'), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseColor('#00000080'), { r: 0, g: 0, b: 0, a: 128 / 255 });
  assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
  assert.equal(parseColor('color(srgb 0 0 0)'), null, 'an unknown format is skipped, never guessed');
  assert.equal(parseColor(''), null);
  assert.equal(parseColor(null), null);
});

test('contrast is WCAG: black on white is 21:1 and identical colours are 1:1', () => {
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  assert.equal(relativeLuminance(black), 0);
  assert.equal(relativeLuminance(white), 1);
  assert.equal(Math.round(contrastRatio(black, white)), 21);
  assert.equal(contrastRatio(white, white), 1);
  assert.equal(Math.round(contrastRatio(white, black)), 21, 'order does not matter');
});

test('AA passes at 4.5 for normal text and 3 for large text, and nowhere below', () => {
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const grey = { r: 119, g: 119, b: 119, a: 1 }; // 4.48:1 on white
  assert.equal(contrastRatio(grey, white) < CONTRAST_MIN, true);
  assert.equal(contrastPasses(grey, white, false), false);
  assert.equal(contrastPasses(grey, white, true), true, 'the same grey passes as large text');
  assert.equal(contrastPasses({ r: 0, g: 0, b: 0, a: 1 }, white, false), true);
  assert.equal(contrastThreshold(false), CONTRAST_MIN);
  assert.equal(contrastThreshold(true), CONTRAST_LARGE_MIN);
});

test('large text is 24 px, or 18.66 px when bold', () => {
  assert.equal(isLargeText(23.9, false), false);
  assert.equal(isLargeText(24, false), true);
  assert.equal(isLargeText(18.65, true), false);
  assert.equal(isLargeText(18.66, true), true);
});

test('small text starts below 12 px', () => {
  assert.equal(isSmallText(11.9), true);
  assert.equal(isSmallText(12), false);
  assert.equal(isSmallText(Number.NaN), false);
});

test('a tap target counts as small below 24 px in either direction', () => {
  assert.equal(isSmallTapTarget(23.9, 40), true);
  assert.equal(isSmallTapTarget(40, 23.9), true);
  assert.equal(isSmallTapTarget(24, 24), false);
  assert.equal(isSmallTapTarget(60, 60), false);
});

test('horizontal overflow is scrollWidth beyond the viewport, allowing a rounding pixel', () => {
  assert.equal(horizontalOverflow(390, 390), false);
  assert.equal(horizontalOverflow(391, 390), false, 'one rounded pixel is not overflow');
  assert.equal(horizontalOverflow(392, 390), true);
  assert.equal(horizontalOverflow(Number.NaN, 390), false);
});

test('a translucent colour is composited over what is behind it', () => {
  const blackHalf = { r: 0, g: 0, b: 0, a: 0.5 };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const blended = blendOver(blackHalf, white);
  assert.equal(blended.r, 127.5);
  assert.equal(blended.a, 1);
});

test('a ratio reads as a person would say it', () => {
  assert.equal(formatRatio(3.24), '3.2:1');
  assert.equal(formatRatio(21), '21:1');
});
