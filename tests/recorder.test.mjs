/**
 * The page-side recorder (src/engine/recorder.ts): what it remembers about a field it recorded.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);

// ─── The recorder never keeps a sensitive field's value (audit 2b: SEC-H8) ───

test('SEC-H8: noteRecorded keeps an ordinary value so it is not recorded twice, and no copy of a sensitive one', async () => {
  const { noteRecorded, recordedValues } = await import('../src/engine/recorder.ts');
  const text = {};
  assert.equal(noteRecorded(text, 'Ada', false), true);
  assert.equal(noteRecorded(text, 'Ada', false), false, 'the same value is not recorded again (change, then Enter)');
  assert.equal(noteRecorded(text, 'Ada L', false), true, 'a new value is');
  const secret = {};
  assert.equal(noteRecorded(secret, 'hunter2', true), true);
  assert.equal(noteRecorded(secret, 'hunter2', true), false, 'recorded once');
  assert.equal(recordedValues.has(secret), false, 'no entry in the value map for a sensitive field');
  // A sensitive field's remembered state holds no value at all: a changed secret is still "already recorded".
  assert.equal(noteRecorded(secret, 'another-secret', true), false);
});
