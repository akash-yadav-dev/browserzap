/**
 * page_dialog: which accepted dialogs ask the person first (src/actions/dialog-risk.ts, D-0.8-12).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dialogAcceptRisk as rule } from '../src/actions/dialog-risk.ts';

// The engine's own word lists, read from src/engine/vocabulary.ts so the test cannot drift from them.
const vocabulary = fs.readFileSync(new URL('../src/engine/vocabulary.ts', import.meta.url), 'utf8');
const literal = (name) => {
  const m = vocabulary.match(new RegExp(`export const ${name} =\\s*(/.+/[a-z]*);`));
  assert.ok(m, `${name} in vocabulary.ts`);
  return new Function(`return ${m[1]}`)();
};
const words = { destructive: literal('DESTRUCTIVE_RE'), financial: literal('FINANCIAL_RE'), sideEffect: literal('SIDE_EFFECT_RE') };
const dialogAcceptRisk = (type, message) => rule(type, message, words);

test('a confirm that deletes, pays or sends asks', () => {
  assert.equal(dialogAcceptRisk('confirm', 'Delete the draft?'), 'destructive');
  assert.equal(dialogAcceptRisk('confirm', 'Are you sure you want to remove all items?'), 'destructive');
  assert.equal(dialogAcceptRisk('confirm', 'Pay $40.00 now?'), 'financial');
  assert.equal(dialogAcceptRisk('confirm', 'Send this message to 120 people?'), 'external_side_effect');
  assert.equal(dialogAcceptRisk('prompt', 'Type DELETE to erase the project'), 'destructive');
});

test('the ways dialogs say delete: past tenses, clear, reset, wipe, cannot be undone', () => {
  for (const message of [
    'This item will be permanently deleted.',
    'All files will be removed. Continue?',
    'Clear all history?',
    'Reset all settings to default?',
    'Wipe the device?',
    'Are you sure? This cannot be undone.',
  ]) assert.equal(dialogAcceptRisk('confirm', message), 'destructive', message);
  assert.equal(dialogAcceptRisk('confirm', `${'Please read carefully. '.repeat(30)}Delete everything?`), 'destructive', 'a long preamble');
});

test('a payment stays a payment, whatever else the dialog says', () => {
  assert.equal(dialogAcceptRisk('confirm', 'Pay $500? This cannot be undone.'), 'financial');
  assert.equal(dialogAcceptRisk('confirm', 'Remove this payment method?'), 'financial');
  assert.equal(dialogAcceptRisk('confirm', 'Delete the draft? This cannot be undone.'), 'destructive');
});

test('words every dialog has do not count, and other dialogs commit to nothing', () => {
  assert.equal(dialogAcceptRisk('confirm', 'Please confirm to continue.'), null);
  assert.equal(dialogAcceptRisk('confirm', 'Press OK to accept the new layout.'), null);
  assert.equal(dialogAcceptRisk('prompt', 'Your name?'), null);
  assert.equal(dialogAcceptRisk('alert', 'Delete failed'), null, 'an alert has only OK');
  assert.equal(dialogAcceptRisk('beforeunload', 'Leave site? Changes you made may not be saved.'), null);
});
