/**
 * Rich-editor fill planning (0.8.5, F-1).
 *
 * The Medium bug was a mode error: a multi-block editing host was selected and
 * replaced. These rules decide insert / replace / append before any input is
 * sent, and the engine follows them exactly.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { richFillMode, blockChildrenOf, fillDelivery, SPECIAL_INPUT_TYPES, compactText, onlyReformatted } =
  await import('../src/engine/fill-plan.ts');

test('a multi-block editor host is never replaced', () => {
  assert.equal(richFillMode({ blockChildren: 3, empty: false }), 'append');
  assert.equal(richFillMode({ blockChildren: 1, empty: true }), 'append', 'even an empty multi-block document appends');
});

test('a single block is replaced when it has text and typed into when empty', () => {
  assert.equal(richFillMode({ blockChildren: 0, empty: false }), 'replace');
  assert.equal(richFillMode({ blockChildren: 0, empty: true }), 'insert');
});

test('block-level children are recognised by tag, not by every element', () => {
  const children = [
    { tagName: 'DIV' },
    { tagName: 'P' },
    { tagName: 'SPAN' },
    { tagName: 'UL' },
    { tagName: 'A' },
    { tagName: 'SECTION' },
  ];
  assert.deepEqual(blockChildrenOf(children).map((el) => el.tagName), ['DIV', 'P', 'UL', 'SECTION']);
});

test('a mask or a case change is a reformat, not a refusal', () => {
  assert.equal(compactText('(555) 123-4567'), '5551234567');
  assert.equal(onlyReformatted('(555) 123-4567', '5551234567'), true, 'a phone mask kept the number');
  assert.equal(onlyReformatted('HELLO', 'hello'), true, 'a controlled input uppercased it');
  assert.equal(onlyReformatted('$1,234', '1234'), true, 'a currency separator kept the amount');
  assert.equal(onlyReformatted('Hello there', 'hello'), false, 'extra words are not a reformat');
  assert.equal(onlyReformatted('', 'x'), false);
});

test('only date/time/color/range inputs keep the value-setter path', () => {
  for (const type of ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range']) {
    assert.ok(SPECIAL_INPUT_TYPES.has(type), type);
    assert.equal(fillDelivery('special'), 'value');
  }
  for (const type of ['text', 'email', 'number', 'search', 'tel', 'url', 'password']) {
    assert.equal(SPECIAL_INPUT_TYPES.has(type), false, type);
  }
  for (const kind of ['input', 'textarea', 'rich']) assert.equal(fillDelivery(kind), 'trusted');
});
