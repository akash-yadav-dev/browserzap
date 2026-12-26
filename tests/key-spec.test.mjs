/**
 * browser_press_key grammar (0.8.5, F-4).
 *
 * The parser is pure, so every accepted and refused shape is pinned here.
 * tests/contract.test.mjs proves the MCP schema accepts a string and the
 * extension validates it; this file proves the grammar itself.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { parseKey, describeKey, isSubmitKey, MODIFIER_BITS } = await import('../src/input/key-spec.ts');

const ok = (raw, extra = []) => {
  const parsed = parseKey(raw, extra);
  assert.ok(!('error' in parsed), `${raw} should parse: ${parsed.error}`);
  return parsed;
};
const bad = (raw, extra = []) => {
  const parsed = parseKey(raw, extra);
  assert.ok('error' in parsed, `${raw} should be refused`);
  return parsed.error;
};

test('named keys keep their code and virtual key code', () => {
  const enter = ok('Enter');
  assert.equal(enter.named, true);
  assert.equal(enter.printable, false);
  assert.equal(enter.code, 'Enter');
  assert.equal(enter.keyCode, 13);
  assert.equal(enter.text, '\r');
  assert.equal(ok('esc'.toLowerCase() === 'esc' ? 'Escape' : 'Escape').code, 'Escape');
  assert.equal(ok('space').key, ' ');
  assert.equal(ok('ARROWDOWN').base, 'ArrowDown');
  assert.equal(ok('PageUp').keyCode, 33);
});

test('one printable character is accepted, and only one', () => {
  const b = ok('b');
  assert.equal(b.printable, true);
  assert.equal(b.text, 'b');
  assert.equal(b.code, 'KeyB');
  assert.equal(b.keyCode, 66);

  const digit = ok('1');
  assert.equal(digit.code, 'Digit1');
  assert.equal(digit.keyCode, 49);

  const plus = ok('+');
  assert.equal(plus.base, '+');
  assert.equal(plus.text, '+');
  assert.equal(plus.code, 'Equal');

  assert.match(bad('ab'), /single printable character/);
  assert.match(bad(''), /must not be empty/);
  assert.match(bad('\n'), /must not be empty|control characters/);
});

test('modifiers can be written in the key or passed separately', () => {
  const ctrlB = ok('ctrl+b');
  assert.deepEqual(ctrlB.modifiers, ['ctrl']);
  assert.equal(ctrlB.bits, MODIFIER_BITS.ctrl);
  assert.equal(ctrlB.text, undefined, 'a chord is not text');
  assert.equal(ctrlB.code, 'KeyB');

  const ctrlAlt1 = ok('ctrl+alt+1');
  assert.deepEqual(ctrlAlt1.modifiers, ['ctrl', 'alt']);
  assert.equal(ctrlAlt1.bits, MODIFIER_BITS.ctrl | MODIFIER_BITS.alt);

  const ctrlEnter = ok('ctrl+enter');
  assert.equal(ctrlEnter.base, 'Enter');
  assert.equal(ctrlEnter.named, true);
  assert.equal(isSubmitKey(ctrlEnter), true, 'Ctrl+Enter may send: it keeps the approval rule');

  const metaShiftT = ok('meta+shift+t');
  assert.deepEqual(metaShiftT.modifiers, ['meta', 'shift']);
  assert.equal(metaShiftT.bits, MODIFIER_BITS.meta | MODIFIER_BITS.shift);

  const fromArray = ok('k', ['ctrl']);
  assert.deepEqual(fromArray.modifiers, ['ctrl']);

  const merged = ok('ctrl+k', ['shift']);
  assert.deepEqual(merged.modifiers, ['ctrl', 'shift']);
});

test('the Ctrl+plus chord and a literal plus both work', () => {
  assert.equal(ok('ctrl++').base, '+');
  assert.deepEqual(ok('ctrl++').modifiers, ['ctrl']);
});

test('malformed chords are refused before anything reaches the page', () => {
  assert.match(bad('ctrl'), /not a single printable character|not a modifier/);
  assert.match(bad('ctrl+'), /single printable character/);
  assert.match(bad('ctrl+foo'), /not a single printable character/);
  assert.match(bad('a+b'), /"a" is not a modifier/);
  assert.deepEqual(ok('ctrl+ctrl+b').modifiers, ['ctrl'], 'a repeated modifier counts once');
  assert.match(bad('x'.repeat(33)), /longer than 32/);
});

test('a plain Enter is a submit key; letters and other keys are not', () => {
  assert.equal(isSubmitKey(ok('Enter')), true);
  assert.equal(isSubmitKey(ok('b')), false);
  assert.equal(isSubmitKey(ok('Tab')), false);
  assert.equal(isSubmitKey(ok('shift+enter')), true, 'Shift+Enter still presses Enter');
});

test('describeKey is the spelling shown in results', () => {
  assert.equal(describeKey(ok('ctrl+enter')), 'ctrl+Enter');
  assert.equal(describeKey(ok('b')), 'b');
  assert.equal(describeKey(ok('ctrl+alt+1')), 'ctrl+alt+1');
});

test('putsText: keys that would type into a sensitive field are recognised (0.8.5 review)', async () => {
  const { putsText } = await import('../src/input/key-spec.ts');
  for (const raw of ['a', 'Z', '7', '@', 'Space', 'ctrl+v', 'meta+v']) {
    assert.equal(putsText(ok(raw)), true, `${raw} puts text`);
  }
  for (const raw of ['Enter', 'Tab', 'Backspace', 'ArrowLeft', 'ctrl+a', 'ctrl+c', 'ctrl+b', 'ctrl+alt+v', 'Escape']) {
    assert.equal(putsText(ok(raw)), false, `${raw} does not put text`);
  }
});

test('printable characters carry the key a person presses, with Shift where a US layout needs it (B-30)', async () => {
  const { printableSpec } = await import('../src/input/key-spec.ts');
  assert.deepEqual(printableSpec('a'), { code: 'KeyA', keyCode: 65 });
  assert.deepEqual(printableSpec('A'), { code: 'KeyA', keyCode: 65, shift: true });
  assert.deepEqual(printableSpec('1'), { code: 'Digit1', keyCode: 49 });
  assert.deepEqual(printableSpec('!'), { code: 'Digit1', keyCode: 49, shift: true });
  assert.deepEqual(printableSpec(':'), { code: 'Semicolon', keyCode: 186, shift: true });
  assert.deepEqual(printableSpec('?'), { code: 'Slash', keyCode: 191, shift: true });
  assert.deepEqual(printableSpec('+'), { code: 'Equal', keyCode: 187, shift: true });
  assert.equal(printableSpec(' ').shift, undefined);
  // No key on a US layout: typed as inserted text, like an IME.
  assert.equal(printableSpec('é').keyCode, 0);
  assert.equal(printableSpec('…').keyCode, 0);
});

test('function keys F1-F12 and unshiftedChar work for spreadsheets (Excel / Sheets)', async () => {
  const { unshiftedChar } = await import('../src/input/key-spec.ts');
  const f2 = ok('F2');
  assert.equal(f2.named, true);
  assert.equal(f2.code, 'F2');
  assert.equal(f2.keyCode, 113);
  assert.equal(ok('f4').keyCode, 115);
  assert.equal(ok('F12').keyCode, 123);
  assert.equal(unshiftedChar('A'), 'a');
  assert.equal(unshiftedChar('('), '9');
  assert.equal(unshiftedChar('$'), '4');
  assert.equal(unshiftedChar('+'), '=');
  assert.equal(unshiftedChar('a'), 'a');
});
