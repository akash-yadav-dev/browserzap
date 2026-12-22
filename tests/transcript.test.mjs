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

// ─── The service-worker half (background/transcripts.ts), against a chrome stand-in (audit phase 3b-2) ───────────

/** A chrome.storage + chrome.tabs stand-in; `wholeReads` counts reads of the whole local store. */
function fakeChrome({ local = {}, tabs = [] } = {}) {
  const store = { ...local };
  const session = {};
  const calls = { wholeReads: 0 };
  const pick = (source, keys) => {
    if (keys === null || keys === undefined) return { ...source };
    const list = typeof keys === 'string' ? [keys] : keys;
    return Object.fromEntries(list.filter((k) => k in source).map((k) => [k, source[k]]));
  };
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => { if (keys === null) calls.wholeReads++; return structuredClone(pick(store, keys)); },
        set: async (items) => { Object.assign(store, structuredClone(items)); },
        remove: async (key) => { for (const k of [].concat(key)) delete store[k]; },
      },
      session: {
        get: async (keys) => structuredClone(pick(session, keys)),
        set: async (items) => { Object.assign(session, items); },
      },
    },
    tabs: {
      query: async () => tabs,
      get: async (id) => tabs.find((t) => t.id === id) ?? Promise.reject(new Error('no tab')),
    },
  };
  return { store, calls };
}

test('perf 3b-2: starting up with many open tabs reads the whole store once, not once per tab, and each tab gets its own conversation', async () => {
  const now = Date.now();
  const local = {};
  const tabs = [];
  // 40 tabs at distinct addresses plus two at one shared address (two closed conversations wait there).
  for (let i = 0; i < 40; i++) {
    const url = `https://site${i}.test/page`;
    tabs.push({ id: 100 + i, url });
    local[`bz_txc_${now - 1000 - i}_${900 + i}`] = { v: 1, tabId: 900 + i, updatedAt: now - 1000, url, closedAt: now - 1000 - i, plain: [] };
  }
  tabs.push({ id: 200, url: 'https://shared.test/cart' }, { id: 201, url: 'https://shared.test/cart' });
  local[`bz_txc_${now - 10}_950`] = { v: 1, tabId: 950, updatedAt: now, url: 'https://shared.test/cart', closedAt: now - 10, plain: [] };
  local[`bz_txc_${now - 20}_951`] = { v: 1, tabId: 951, updatedAt: now, url: 'https://shared.test/cart', closedAt: now - 20, plain: [] };
  const fake = fakeChrome({ local, tabs });
  const tx = await import('../src/background/transcripts.ts?boot-reads');

  await tx.readTranscript(100); // the first call of a browser session runs the start-up pass
  assert.ok(fake.calls.wholeReads <= 2, `the whole store was read ${fake.calls.wholeReads} times for ${tabs.length} tabs`);

  for (const tab of tabs) assert.ok(fake.store[`bz_tx_${tab.id}`], `tab ${tab.id} got its conversation back`);
  assert.equal(fake.store['bz_tx_100'].url, 'https://site0.test/page');
  assert.equal(fake.store['bz_tx_139'].url, 'https://site39.test/page');
  // The two tabs at the shared address took the two different closed conversations, the newest first.
  assert.equal(fake.store['bz_tx_200'].tabId, 200);
  assert.equal(fake.store['bz_tx_201'].tabId, 201);
  assert.ok(!Object.keys(fake.store).some((k) => k.startsWith('bz_txc_')), 'every closed conversation found its tab and was taken out of the closed list');
});

test('perf 3b-2: a tab id used once leaves no queue entry behind', async () => {
  fakeChrome({ tabs: [] });
  const tx = await import('../src/background/transcripts.ts?chains');
  for (let id = 1; id <= 25; id++) {
    await tx.appendTranscript(id, { t: Date.now(), kind: 'step', action: 'click', status: 'success' });
    await tx.readTranscript(id);
  }
  // Two calls on one tab queued behind each other still run in order, and the entry goes when the last is done.
  const seen = [];
  await Promise.all([
    tx.appendTranscript(99, { t: 1, kind: 'step', action: 'first', status: 'success' }),
    tx.appendTranscript(99, { t: 2, kind: 'step', action: 'second', status: 'success' }),
    tx.readTranscript(99).then((entries) => seen.push(entries.map((e) => e.action))),
  ]);
  assert.deepEqual(seen[0], ['first', 'second']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tx.queuedTabs(), 0, 'no tab keeps a finished queue');
});

test('perf 3b-2: when earlier work on a tab finishes, later work queued behind slower work still waits its turn', async () => {
  fakeChrome({ tabs: [{ id: 77, url: 'https://queue.test/' }] });
  const tx = await import('../src/background/transcripts.ts?chains-mid');
  // The append asks Chrome for the tab's address the first time; hold that answer to make the append slow.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const realGet = globalThis.chrome.tabs.get;
  globalThis.chrome.tabs.get = async (id) => { await held; return realGet(id); };

  await tx.readTranscript(77); // start-up pass and the tab's cache, so the next calls queue at once
  const fast = tx.readTranscript(77); // 1: fast
  const slow = tx.appendTranscript(77, { t: 1, kind: 'step', action: 'slow', status: 'success' }); // 2: queued behind 1, held
  await fast; // 1 is done while 2 is still queued: its cleanup must not drop 2's queue entry
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  let thirdDone = false;
  const third = tx.readTranscript(77).then((entries) => { thirdDone = true; return entries; }); // 3: must wait for 2
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(thirdDone, false, 'the third call ran while the second was still working on the same tab');

  release();
  await slow;
  assert.deepEqual((await third).map((e) => e.action), ['slow'], 'the third call saw the second call\'s entry');
  globalThis.chrome.tabs.get = realGet;
});
