/**
 * The conversation shown in the side panel, kept per tab so closing the panel
 * (or Chrome) does not lose it. Pure codec + pruning only: the storage side is
 * background/transcripts.ts, so the same rules can be unit-tested in Node.
 *
 * Stored gzipped (base64) in chrome.storage.local. Per-tab, compressed, bounded:
 * a transcript is a record of what the person and their agent said, never a form
 * value, and it never leaves this computer (docs/DECISIONS.md D-0.8-7).
 */

export type TranscriptKind = 'person' | 'agent' | 'step' | 'system';

export interface TranscriptEntry {
  /** When it happened (ms since epoch); doubles as the sort key. */
  t: number;
  kind: TranscriptKind;
  /** person: what the person typed. Every other kind: the wire action name. */
  text?: string;
  action?: string;
  details?: string;
  session?: string;
  status?: 'pending' | 'success' | 'error';
}

export interface StoredTranscript {
  v: number;
  tabId: number;
  updatedAt: number;
  /** base64(gzip(JSON entries)) — the normal form. */
  gz?: string;
  /** Uncompressed JSON, only when gzip is unavailable. */
  plain?: string;
  /** The tab's last http(s) address: a tab restored at that address gets this conversation back. */
  url?: string;
  /** Set once the tab closed: the record waits for a restore and is never shown for a tab id again. */
  closedAt?: number;
}

/** The address a restore is matched on: the page, without the fragment. */
export function restoreKey(url: string | undefined): string | null {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Which closed conversation a tab that came back takes: the most recently closed one at the same address, closed
 * within maxAgeMs. Each closed conversation goes to one tab at most (`taken`).
 */
export function pickClosed<T extends { key: string; record: StoredTranscript }>(
  closed: T[], url: string | undefined, { now = Date.now(), maxAgeMs, taken = new Set<string>() }: { now?: number; maxAgeMs: number; taken?: Set<string> },
): T | null {
  const want = restoreKey(url);
  if (!want) return null;
  return closed
    .filter((c) => !taken.has(c.key) && restoreKey(c.record.url) === want
      && typeof c.record.closedAt === 'number' && now - c.record.closedAt <= maxAgeMs)
    .sort((a, b) => (b.record.closedAt ?? 0) - (a.record.closedAt ?? 0))[0] ?? null;
}

export const TRANSCRIPT_VERSION = 1;
/** Per tab: enough to show a working session, small enough for the 10 MB storage.local quota. */
export const MAX_ENTRIES_PER_TAB = 200;
export const MAX_TEXT_CHARS = 2000;

const isEntry = (value: unknown): value is TranscriptEntry => {
  if (!value || typeof value !== 'object') return false;
  const e = value as TranscriptEntry;
  return typeof e.t === 'number' && Number.isFinite(e.t)
    && (e.kind === 'person' || e.kind === 'agent' || e.kind === 'step' || e.kind === 'system');
};

const clip = (text: unknown): string | undefined => {
  if (typeof text !== 'string') return undefined;
  const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, MAX_TEXT_CHARS) : undefined;
};

/** Same entry with the fields the panel needs, trimmed to the caps. */
export function normalizeEntry(entry: TranscriptEntry): TranscriptEntry | null {
  if (!isEntry(entry)) return null;
  const text = clip(entry.text);
  const action = clip(entry.action);
  const details = clip(entry.details);
  if (entry.kind === 'person' && !text) return null;
  if (entry.kind !== 'person' && !action) return null;
  return {
    t: Math.round(entry.t),
    kind: entry.kind,
    ...(text ? { text } : {}),
    ...(action ? { action } : {}),
    ...(details ? { details } : {}),
    ...(typeof entry.session === 'string' && entry.session ? { session: entry.session } : {}),
    ...(entry.status === 'pending' || entry.status === 'success' || entry.status === 'error' ? { status: entry.status } : {}),
  };
}

/** Drop what is older than the retention window and keep the newest `max` entries. */
export function pruneEntries(entries: TranscriptEntry[], { now = Date.now(), days = 7, max = MAX_ENTRIES_PER_TAB } = {}): TranscriptEntry[] {
  if (days <= 0) return [];
  const cutoff = now - days * 86_400_000;
  // A clock that went backwards must not erase a conversation: keep what is merely "in the future".
  return entries.filter((e) => e.t >= cutoff).slice(-max);
}

/** Newest last, duplicates (same moment and words) removed. Used when live and stored lists meet. */
export function mergeEntries(...lists: TranscriptEntry[][]): TranscriptEntry[] {
  const byKey = new Map<string, TranscriptEntry>();
  for (const entry of lists.flat()) {
    if (!isEntry(entry)) continue;
    const key = `${entry.t}|${entry.kind}|${entry.text ?? ''}|${entry.action ?? ''}|${entry.details ?? ''}`;
    if (!byKey.has(key)) byKey.set(key, entry);
  }
  return [...byKey.values()].sort((a, b) => a.t - b.t);
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function gzip(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return toBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
}

async function gunzip(text: string): Promise<string> {
  const bytes = fromBase64(text);
  const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** Plain JSON when the browser has no CompressionStream: older, but never a lost conversation. */
export async function encodeEntries(entries: TranscriptEntry[]): Promise<Pick<StoredTranscript, 'gz' | 'plain'>> {
  const json = JSON.stringify(entries);
  try {
    return { gz: await gzip(json) };
  } catch {
    return { plain: json };
  }
}

/** Anything unreadable is an empty conversation, never a crash: the key is repaired on the next write. */
export async function decodeEntries(stored: StoredTranscript | null | undefined): Promise<TranscriptEntry[]> {
  if (!stored || typeof stored !== 'object') return [];
  try {
    const json = typeof stored.gz === 'string' ? await gunzip(stored.gz) : stored.plain;
    if (typeof json !== 'string') return [];
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) => normalizeEntry(entry as TranscriptEntry)).filter((entry): entry is TranscriptEntry => entry !== null);
  } catch {
    return [];
  }
}

/** How many bytes a stored transcript takes in the quota (base64 is ~4/3 of the gzip size). */
export function storedBytes(stored: StoredTranscript | null | undefined): number {
  return typeof stored?.gz === 'string' ? stored.gz.length : typeof stored?.plain === 'string' ? stored.plain.length : 0;
}
