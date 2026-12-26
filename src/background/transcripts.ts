/**
 * Per-tab conversation storage in chrome.storage.local (docs/DECISIONS.md D-0.8-7).
 *
 * One key per tab (`bz_tx_<tabId>`), written debounced so a busy session does not
 * hammer storage, gzipped by utils/transcript, and pruned by the person's retention
 * setting (7 days by default, 30 available, or off).
 *
 * A conversation lives as long as its tab (D-0.8-9). When the tab closes the record
 * moves to `bz_txc_<closedAt>_<tabId>` with the tab's last address; it is shown again
 * only if that tab comes back — reopened with Ctrl+Shift+T, or restored when Chrome
 * starts — never in a new tab that merely opens the same site. Chrome gives tab ids out
 * again after a restart, so on the first wake of each browser session every record
 * whose tab is not still there at the same address is treated as closed first.
 */

import { redactUrl } from '../actions/secret-redact';
import {
  decodeEntries,
  encodeEntries,
  pickClosed,
  pruneEntries,
  restoreKey,
  storedBytes,
  TRANSCRIPT_VERSION,
  type StoredTranscript,
  type TranscriptEntry,
} from '../utils/transcript';

export const HISTORY_DAYS_KEY = 'bz_history_days';
export const DEFAULT_HISTORY_DAYS = 7;
const KEY_PREFIX = 'bz_tx_';
const CLOSED_PREFIX = 'bz_txc_';
/** Set in storage.session, which Chrome empties when it restarts: its absence means "a new browser session". */
const BOOT_KEY = 'bz_tx_boot';
/** Ctrl+Shift+T brings a tab back soon; a tab opened at the same address a day later is a new conversation. */
const REOPEN_MAX_MS = 24 * 60 * 60 * 1000;
/** Compressed bytes per tab, and in total: storage.local's quota is 10 MB and must also hold the pairing data. */
const MAX_BYTES_PER_TAB = 96 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const FLUSH_MS = 1000;

const keyOf = (tabId: number): string => `${KEY_PREFIX}${tabId}`;
const validTab = (tabId: number): boolean => Number.isInteger(tabId) && tabId >= 0;

let cachedHistoryDays: number | null = null;
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes[HISTORY_DAYS_KEY]) {
    const days = Number(changes[HISTORY_DAYS_KEY].newValue);
    cachedHistoryDays = Number.isFinite(days) && days >= 0 && days <= 365 ? days : DEFAULT_HISTORY_DAYS;
  }
});

/** The person's retention choice; cached in memory and synced via storage.onChanged (perf audit P-13). */
export async function historyDays(): Promise<number> {
  if (cachedHistoryDays !== null) return cachedHistoryDays;
  try {
    const stored = await chrome.storage.local.get(HISTORY_DAYS_KEY);
    const days = Number(stored[HISTORY_DAYS_KEY]);
    cachedHistoryDays = Number.isFinite(days) && days >= 0 && days <= 365 ? days : DEFAULT_HISTORY_DAYS;
    return cachedHistoryDays;
  } catch {
    return DEFAULT_HISTORY_DAYS;
  }
}

export async function setHistoryDays(days: number): Promise<void> {
  const clean = Number.isFinite(days) && days >= 0 && days <= 365 ? Math.round(days) : DEFAULT_HISTORY_DAYS;
  cachedHistoryDays = clean;
  await chrome.storage.local.set({ [HISTORY_DAYS_KEY]: clean });
  await pruneTranscripts();
}

/** In-memory working copy per tab, so a burst of steps is one compressed write. */
const cache = new Map<number, TranscriptEntry[]>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const chains = new Map<number, Promise<unknown>>();
/** Each tab's last http(s) address, stored with its conversation for a later restore. */
const urls = new Map<number, string>();

/**
 * Serialise work per tab: two appends must not read-modify-write over each other. The tab's entry in `chains` goes
 * once its last queued piece of work is done, so a tab id that is used once (every tab ever opened) leaves nothing behind.
 */
function enqueue<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(tabId) ?? Promise.resolve();
  const next = previous.then(work, work);
  const tail = next.catch(() => undefined);
  chains.set(tabId, tail);
  void tail.then(() => { if (chains.get(tabId) === tail) chains.delete(tabId); });
  return next;
}

async function entriesFor(tabId: number): Promise<TranscriptEntry[]> {
  const cached = cache.get(tabId);
  if (cached) return cached;
  const key = keyOf(tabId);
  const stored = await chrome.storage.local.get(key).catch((): Record<string, unknown> => ({}));
  const record = stored[key] as StoredTranscript | undefined;
  if (record?.url && !urls.has(tabId)) urls.set(tabId, record.url);
  const entries = await decodeEntries(record);
  const pruned = pruneEntries(entries, { days: await historyDays() });
  cache.set(tabId, pruned);
  return pruned;
}

function scheduleFlush(tabId: number): void {
  if (timers.has(tabId)) return;
  timers.set(tabId, setTimeout(() => {
    timers.delete(tabId);
    void flush(tabId);
  }, FLUSH_MS));
}

async function flush(tabId: number): Promise<void> {
  const entries = cache.get(tabId);
  if (!entries) return;
  const days = await historyDays();
  const kept = pruneEntries(entries, { days });
  cache.set(tabId, kept);
  const key = keyOf(tabId);
  if (days === 0 || kept.length === 0) {
    await chrome.storage.local.remove(key).catch(() => {});
    return;
  }
  const url = urls.get(tabId);
  const recordOf = (payload: Pick<StoredTranscript, 'gz' | 'plain'>): StoredTranscript => (
    { v: TRANSCRIPT_VERSION, tabId, updatedAt: Date.now(), ...(url ? { url } : {}), ...payload });
  let payload = await encodeEntries(kept);
  // Over the per-tab budget: keep the newest that fit rather than dropping the transcript.
  let fit = kept;
  while (storedBytes(recordOf(payload)) > MAX_BYTES_PER_TAB && fit.length > 20) {
    fit = fit.slice(Math.ceil(fit.length / 4));
    payload = await encodeEntries(fit);
  }
  if (fit !== kept) cache.set(tabId, fit);
  const record = recordOf(payload);
  try {
    await chrome.storage.local.set({ [key]: record });
  } catch {
    // Out of quota: give up the oldest other tab and try once more.
    const others = (await storedTranscripts().catch(() => [])).filter((item) => item.key !== key);
    await dropOldest(others).catch(() => {});
    await chrome.storage.local.set({ [key]: record }).catch(() => {});
  }
}

/** Write what is still debounced for this tab now. */
async function flushNow(tabId: number): Promise<void> {
  const timer = timers.get(tabId);
  if (timer) { clearTimeout(timer); timers.delete(tabId); }
  await flush(tabId).catch(() => {});
}

// ─── A new browser session (tab ids are reused after a restart) ───────────────

let booted: Promise<void> | null = null;

/** Once per browser session, before any read or write: see the file comment. */
function ensureBoot(): Promise<void> {
  booted ??= (async () => {
    const flag = await chrome.storage.session.get(BOOT_KEY).catch((): Record<string, unknown> => ({}));
    if (flag[BOOT_KEY]) return;
    const tabs = await chrome.tabs.query({}).catch((): chrome.tabs.Tab[] => []);
    const live = new Map(tabs.filter((t) => t.id !== undefined).map((t) => [t.id as number, t]));
    // A record stays with its tab only when that tab is still there at the same address (an extension reload, not
    // a restart). Everything else is a closed conversation waiting for its tab to come back.
    for (const { key, record } of await storedTranscripts()) {
      const tab = live.get(record.tabId);
      const tabUrl = tab?.url ? redactUrl(tab.url) : undefined;
      const same = tab && restoreKey(tabUrl) !== null && restoreKey(tabUrl) === restoreKey(record.url);
      if (!same) await moveToClosed(key, record, record.updatedAt ?? Date.now());
    }
    const maxAgeMs = (await historyDays()) * 86_400_000;
    const taken = new Set<string>();
    // One read of the whole store for every tab below, not one per open tab (a restored browser has dozens).
    // `taken` keeps a record from being given to two tabs, which is all a second read would have told us.
    const { stored, closed } = await storedAndClosed();
    const kept = new Set(stored.map((item) => item.record.tabId));
    for (const tab of live.values()) {
      if (tab.id === undefined || kept.has(tab.id)) continue;
      // Tabs Chrome restored at start: any age within the retention (they come back however long Chrome was shut).
      await restoreInto(tab.id, tab.url ? redactUrl(tab.url) : undefined, { maxAgeMs, taken, closed });
    }
    await chrome.storage.session.set({ [BOOT_KEY]: Date.now() }).catch(() => {});
  })().catch(() => {});
  return booted;
}

async function moveToClosed(key: string, record: StoredTranscript, closedAt: number): Promise<void> {
  await chrome.storage.local.remove(key).catch(() => {});
  if (!record.url) return; // No address to recognise its tab by: it can never come back.
  await chrome.storage.local.set({ [`${CLOSED_PREFIX}${closedAt}_${record.tabId}`]: { ...record, closedAt } }).catch(() => {});
}

async function restoreInto(
  tabId: number,
  url: string | undefined,
  { maxAgeMs, taken, closed }: { maxAgeMs: number; taken?: Set<string>; closed?: Item[] },
): Promise<boolean> {
  const chosen = pickClosed(closed ?? await closedTranscripts(), url, { maxAgeMs, taken });
  if (!chosen) return false;
  taken?.add(chosen.key);
  const { closedAt: _closed, ...record } = chosen.record;
  await chrome.storage.local.set({ [keyOf(tabId)]: { ...record, tabId, updatedAt: Date.now() } });
  await chrome.storage.local.remove(chosen.key).catch(() => {});
  cache.delete(tabId);
  if (record.url) urls.set(tabId, record.url);
  return true;
}

// ─── The tab's life ──────────────────────────────────────────────────────────

/** The tab's address changed; kept redacted with its conversation so a restore can find it without persisting query secrets (SEC M-3). */
export function noteTabUrl(tabId: number, url: string | undefined): void {
  if (validTab(tabId) && restoreKey(url)) urls.set(tabId, redactUrl(url as string));
}

/** The tab closed: its conversation is put aside for a restore and shown for no tab id. */
export async function closeTranscript(tabId: number): Promise<void> {
  if (!validTab(tabId)) return;
  await ensureBoot();
  await enqueue(tabId, async () => {
    await flushNow(tabId);
    const key = keyOf(tabId);
    const stored = await chrome.storage.local.get(key).catch((): Record<string, unknown> => ({}));
    const record = stored[key] as StoredTranscript | undefined;
    if (record) await moveToClosed(key, { ...record, url: urls.get(tabId) ?? record.url }, Date.now());
    cache.delete(tabId);
    urls.delete(tabId);
  }).catch(() => {});
}

/**
 * A tab appeared at an address (Ctrl+Shift+T, "Reopen closed tab"): if a tab at that address closed within a day,
 * this is that tab and it gets its conversation back. The caller rules out tabs opened by a site or by an agent.
 */
export async function reopenTranscript(tabId: number, url: string | undefined): Promise<boolean> {
  const safeUrl = url ? redactUrl(url) : undefined;
  if (!validTab(tabId) || !restoreKey(safeUrl)) return false;
  await ensureBoot();
  return enqueue(tabId, async () => {
    const key = keyOf(tabId);
    const stored = await chrome.storage.local.get(key).catch((): Record<string, unknown> => ({}));
    if (stored[key] || cache.get(tabId)?.length) return false;
    return restoreInto(tabId, safeUrl, { maxAgeMs: REOPEN_MAX_MS });
  }).catch(() => false);
}

/** Chrome swapped one tab for another (prerender, discard): same tab to the person, so the same conversation. */
export async function replaceTranscriptTab(addedTabId: number, removedTabId: number): Promise<void> {
  if (!validTab(addedTabId) || !validTab(removedTabId)) return;
  await ensureBoot();
  await enqueue(removedTabId, async () => {
    await flushNow(removedTabId);
    const from = keyOf(removedTabId);
    const stored = await chrome.storage.local.get(from).catch((): Record<string, unknown> => ({}));
    const record = stored[from] as StoredTranscript | undefined;
    if (record) {
      await chrome.storage.local.set({ [keyOf(addedTabId)]: { ...record, tabId: addedTabId } });
      await chrome.storage.local.remove(from).catch(() => {});
    }
    cache.delete(removedTabId);
    cache.delete(addedTabId);
    const url = urls.get(removedTabId);
    urls.delete(removedTabId);
    if (url && !urls.has(addedTabId)) urls.set(addedTabId, url);
  }).catch(() => {});
}

/** Add one entry and let the debounce write it. Never throws: the panel must not break over history. */
export async function appendTranscript(tabId: number, entry: TranscriptEntry): Promise<void> {
  if (!validTab(tabId)) return;
  await ensureBoot();
  await enqueue(tabId, async () => {
    const entries = await entriesFor(tabId);
    // The worker may have woken after the tab navigated: learn its address once, for a later restore.
    if (!urls.has(tabId)) noteTabUrl(tabId, (await chrome.tabs.get(tabId).catch(() => null))?.url);
    entries.push(entry);
    scheduleFlush(tabId);
  }).catch(() => {});
}

export async function readTranscript(tabId: number): Promise<TranscriptEntry[]> {
  if (!validTab(tabId)) return [];
  await ensureBoot();
  return enqueue(tabId, () => entriesFor(tabId)).catch(() => []);
}

export async function clearTranscript(tabId: number): Promise<void> {
  if (!validTab(tabId)) return;
  cache.delete(tabId);
  const timer = timers.get(tabId);
  if (timer) { clearTimeout(timer); timers.delete(tabId); }
  await chrome.storage.local.remove(keyOf(tabId)).catch(() => {});
}

// ─── Retention ───────────────────────────────────────────────────────────────

type Item = { key: string; record: StoredTranscript };

const itemsWith = (all: Record<string, unknown>, prefix: string): Item[] => Object.keys(all)
  .filter((key) => key.startsWith(prefix))
  .map((key) => ({ key, record: all[key] as StoredTranscript }))
  .filter((item) => item.record && typeof item.record === 'object');

async function readEverything(): Promise<Record<string, unknown>> {
  try {
    // Use getKeys() when available (Chrome 130+) so bridgeToken and other unrelated keys are never read here (SEC M-3).
    const area = chrome.storage.local as chrome.storage.LocalStorageArea & { getKeys?: () => Promise<string[]> };
    if (typeof area.getKeys === 'function') {
      const keys = (await area.getKeys()).filter((k) => k.startsWith(KEY_PREFIX) || k.startsWith(CLOSED_PREFIX));
      return keys.length ? await chrome.storage.local.get(keys) : {};
    }
    return await chrome.storage.local.get(null);
  } catch {
    return {};
  }
}

/** Conversations of open tabs. */
const storedTranscripts = async (): Promise<Item[]> => itemsWith(await readEverything(), KEY_PREFIX);
/** Conversations of closed tabs, waiting for a restore. */
const closedTranscripts = async (): Promise<Item[]> => itemsWith(await readEverything(), CLOSED_PREFIX);
/** Both lists from one read of the store. */
async function storedAndClosed(): Promise<{ stored: Item[]; closed: Item[] }> {
  const all = await readEverything();
  return { stored: itemsWith(all, KEY_PREFIX), closed: itemsWith(all, CLOSED_PREFIX) };
}

async function dropOldest(candidates: Item[]): Promise<void> {
  const oldest = candidates.sort((a, b) => (a.record.updatedAt ?? 0) - (b.record.updatedAt ?? 0))[0];
  if (oldest) await chrome.storage.local.remove(oldest.key);
}

/** Drop what is older than the retention window and keep the whole store under its byte budget. */
export async function pruneTranscripts(now = Date.now()): Promise<void> {
  await ensureBoot();
  const days = await historyDays();
  // Write what is still debounced first: pruning must not drop a conversation waiting to be saved.
  for (const tabId of [...cache.keys()]) await flushNow(tabId);
  const { stored, closed } = await storedAndClosed();
  const items = [...stored, ...closed];
  let total = 0;
  const kept: Item[] = [];
  for (const item of items) {
    const entries = await decodeEntries(item.record);
    const pruned = pruneEntries(entries, { now, days });
    if (pruned.length === 0) {
      await chrome.storage.local.remove(item.key).catch(() => {});
      continue;
    }
    let record = item.record;
    if (pruned.length !== entries.length) {
      record = { ...item.record, gz: undefined, plain: undefined, updatedAt: now, ...(await encodeEntries(pruned)) };
      await chrome.storage.local.set({ [item.key]: record }).catch(() => {});
    }
    total += storedBytes(record);
    kept.push({ key: item.key, record });
  }
  // Over the total budget: closed tabs go before open ones, the least recently updated first.
  const order = (item: Item) => (item.key.startsWith(CLOSED_PREFIX) ? 0 : 1);
  for (const item of kept.sort((a, b) => order(a) - order(b) || (a.record.updatedAt ?? 0) - (b.record.updatedAt ?? 0))) {
    if (total <= MAX_TOTAL_BYTES) break;
    total -= storedBytes(item.record);
    await chrome.storage.local.remove(item.key).catch(() => {});
  }
  // What is on disk is the truth now: drop working copies so a read never returns pruned entries.
  cache.clear();
}

/** Exposed for the unit tests and the diagnostics in the panel. */
export const limits = { MAX_BYTES_PER_TAB, MAX_TOTAL_BYTES, FLUSH_MS, REOPEN_MAX_MS };
/** Tabs with work still queued (the unit tests check it drains to zero). */
export const queuedTabs = (): number => chains.size;
