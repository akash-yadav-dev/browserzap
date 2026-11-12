/**
 * The clickable-region rule is pure (src/engine/clickable-rules.ts), so its
 * boundaries are pinned here; the DOM adapter and collector are covered by
 * tests/e2e/clickable.e2e.mjs against a real page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { isClickableRegion } from '../src/engine/clickable-rules.ts';

/** A row that only looks clickable: no role, no tab stop, pointer cursor. */
const row = {
  interactive: false,
  insideInteractive: false,
  containsInteractive: false,
  insideClickableRegion: false,
  overlay: false,
  visible: true,
  enabled: true,
  cursorPointer: true,
  parentCursorPointer: false,
  inlineOnClick: false,
  tabbable: false,
  hasText: true,
};

test('a pointer-cursor row with text is a clickable region', () => {
  assert.equal(isClickableRegion(row), true);
});

test('an inline onclick or a tab stop is enough on its own', () => {
  assert.equal(isClickableRegion({ ...row, cursorPointer: false, inlineOnClick: true }), true);
  assert.equal(isClickableRegion({ ...row, cursorPointer: false, tabbable: true }), true);
});

test('an element with none of the three signals is not clickable', () => {
  assert.equal(isClickableRegion({ ...row, cursorPointer: false }), false);
});

test('cursor is inherited: only the outermost element of a pointer region counts', () => {
  assert.equal(isClickableRegion({ ...row, parentCursorPointer: true }), false);
  assert.equal(isClickableRegion({ ...row, parentCursorPointer: true, inlineOnClick: true }), false);
});

test('nested clickable regions are not listed twice', () => {
  assert.equal(isClickableRegion({ ...row, insideClickableRegion: true }), false);
});

test('semantic controls win: no duplicate of a button, link or field', () => {
  assert.equal(isClickableRegion({ ...row, interactive: true }), false);
  assert.equal(isClickableRegion({ ...row, insideInteractive: true }), false);
  assert.equal(isClickableRegion({ ...row, containsInteractive: true }), false);
});

test('overlays, hidden, disabled and nameless elements are not clickable regions', () => {
  assert.equal(isClickableRegion({ ...row, overlay: true }), false);
  assert.equal(isClickableRegion({ ...row, visible: false }), false);
  assert.equal(isClickableRegion({ ...row, enabled: false }), false);
  assert.equal(isClickableRegion({ ...row, hasText: false }), false);
});

test('a draggable item (draggable="true" or a move/grab cursor) is a target, so it can be dragged by ref', () => {
  assert.equal(isClickableRegion({ ...row, cursorPointer: false, draggable: true }), true);
  assert.equal(isClickableRegion({ ...row, cursorPointer: false, draggable: true, insideClickableRegion: true }), false, 'its children are not listed again');
  assert.equal(isClickableRegion({ ...row, cursorPointer: false, draggable: true, hasText: false }), false);
});
