/**
 * What the page logged and requested, for an agent debugging the person's own
 * app: `page_console` and `page_network` (docs/TOOL_CONTRACT.md, ROADMAP 0.5.2).
 *
 * Read-only, from the debugger connection BrowserZap already holds while it
 * acts on a tab. Kept per tab, in memory, bounded; cleared when the tab
 * closes. Never logged anywhere: like page text, it goes to the agent only.
 *
 *   - network: every request of the page (method, URL, type, status, timing,
 *     size, failure). Headers, cookies and bodies are never read. The query
 *     string is kept only for requests to the page's own origin; other origins
 *     show origin + path.
 *   - console: console.* calls, uncaught exceptions and the browser's own
 *     messages (failed loads, CSP, deprecations). Console calls need the
 *     debugger's Runtime domain, which some bot-detection scripts can notice,
 *     so it is turned on only for a tab whose console an agent asks for. Chrome
 *     then replays what the page logged before.
 */

import { isInjectedOrStreaming, requestPathMatches } from './request-filter';

const MAX_CONSOLE = 300;
const MAX_REQUESTS = 400;
const TEXT_MAX = 500;
const URL_MAX = 500;

export interface ConsoleEntry {
  level: 'error' | 'warning' | 'info' | 'log' | 'debug';
  source: 'console' | 'exception' | 'browser';
  text: string;
  url?: string;
  line?: number;
  at: number;
}

export interface RequestEntry {
  method: string;
  url: string;
  type: string;
  status: number | null;
  statusText?: string;
  mimeType?: string;
  failed?: string;
  fromCache?: boolean;
  durationMs: number | null;
  sizeBytes: number | null;
  at: number;
}

interface Inflight {
  entry: RequestEntry;
  startedTs: number;
  /** Listed once its response arrived: a page that never reads a body never gets loadingFinished. */
  listed: boolean;
}

interface TabLog {
  console: ConsoleEntry[];
  requests: RequestEntry[];
  inflight: Map<string, Inflight>;
  droppedConsole: number;
  droppedRequests: number;
}

const logs = new Map<number, TabLog>();
/** Tabs whose Runtime domain is on (reset when the debugger detaches). */
const consoleOn = new Set<number>();

function logFor(tabId: number): TabLog {
  let log = logs.get(tabId);
  if (!log) {
    log = { console: [], requests: [], inflight: new Map(), droppedConsole: 0, droppedRequests: 0 };
    logs.set(tabId, log);
  }
  return log;
}

function clip(text: string, max = TEXT_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Same origin as the document: keep the query. Elsewhere: origin + path. */
export function requestUrl(raw: string, documentUrl?: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return `${u.protocol}…`;
    let same = false;
    try { same = Boolean(documentUrl) && new URL(documentUrl!).origin === u.origin; } catch { same = false; }
    return clip(same ? `${u.origin}${u.pathname}${u.search}` : `${u.origin}${u.pathname}`, URL_MAX);
  } catch {
    return '(unparsable url)';
  }
}

interface RemoteObject { type?: string; subtype?: string; value?: unknown; description?: string; unserializableValue?: string }

/** console.log("a", 1, obj) → `a 1 Object` — values the page passed, as text. */
export function consoleText(args: RemoteObject[] = []): string {
  return clip(args.map((a) => {
    if (a.type === 'string') return String(a.value ?? '');
    if (a.unserializableValue) return a.unserializableValue;
    if (a.value !== undefined && a.type !== 'object') return String(a.value);
    return a.description ?? a.type ?? '';
  }).join(' '));
}

const LEVEL: Record<string, ConsoleEntry['level']> = {
  error: 'error', assert: 'error', warning: 'warning', warn: 'warning',
  info: 'info', log: 'log', debug: 'debug', verbose: 'debug', trace: 'log', dir: 'log', table: 'log',
};

function pushConsole(log: TabLog, entry: ConsoleEntry): void {
  log.console.push(entry);
  if (log.console.length > MAX_CONSOLE) {
    log.console.splice(0, log.console.length - MAX_CONSOLE);
    log.droppedConsole++;
  }
}

function list(log: TabLog, inflight: Inflight): void {
  if (inflight.listed) return;
  inflight.listed = true;
  log.requests.push(inflight.entry);
  if (log.requests.length > MAX_REQUESTS) {
    log.requests.splice(0, log.requests.length - MAX_REQUESTS);
    log.droppedRequests++;
  }
}

function duration(inflight: Inflight, ts?: number): number | null {
  return typeof ts === 'number' && inflight.startedTs ? Math.max(0, Math.round((ts - inflight.startedTs) * 1000)) : inflight.entry.durationMs;
}

function finish(log: TabLog, requestId: string, update: Partial<RequestEntry>, ts?: number): void {
  const inflight = log.inflight.get(requestId);
  if (!inflight) return;
  log.inflight.delete(requestId);
  Object.assign(inflight.entry, update, { durationMs: duration(inflight, ts) });
  list(log, inflight);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined || !params) return;
  const p = params as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (method.startsWith('Network.')) {
    const log = logFor(tabId);
    if (method === 'Network.requestWillBeSent') {
      if (p.redirectResponse && log.inflight.has(p.requestId)) {
        finish(log, p.requestId, { status: Number(p.redirectResponse.status) || null, statusText: clip(String(p.redirectResponse.statusText ?? ''), 80) || undefined }, p.timestamp);
      }
      log.inflight.set(p.requestId, {
        listed: false,
        startedTs: Number(p.timestamp) || 0,
        entry: {
          method: String(p.request?.method ?? 'GET'),
          url: requestUrl(String(p.request?.url ?? ''), p.documentURL),
          type: String(p.type ?? 'Other'),
          status: null,
          durationMs: null,
          sizeBytes: null,
          at: Date.now(),
        },
      });
    } else if (method === 'Network.responseReceived') {
      const inflight = log.inflight.get(p.requestId);
      if (!inflight) return;
      inflight.entry.status = Number(p.response?.status) || null;
      const statusText = clip(String(p.response?.statusText ?? ''), 80);
      if (statusText) inflight.entry.statusText = statusText;
      if (p.response?.mimeType) inflight.entry.mimeType = clip(String(p.response.mimeType), 80);
      if (p.response?.fromDiskCache || p.response?.fromServiceWorker || p.response?.fromPrefetchCache) inflight.entry.fromCache = true;
      inflight.entry.durationMs = duration(inflight, p.timestamp);
      list(log, inflight);
    } else if (method === 'Network.loadingFinished') {
      finish(log, p.requestId, { sizeBytes: Number(p.encodedDataLength) || 0 }, p.timestamp);
    } else if (method === 'Network.loadingFailed') {
      finish(log, p.requestId, { failed: clip(String(p.canceled ? 'canceled' : (p.blockedReason ? `blocked: ${p.blockedReason}` : p.errorText ?? 'failed')), 120) }, p.timestamp);
    }
    return;
  }
  if (method === 'Runtime.consoleAPICalled') {
    const frame = p.stackTrace?.callFrames?.[0];
    pushConsole(logFor(tabId), {
      level: LEVEL[String(p.type)] ?? 'log',
      source: 'console',
      text: consoleText(p.args),
      ...(frame?.url ? { url: requestUrl(frame.url, frame.url), line: Number(frame.lineNumber) + 1 } : {}),
      at: typeof p.timestamp === 'number' ? Math.round(p.timestamp) : Date.now(),
    });
  } else if (method === 'Runtime.exceptionThrown') {
    const d = p.exceptionDetails ?? {};
    pushConsole(logFor(tabId), {
      level: 'error',
      source: 'exception',
      text: clip(String(d.exception?.description ?? d.text ?? 'Uncaught exception')),
      ...(d.url ? { url: requestUrl(d.url, d.url), line: Number(d.lineNumber) + 1 } : {}),
      at: Date.now(),
    });
  } else if (method === 'Log.entryAdded') {
    const e = p.entry ?? {};
    pushConsole(logFor(tabId), {
      level: LEVEL[String(e.level)] ?? 'info',
      source: 'browser',
      text: clip(String(e.text ?? '')),
      ...(e.url ? { url: requestUrl(e.url, e.url), line: typeof e.lineNumber === 'number' ? e.lineNumber + 1 : undefined } : {}),
      at: typeof e.timestamp === 'number' ? Math.round(e.timestamp) : Date.now(),
    });
  }
});

/** The debugger was just attached: the browser's own messages are always collected (no page-visible effect). */
export async function startDevlog(tabId: number, send: (method: string) => Promise<unknown>): Promise<void> {
  logFor(tabId);
  await send('Log.enable').catch(() => {});
}

/** Turn on console capture for this tab (Runtime domain); Chrome replays what was logged before. */
export async function enableConsole(tabId: number, send: (method: string) => Promise<unknown>): Promise<boolean> {
  if (consoleOn.has(tabId)) return false;
  await send('Runtime.enable');
  consoleOn.add(tabId);
  return true;
}

export function devlogDetached(tabId: number): void {
  consoleOn.delete(tabId);
  // Requests still in flight will never finish on this connection.
  logs.get(tabId)?.inflight.clear();
}

chrome.tabs.onRemoved.addListener((tabId) => {
  logs.delete(tabId);
  consoleOn.delete(tabId);
});

export interface ConsoleQuery { level?: 'all' | 'error' | 'warning'; contains?: string; limit?: number; clear?: boolean }
export interface NetworkQuery { failedOnly?: boolean; types?: string[]; urlContains?: string; sinceMs?: number; limit?: number; clear?: boolean }
export function readConsole(tabId: number, q: ConsoleQuery = {}): { entries: ConsoleEntry[]; total: number; dropped: number } {
  const log = logFor(tabId);
  const needle = q.contains?.toLowerCase();
  const match = log.console.filter((e) => (
    (q.level === 'error' ? e.level === 'error' : q.level === 'warning' ? e.level === 'error' || e.level === 'warning' : true) &&
    (!needle || e.text.toLowerCase().includes(needle))
  ));
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const out = { entries: match.slice(-limit), total: match.length, dropped: log.droppedConsole };
  if (q.clear) {
    log.console = [];
    log.droppedConsole = 0;
  }
  return out;
}

export function readNetwork(tabId: number, q: NetworkQuery = {}): { requests: RequestEntry[]; total: number; inflight: number; dropped: number } {
  const log = logFor(tabId);
  const needle = q.urlContains?.toLowerCase();
  const types = q.types?.length ? new Set(q.types.map((t) => t.toLowerCase())) : null;
  const match = log.requests.filter((r) => (
    // A security suite's long-poll is not the page's own request (D-32).
    !isInjectedOrStreaming(r.url, r.type) &&
    (!q.sinceMs || r.at >= q.sinceMs) &&
    (!q.failedOnly || Boolean(r.failed) || (r.status !== null && r.status >= 400)) &&
    (!types || types.has(r.type.toLowerCase())) &&
    (!needle || r.url.toLowerCase().includes(needle))
  ));
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const waiting = [...log.inflight.values()].filter((i) => !i.listed).length;
  const out = { requests: match.slice(-limit), total: match.length, inflight: waiting, dropped: log.droppedRequests };
  if (q.clear) {
    log.requests = [];
    log.droppedRequests = 0;
  }
  return out;
}

export interface RequestQuery {
  /** HTTP method, case-insensitive. Any method when omitted. */
  method?: string;
  /** A fragment of the request's path (never its query), case-insensitive. */
  pathContains: string;
  /** Only requests started at or after this time (Date.now()). */
  sinceMs?: number;
}

export interface RequestMatch {
  /** The newest matching request that has an answer (a status or a failure). */
  done?: RequestEntry;
  /** Matching requests still waiting for an answer. */
  waiting: number;
  /** How many matching requests were seen at all. */
  seen: number;
}

/** The path of a stored URL, which may be origin + path or origin + path + query. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Wait-for-a-request support: did a request matching this method and path
 * finish, and is one still waiting? Path only — a query string is never matched,
 * and a `*` in the pattern is the wildcard the recorder writes for an id.
 */
export function findRequests(tabId: number, q: RequestQuery): RequestMatch {
  const log = logFor(tabId);
  const method = q.method?.toUpperCase();
  const since = q.sinceMs ?? 0;
  const matches = (entry: RequestEntry): boolean => (
    entry.at >= since &&
    (!method || entry.method.toUpperCase() === method) &&
    requestPathMatches(pathOf(entry.url), q.pathContains)
  );
  const finished = log.requests.filter(matches);
  // A listed request is already in `requests`; only unlisted ones are still waiting.
  const unlisted = [...log.inflight.values()].filter((i) => !i.listed && matches(i.entry)).map((i) => i.entry);
  const done = finished.filter((entry) => entry.status !== null || entry.failed).pop();
  return { ...(done ? { done } : {}), waiting: unlisted.length, seen: finished.length + unlisted.length };
}
