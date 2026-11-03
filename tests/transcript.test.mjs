/**
 * The per-tab conversation store (src/utils/transcript.ts): compressed, bounded,
 * and readable after a reload. The service-worker side is background/transcripts.ts;
 * tests/e2e/chat-history.e2e.mjs proves the panel restores it.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// src/ imports siblings without a file extension; add .ts for this test only.
register('./helpers/ts-hooks.mjs', import.meta.url);
const {
  encodeEntries, decodeEntries, mergeEntries, normalizeEntry, pruneEntries, storedBytes, pickClosed, restoreKey,
  MAX_TEXT_CHARS, TRANSCRIPT_VERSION,
} = await import('../src/utils/transcript.ts');

const entry = (over = {}) => ({ t: 1_700_000_000_000, kind: 'step', action: 'click', details: 'target=Submit', status: 'success', ...over });

test('a conversation survives the round trip through gzip, in order and unchanged', async () => {
  const entries = [
    { t: 1, kind: 'person', text: 'please check the footer' },
    { t: 2, kind: 'agent', action: 'message', details: 'Looking now.', status: 'success' },
    { t: 3, kind: 'step', action: 'click', details: 'target=Footer', status: 'success' },
    { t: 4, kind: 'system', action: 'Connected to bridge', status: 'success' },
  ];
  const stored = await encodeEntries(entries);
  assert.ok(stored.gz, 'stored compressed');
  const back = await decodeEntries({ v: TRANSCRIPT_VERSION, tabId: 7, updatedAt: 1, ...stored });
  assert.deepEqual(back, entries);
});

test('compression actually shrinks a conversation and is far smaller than plain JSON', async () => {
  const entries = Array.from({ length: 100 }, (_, i) => entry({ t: i, action: 'click', details: 'target=Add to cart within=Trail Runner 17' }));
  const stored = await encodeEntries(entries);
  const plain = JSON.stringify(entries).length;
  assert.ok(storedBytes({ v: 1, tabId: 1, updatedAt: 1, ...stored }) < plain / 4, `compressed ${storedBytes({ v: 1, tabId: 1, updatedAt: 1, ...stored })} vs ${plain}`);
});

test('an unreadable store is an empty conversation, never a crash', async () => {
  assert.deepEqual(await decodeEntries(undefined), []);
  assert.deepEqual(await decodeEntries({ v: 1, tabId: 1, updatedAt: 1, gz: 'not-base64-gzip' }), []);
  assert.deepEqual(await decodeEntries({ v: 1, tabId: 1, updatedAt: 1, plain: '{not json' }), []);
  assert.deepEqual(await decodeEntries({ v: 1, tabId: 1, updatedAt: 1, plain: '{"not":"an array"}' }), []);
});

test('without CompressionStream the conversation is stored as plain JSON', async () => {
  const original = globalThis.CompressionStream;
  globalThis.CompressionStream = class { constructor() { throw new Error('no gzip here'); } };
  try {
    const stored = await encodeEntries([entry({ t: 5 })]);
    assert.equal(stored.gz, undefined);
    assert.ok(stored.plain);
    assert.deepEqual(await decodeEntries({ v: 1, tabId: 1, updatedAt: 1, ...stored }), [entry({ t: 5 })]);
  } finally {
    globalThis.CompressionStream = original;
  }
});

test('pruning drops what is older than the retention window, keeps the newest, and honours "off"', () => {
  const day = 86_400_000;
  const now = 1_700_000_000_000;
  // Oldest first, as a conversation is written.
  const entries = [9, 8, 3, 2, 1].map((d) => entry({ t: now - d * day }));
  assert.deepEqual(pruneEntries(entries, { now, days: 7 }).map((e) => e.t), [now - 3 * day, now - 2 * day, now - day]);
  assert.equal(pruneEntries(entries, { now, days: 30 }).length, 5);
  assert.deepEqual(pruneEntries(entries, { now, days: 0 }), []);
  assert.deepEqual(pruneEntries(entries, { now, days: 365, max: 2 }).map((e) => e.t), [now - 2 * day, now - day]);
});

test('the live list and the stored list merge without showing a step twice', () => {
  const a = [entry({ t: 2 }), entry({ t: 3, kind: 'person', text: 'hi' })];
  const b = [entry({ t: 2 }), entry({ t: 4 })];
  const merged = mergeEntries(a, b);
  assert.deepEqual(merged.map((e) => e.t), [2, 3, 4]);
});

test('entries are cleaned and clipped: no control characters, nothing above the cap', () => {
  const long = 'x'.repeat(MAX_TEXT_CHARS + 500);
  const clean = normalizeEntry({ t: 1, kind: 'person', text: `hello\u0000${long}` });
  assert.equal(clean.text.length, MAX_TEXT_CHARS);
  assert.ok(!clean.text.includes('\u0000'));
  assert.equal(normalizeEntry({ t: 1, kind: 'person', text: '   ' }), null);
  assert.equal(normalizeEntry({ t: 1, kind: 'step' }), null);
  assert.equal(normalizeEntry({ t: Number.NaN, kind: 'step', action: 'click' }), null);
});

test('a restore is matched on the page address, never on a non-web page', () => {
  assert.equal(restoreKey('https://example.com/a?b=1#top'), 'https://example.com/a?b=1');
  assert.equal(restoreKey('https://example.com/a?b=1'), restoreKey('https://example.com/a?b=1#other'));
  assert.equal(restoreKey('chrome://newtab/'), null);
  assert.equal(restoreKey('about:blank'), null);
  assert.equal(restoreKey(undefined), null);
});

test('a tab that comes back takes the most recently closed conversation at its address, once, and only while fresh', () => {
  const now = 1_800_000_000_000;
  const closed = (key, url, closedAt) => ({ key, record: { v: 1, tabId: 1, updatedAt: closedAt, url, closedAt } });
  const list = [
    closed('old', 'https://shop.test/cart', now - 5 * 60_000),
    closed('new', 'https://shop.test/cart#x', now - 60_000),
    closed('other', 'https://shop.test/help', now - 1000),
    closed('stale', 'https://shop.test/cart', now - 3 * 86_400_000),
  ];
  const day = 86_400_000;
  assert.equal(pickClosed(list, 'https://shop.test/cart', { now, maxAgeMs: day })?.key, 'new');
  const taken = new Set(['new']);
  assert.equal(pickClosed(list, 'https://shop.test/cart', { now, maxAgeMs: day, taken })?.key, 'old', 'each conversation goes to one tab');
  assert.equal(pickClosed(list, 'https://shop.test/other', { now, maxAgeMs: day }), null, 'another page starts fresh');
  assert.equal(pickClosed(list, 'chrome://newtab/', { now, maxAgeMs: day }), null, 'a new tab page starts fresh');
  assert.equal(pickClosed([list[3]], 'https://shop.test/cart', { now, maxAgeMs: day }), null, 'too old for a reopen');
  assert.equal(pickClosed([list[3]], 'https://shop.test/cart', { now, maxAgeMs: 7 * day })?.key, 'stale', 'a restore at start allows the retention');
});
