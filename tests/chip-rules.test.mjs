/**
 * A chip's "Remove" in a form being filled is reversible (src/engine/chip-rules.ts, 0.9 backlog E-8).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { isChipRemove } from '../src/engine/chip-rules.ts';

const chip = (over = {}) => ({
  name: 'Remove Tool', submit: false, width: 18, height: 18, chipHeight: 28, chipLabelLength: 4, inForm: true, ...over,
});

test('the "×" on a picked category in a form is a chip remove', () => {
  assert.equal(isChipRemove(chip()), true);
  assert.equal(isChipRemove(chip({ name: 'Clear' })), true);
  assert.equal(isChipRemove(chip({ name: 'Retirer le filtre' })), true);
});

test('not a chip remove: a text button, a submit, outside a form, a big box or a long label', () => {
  assert.equal(isChipRemove(chip({ name: 'Delete account', width: 140, height: 36 })), false, 'a text button keeps the word rule');
  assert.equal(isChipRemove(chip({ submit: true })), false);
  assert.equal(isChipRemove(chip({ inForm: false })), false, 'a trash icon in a list');
  assert.equal(isChipRemove(chip({ chipHeight: 120 })), false, 'a card, not a chip');
  assert.equal(isChipRemove(chip({ chipHeight: null })), false);
  assert.equal(isChipRemove(chip({ chipLabelLength: 0 })), false);
  assert.equal(isChipRemove(chip({ chipLabelLength: 80 })), false);
  assert.equal(isChipRemove(chip({ name: 'Remove' , width: 41 })), false);
  assert.equal(isChipRemove(chip({ name: 'Send' })), false);
});
