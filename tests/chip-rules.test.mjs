/**
 * A chip's "Remove" in a form being filled is reversible (src/engine/chip-rules.ts, 0.9 backlog E-8).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { isChipRemove as classify } from '../src/engine/chip-rules.ts';

function isChipRemove(f, nearField = () => false) {
  const box = { getBoundingClientRect: () => ({ height: f.chipHeight }) };
  const button = {
    getBoundingClientRect: () => f,
    parentElement: f.chipHeight === null ? null : box,
    closest: () => f.inForm ? {} : null,
  };
  return classify(f.name, f.submit, button, node => node === button ? 0 : f.chipLabelLength, nearField);
}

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
  assert.equal(isChipRemove(chip({ name: 'Remove', width: 41 })), false);
  assert.equal(isChipRemove(chip({ name: 'Send' })), false);
});

test('stop before layout, surrounding text or field queries when a chip is ruled out', () => {
  const unexpected = () => assert.fail('unnecessary DOM read');
  const button = { getBoundingClientRect: unexpected };
  assert.equal(classify('Delete', true, button, unexpected, unexpected), false);
  assert.equal(classify('How can I delete my account?', false, button, unexpected, unexpected), false);
  button.getBoundingClientRect = () => chip({ height: 41 });
  assert.equal(classify('Delete', false, button, unexpected, unexpected), false);
  assert.equal(isChipRemove(chip({ inForm: false, chipHeight: 49 }), unexpected), false);
  assert.equal(isChipRemove(chip({ inForm: false, chipLabelLength: 41 }), unexpected), false);
  assert.equal(isChipRemove(chip({ width: 40, height: 40, chipHeight: 48, chipLabelLength: 40 }), unexpected), true);
  assert.equal(isChipRemove(chip({ inForm: false }), () => true), true);
});
