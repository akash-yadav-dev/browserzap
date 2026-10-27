/**
 * Parameter sets from a pasted list or a file (bridge-server/param-sets.js):
 * the side panel's "Run for many" and `browserzap run --params`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseParamSets, csvRows, MAX_SETS } = require('../bridge-server/param-sets.js');

const one = { params: { account: {} } };
const two = { params: { account: {}, note: { default: 'none' } } };

test('a header row names the parameters; every later row is one set; labels are positions, never values', () => {
  const { paramSets, labels } = parseParamSets('account,note\nAA-10003,first\nAP-10172,second\n', two);
  assert.deepEqual(paramSets, [{ account: 'AA-10003', note: 'first' }, { account: 'AP-10172', note: 'second' }]);
  assert.deepEqual(labels, ['row 1', 'row 2']);
});

test('quotes, doubled quotes, commas and line breaks inside quotes, a BOM, CRLF and blank lines', () => {
  const text = '﻿account,note\r\n"AA, 1","say ""hi"""\r\n\r\n"AB-2","two\nlines"\r\n';
  assert.deepEqual(parseParamSets(text, two).paramSets, [
    { account: 'AA, 1', note: 'say "hi"' },
    { account: 'AB-2', note: 'two\nlines' },
  ]);
  assert.deepEqual(csvRows('a,b\n1,\n'), [['a', 'b'], ['1', '']], 'an empty last field is kept');
  assert.throws(() => parseParamSets('account\n"open', one), /never closed/);
});

test('a one-parameter workflow also takes a plain list, one value per line', () => {
  assert.deepEqual(parseParamSets('AA-10003\nAA-10050\n\nAP-10172', one).paramSets,
    [{ account: 'AA-10003' }, { account: 'AA-10050' }, { account: 'AP-10172' }]);
  assert.deepEqual(parseParamSets('account\nAA-10003', one).paramSets, [{ account: 'AA-10003' }], 'a header is still read as a header');
});

test('a column that is not a parameter, a missing required column or a ragged row is refused', () => {
  assert.throws(() => parseParamSets('acount\nAA-1', two), /"acount" is not one/);
  assert.throws(() => parseParamSets('note\nhello', two), /no column for account/);
  assert.throws(() => parseParamSets('account,note\nAA-1', two), /Row 2 has 1 value/);
  assert.throws(() => parseParamSets('account,account\nA,B', two), /named twice/);
  assert.throws(() => parseParamSets('account\n', two), /no rows/);
  assert.throws(() => parseParamSets('', two), /empty/);
  assert.deepEqual(parseParamSets('account\nAA-1', two).paramSets, [{ account: 'AA-1' }], 'a parameter with a default may be left out');
});

test('JSON: an array of objects with string values for known parameters', () => {
  assert.deepEqual(parseParamSets('[{"account":"AA-1"},{"account":"AA-2","note":"x"}]', two).paramSets,
    [{ account: 'AA-1' }, { account: 'AA-2', note: 'x' }]);
  assert.throws(() => parseParamSets('[{"acct":"x"}]', two), /"acct" is not a parameter/);
  assert.throws(() => parseParamSets('[{"account":5}]', two), /must be a string/);
  assert.throws(() => parseParamSets('[1]', two), /array of objects/);
  assert.throws(() => parseParamSets('[{', two), /not valid/);
  assert.throws(() => parseParamSets('[{"__proto__":"x"}]', two), /not a parameter/);
});

test(`one batch takes at most ${MAX_SETS} sets`, () => {
  const rows = Array.from({ length: MAX_SETS + 1 }, (_, i) => `A-${i}`).join('\n');
  assert.throws(() => parseParamSets(rows, one), /at most 50/);
  assert.equal(parseParamSets(rows.split('\n').slice(0, MAX_SETS).join('\n'), one).paramSets.length, MAX_SETS);
});
