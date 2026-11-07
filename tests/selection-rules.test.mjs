/**
 * Selection rules (src/selection/rules.ts, 0.9 backlog E-2): which match of a phrase to select.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { findOccurrence, sameText } from '../src/selection/rules.ts';

test('the n-th exact match, then the same text ignoring case and space kinds', () => {
  assert.deepEqual(findOccurrence('a cat and a cat', 'cat'), { start: 2, length: 3 });
  assert.deepEqual(findOccurrence('a cat and a cat', 'cat', 2), { start: 12, length: 3 });
  assert.equal(findOccurrence('a cat', 'cat', 2), null);
  assert.deepEqual(findOccurrence('Your Own Browser', 'your own browser'), { start: 0, length: 16 }, 'nbsp and case');
  assert.equal(findOccurrence('abc', ''), null);
});

test('a selection matches its phrase when only spacing differs', () => {
  assert.equal(sameText('your  own browser ', 'your own browser'), true);
  assert.equal(sameText('your own browse', 'your own browser'), false);
});
