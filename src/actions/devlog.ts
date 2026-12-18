/**
 * What the page logged and requested, for an agent debugging the person's own
 * app: `page_console` and `page_network` (docs/TOOL_CONTRACT.md, ROADMAP 0.5.2),
 * and the detail behind one request for `page_request`, `page_stream`
 * and `page_har` (network-detail.ts, 0.9.1 network depth).
 *
 * Read-only, from the debugger connection BrowserZap already holds while it
 * acts on a tab. Kept per tab, in memory, bounded; cleared when the tab
 * closes. Never logged anywhere: like page text, it goes to the agent only.
 *
 * State, and who clears it (one owner per map):
 *   - `logs` (per tab: console ring, request list, inflight map, stream ring, body
 *     cache) — deleted on `chrome.tabs.onRemoved`. It deliberately survives a
 *     debugger detach, so an agent can still read what was captured before Chrome
 *     let go; only the requests that can never finish are dropped
 *     (`devlogDetached`).
 *   - `consoleOn` / `consoleEnabling` — one entry per tab with the Runtime domain
 *     on, and the enable in flight; both cleared on detach and on tab removal.
 *   - every ring is bounded (MAX_CONSOLE, MAX_REQUESTS, MAX_INFLIGHT, MAX_STREAMS,
 *     MAX_STREAM_MESSAGES, MAX_CACHED_BODIES), so nothing here grows without a cap.
 *
 *   - network: every request of the page (method, URL, type, status, timing,
 *     size, failure) plus its request and response headers, with the values of
 *     Authorization, Cookie and Set-Cookie replaced by "[redacted]" before they
 *     are stored. Bodies and post data are never read here: a body is fetched
 *     only when an agent asks for that one request (network-detail.ts).
 *   - streams: WebSocket frames and EventSource messages, in their own bounded
 *     ring. They are not the page's work for settle purposes (request-filter.ts)
 *     but they are exactly what an agent debugging a live app needs to see.
 *   - console: console.* calls, uncaught exceptions and the browser's own
 *     messages (failed loads, CSP, deprecations). Console calls need the
 *     debugger's Runtime domain, which some bot-detection scripts can notice,
 *     so it is turned on only for a tab whose console an agent asks for. Chrome
 *     then replays what the page logged before.
 */

import { onCdpEvent } from './cdp-events';
import { isInjectedOrStreaming, isStreamType, requestPathMatches } from './request-filter';
import { type RedactCount, redactHeaderValue, redactText, redactUrl } from './secret-redact';

const MAX_CONSOLE = 300;
const MAX_REQUESTS = 400;
/** Requests still waiting for an answer, kept for `page_network`. Beyond this the oldest is forgotten. */
const MAX_INFLIGHT = 300;
const TEXT_MAX = 500;
const URL_MAX = 500;

/**
 * Header values are the agent's evidence, not a place for credentials: a header
 * whose name is a credential (Authorization, Cookie, Set-Cookie, X-Api-Key,
 * X-CSRF-Token, …, see secret-redact.ts) loses its value, and a JWT or Bearer
 * credential inside any other value goes too, before anything is stored — so no
 * log, ring buffer, result or HAR export can carry one.
 */
/** Bound on one request's headers, per direction: pairs, name length, value length, total characters. */
const MAX_HEADER_PAIRS = 30;
const HEADER_NAME_MAX = 80;
const HEADER_VALUE_MAX = 200;
const HEADER_BUDGET = 2000;

/** Bound on the live traffic rings: connections, messages, and the text kept of each message. */
const MAX_STREAMS = 50;
const MAX_STREAM_MESSAGES = 200;
const STREAM_TEXT_MAX = 8 * 1024;
const STREAM_BINARY_PREFIX = 16;
/** Bytes of a binary frame sampled for its fingerprint (never the payload itself). */
const STREAM_HASH_SAMPLE = 4096;
/** A binary frame larger than this is described from its length, not decoded: the ring never holds the bytes. */
const DECODE_MAX_BYTES = 1024 * 1024;

/** Response bodies an agent asked for, kept for `page_har`: a few, each capped. */
const MAX_CACHED_BODIES = 10;
const BODY_CACHE_MAX = 64 * 1024;

/** CDP's own resource-timing fields, in ms (it reports -1 for the ones it does not have). */
const TIMING_KEYS = [
  'proxyStart', 'proxyEnd',
  'dnsStart', 'dnsEnd',
  'connectStart', 'connectEnd',
  'sslStart', 'sslEnd',
  'sendStart', 'sendEnd',
  'receiveHeadersStart', 'receiveHeadersEnd',
] as const;

type RawTiming = { [K in typeof TIMING_KEYS[number]]?: number };

/** HAR-style phases, in ms. -1 where Chrome did not report that phase. */
export interface RequestTiming {
  blocked: number;
  dns: number;
  connect: number;
  ssl: number;
  send: number;
  wait: number;
  receive: number;
}

export interface HeaderPair {
  name: string;
  value: string;
}

export interface ConsoleEntry {
  level: 'error' | 'warning' | 'info' | 'log' | 'debug';
  source: 'console' | 'exception' | 'browser';
  text: string;
  url?: string;
  line?: number;
  at: number;
}

/** The list entry `page_network` shows. Headers and the CDP request id stay out of it. */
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

/**
 * One captured request with everything the detail tools need. Never returned
 * whole to an agent: `page_network` projects the `RequestEntry` fields, and
 * `page_request` / `page_har` build their own bounded shape from it.
 */
export interface RequestRecord extends RequestEntry {
  /** Chrome's id for this request: what `Network.getResponseBody` takes. Opaque, no page data. */
  requestId: string;
  requestHeaders: HeaderPair[];
  responseHeaders: HeaderPair[];
  timing: RequestTiming;
  protocol?: string;
  /** Wall clock of the request, epoch ms, when Chrome reported one (HAR `startedDateTime`). */
  wallTime?: number;
  /** What set the request off (a script, a parser, a preflight), for HAR's `_initiator`. */
  initiator?: { type: string; url?: string; line?: number };
}

/** A WebSocket connection or an EventSource stream seen in this tab. */
export interface StreamConnection {
  /** Chrome's request id for the stream: opaque, and what a message's `connectionId` refers to. */
  id: string;
  kind: 'ws' | 'sse';
  url: string;
  openedAt: number;
  closedAt?: number;
  status?: number;
  /** Handshake request headers, redacted; a WebSocket's upgrade only. */
  handshakeHeaders?: HeaderPair[];
  responseHeaders?: HeaderPair[];
  messages: number;
  sent: number;
  received: number;
}

/** One WebSocket frame or EventSource message. Text is kept up to 8 KB, never a binary payload. */
export interface StreamMessage {
  kind: 'ws' | 'sse';
  connectionId: string;
  url: string;
  /** `sent` is page → server, `received` server → page, `server` an EventSource message (server → page). */
  direction: 'sent' | 'received' | 'server';
  at: number;
  /** WebSocket frame opcode: 1 text, 2 binary, 8 close, 9/10 ping/pong. Absent for EventSource. */
  opcode?: number;
  /** Text payload, truncated to 8 KB. A binary frame carries none. */
  text?: string;
  /** Length of the payload before truncation. */
  textLength?: number;
  truncated?: boolean;
  /** How many credential values were replaced with "[redacted]" in this message (secret-redact.ts). */
  redacted?: number;
  /** Binary frames: what was sent, never the bytes themselves. */
  binaryBytes?: number;
  /** Binary frames: the first 16 bytes as hex. */
  binaryPrefix?: string;
  /** Binary frames: an FNV-1a checksum of the first 4 KB, so repeats can be recognised. */
  fingerprint?: string;
  eventName?: string;
  eventId?: string;
}

export interface CachedBody {
  text: string;
  base64Encoded: boolean;
  truncated: boolean;
  at: number;
}

interface Inflight {
  record: RequestRecord;
  startedTs: number;
  /** Listed once its response arrived: a page that never reads a body never gets loadingFinished. */
  listed: boolean;
  raw?: RawTiming;
}

interface TabStreams {
  connections: Map<string, StreamConnection>;
  messages: StreamMessage[];
  dropped: number;
}

interface TabLog {
  console: ConsoleEntry[];
  requests: RequestRecord[];
  inflight: Map<string, Inflight>;
  droppedConsole: number;
  droppedRequests: number;
  streams: TabStreams;
  /** Response bodies an agent has asked for, newest last, at most MAX_CACHED_BODIES. */
  bodies: Map<string, CachedBody>;
}

const logs = new Map<number, TabLog>();
/** Tabs whose Runtime domain is on (reset when the debugger detaches). */
const consoleOn = new Set<number>();
/** The `Runtime.enable` in flight for a tab: Chrome replays its whole console on each
 * enable, so two page_console calls at once must not each trigger a replay. */
const consoleEnabling = new Map<number, Promise<void>>();

function logFor(tabId: number): TabLog {
  let log = logs.get(tabId);
  if (!log) {
    log = {
      console: [],
      requests: [],
      inflight: new Map(),
      droppedConsole: 0,
      droppedRequests: 0,
      streams: { connections: new Map(), messages: [], dropped: 0 },
      bodies: new Map(),
    };
    logs.set(tabId, log);
  }
  return log;
}

function clip(text: string, max = TEXT_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Cut a payload to its bound without touching its whitespace: a frame's text is evidence as it is. */
function truncate(text: string, max = STREAM_TEXT_MAX): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** Same origin as the document: keep the query. Elsewhere: origin + path. */
export function requestUrl(raw: string, documentUrl?: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return `${u.protocol}…`;
    let same = false;
    try { same = Boolean(documentUrl) && new URL(documentUrl!).origin === u.origin; } catch { same = false; }
    // A same-origin query keeps its names, and loses the values of credential parameters (?token=, ?code=, ?key=).
    // Off the page's origin only the path stays, and a token can sit in a path too (/verify/eyJ…): the same scan as above.
    return clip(redactUrl(same ? `${u.origin}${u.pathname}${u.search}` : `${u.origin}${u.pathname}`), URL_MAX);
  } catch {
    return '(unparsable url)';
  }
}

/**
 * What set a request off — a script, the parser, a preflight — from CDP's
 * initiator object. Only the kind, the URL (origin + path off the page's own
 * origin, as everywhere else here) and the line are kept: a stack of page
 * objects is not worth the memory and says nothing extra.
 */
function initiatorOf(raw: unknown, documentUrl?: string): RequestRecord['initiator'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const type = clip(String(src.type ?? ''), 20);
  if (!type) return undefined;
  const url = src.url ? requestUrl(String(src.url), documentUrl) : '';
  const line = Number(src.lineNumber);
  return {
    type,
    ...(url ? { url } : {}),
    ...(Number.isFinite(line) && line >= 0 ? { line: Math.round(line) + 1 } : {}),
  };
}

/**
 * Headers as stored pairs, with the four credential-bearing ones redacted and
 * the whole set bounded. This runs before anything is kept, so an unredacted
 * value has no way into a buffer, a result or an export.
 */
function redactHeaders(raw: unknown): HeaderPair[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: HeaderPair[] = [];
  let used = 0;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (out.length >= MAX_HEADER_PAIRS) break;
    const plain = name.trim();
    if (!plain) continue;
    const text = clip(redactHeaderValue(plain, String(value ?? '')), HEADER_VALUE_MAX);
    used += plain.length + text.length;
    if (used > HEADER_BUDGET) break;
    out.push({ name: clip(plain, HEADER_NAME_MAX), value: text });
  }
  return out;
}

function pickTiming(raw: unknown): RawTiming | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: RawTiming = {};
  let any = false;
  for (const key of TIMING_KEYS) {
    const value = Number(src[key]);
    if (Number.isFinite(value) && value >= 0) {
      out[key] = value;
      any = true;
    }
  }
  return any ? out : undefined;
}

function emptyTiming(): RequestTiming {
  return { blocked: -1, dns: -1, connect: -1, ssl: -1, send: 0, wait: 0, receive: 0 };
}

/** Chrome's phases → HAR's phases. `receive` is what is left of the whole request. */
function timingOf(raw: RawTiming | undefined, totalMs: number | null): RequestTiming {
  if (!raw) return emptyTiming();
  const span = (start: number | undefined, end: number | undefined): number => (
    typeof start === 'number' && typeof end === 'number' && end >= start ? Math.round(end - start) : -1
  );
  const dns = span(raw.dnsStart, raw.dnsEnd);
  const connect = span(raw.connectStart, raw.connectEnd);
  const ssl = span(raw.sslStart, raw.sslEnd);
  const send = Math.max(0, span(raw.sendStart, raw.sendEnd));
  const wait = Math.max(0, span(raw.sendEnd, raw.receiveHeadersEnd));
  const measured = Math.max(0, dns) + Math.max(0, connect) + send + wait;
  const receive = totalMs === null ? 0 : Math.max(0, Math.round(totalMs - measured));
  return { blocked: 0, dns, connect, ssl, send, wait, receive };
}

/** How much of a frame, SSE message or console line is scanned for credentials; the kept copy is far shorter. */
const STREAM_SCAN_MAX = 64 * 1024;

interface RemoteObject { type?: string; subtype?: string; value?: unknown; description?: string; unserializableValue?: string }

/** console.log("a", 1, obj) → `a 1 Object` — values the page passed, as text. */
export function consoleText(args: RemoteObject[] = []): string {
  // Redacted like a body: console.log(jwt) and a logged config object are as likely to carry a token.
  return clip(redactText(args.map((a) => {
    if (a.type === 'string') return String(a.value ?? '');
    if (a.unserializableValue) return a.unserializableValue;
    if (a.value !== undefined && a.type !== 'object') return String(a.value);
    return a.description ?? a.type ?? '';
  }).join(' ').slice(0, STREAM_SCAN_MAX)));
}

const LEVEL: Record<string, ConsoleEntry['level']> = {
  error: 'error', assert: 'error', warning: 'warning', warn: 'warning',
  info: 'info', log: 'log', debug: 'debug', verbose: 'debug', trace: 'log', dir: 'log', table: 'log',
};

/** How far back a replayed console entry is looked for (A11: Chrome replays its console when capture is turned on again). */
const REPLAY_DEDUPE_WINDOW = 50;

function pushConsole(log: TabLog, entry: ConsoleEntry): void {
  // Turning capture on again after a re-attach makes Chrome replay what it still holds: the same entry, same time.
  for (let i = log.console.length - 1, seen = 0; i >= 0 && seen < REPLAY_DEDUPE_WINDOW; i--, seen++) {
    const old = log.console[i];
    if (old.at === entry.at && old.text === entry.text && old.level === entry.level && old.source === entry.source) return;
  }
  log.console.push(entry);
  if (log.console.length > MAX_CONSOLE) {
    log.console.splice(0, log.console.length - MAX_CONSOLE);
    log.droppedConsole++;
  }
}

function list(log: TabLog, inflight: Inflight): void {
  if (inflight.listed) return;
  inflight.listed = true;
  log.requests.push(inflight.record);
  if (log.requests.length > MAX_REQUESTS) {
    log.requests.splice(0, log.requests.length - MAX_REQUESTS);
    log.droppedRequests++;
  }
}

function duration(inflight: Inflight, ts?: number): number | null {
  return typeof ts === 'number' && inflight.startedTs ? Math.max(0, Math.round((ts - inflight.startedTs) * 1000)) : inflight.record.durationMs;
}

function finish(log: TabLog, requestId: string, update: Partial<RequestRecord>, ts?: number): void {
  const inflight = log.inflight.get(requestId);
  if (!inflight) return;
  log.inflight.delete(requestId);
  Object.assign(inflight.record, update, { durationMs: duration(inflight, ts) });
  inflight.record.timing = timingOf(inflight.raw, inflight.record.durationMs);
  list(log, inflight);
}

/** Forget the request that has been waiting longest, so a tab cannot grow `inflight` without a cap. */
function dropOldestInflight(log: TabLog): void {
  let waitingKey: string | undefined;
  let waitingTs = Infinity;
  let anyKey: string | undefined;
  let anyTs = Infinity;
  for (const [key, inflight] of log.inflight) {
    if (inflight.startedTs < anyTs) {
      anyTs = inflight.startedTs;
      anyKey = key;
    }
    if (inflight.listed) continue;
    if (inflight.startedTs < waitingTs) {
      waitingTs = inflight.startedTs;
      waitingKey = key;
    }
  }
  // A listed request is already in `requests`, so dropping it costs only its final size.
  const victim = waitingKey ?? anyKey;
  if (victim === undefined) return;
  log.inflight.delete(victim);
  if (waitingKey !== undefined) log.droppedRequests++;
}

// ─── Streams (WebSocket frames, EventSource messages) ────────────────────────
//
// Kept in their own per-tab ring: the settle logic ignores them (a page is not
// "busy" because a socket is open, request-filter.ts), but an agent debugging a
// live app needs to know what came down the socket. Binary frames are recorded
// by size and fingerprint only, never by content.

const STREAM_METHODS = new Set([
  'Network.webSocketCreated',
  'Network.webSocketWillSendHandshakeRequest',
  'Network.webSocketHandshakeResponseReceived',
  'Network.webSocketFrameSent',
  'Network.webSocketFrameReceived',
  'Network.webSocketClosed',
  'Network.eventSourceMessageReceived',
]);

function connection(log: TabLog, kind: 'ws' | 'sse', requestId: string, url: string, documentUrl?: string): StreamConnection {
  const existing = log.streams.connections.get(requestId);
  if (existing) {
    if (!existing.url && url) existing.url = requestUrl(url, documentUrl);
    return existing;
  }
  const created: StreamConnection = {
    id: requestId,
    kind,
    url: url ? requestUrl(url, documentUrl) : '',
    openedAt: Date.now(),
    messages: 0,
    sent: 0,
    received: 0,
  };
  log.streams.connections.set(requestId, created);
  while (log.streams.connections.size > MAX_STREAMS) {
    const oldest = log.streams.connections.keys().next().value;
    if (oldest === undefined || oldest === requestId) break;
    log.streams.connections.delete(oldest);
  }
  return created;
}

function pushMessage(log: TabLog, message: StreamMessage): void {
  const streams = log.streams;
  streams.messages.push(message);
  if (streams.messages.length > MAX_STREAM_MESSAGES) {
    streams.messages.splice(0, streams.messages.length - MAX_STREAM_MESSAGES);
    streams.dropped++;
  }
  const house = streams.connections.get(message.connectionId);
  if (house) {
    house.messages++;
    if (message.direction === 'sent') house.sent++;
    else house.received++;
  }
}

/**
 * A binary frame by description, not by content: its size, the first 16 bytes as
 * hex (enough to recognise a format) and a checksum of the first 4 KB (enough to
 * recognise a repeat). The payload is decoded to measure it and then dropped; a
 * frame too large to decode cheaply is described from its base64 length alone.
 */
function binaryFacts(payloadData: string): Pick<StreamMessage, 'binaryBytes' | 'binaryPrefix' | 'fingerprint'> {
  if (payloadData.length > (DECODE_MAX_BYTES * 4) / 3) {
    return { binaryBytes: Math.floor((payloadData.length * 3) / 4), binaryPrefix: '', fingerprint: '' };
  }
  let raw: string;
  try {
    raw = atob(payloadData);
  } catch {
    return { binaryBytes: 0, binaryPrefix: '', fingerprint: '' };
  }
  const sampled = Math.min(raw.length, STREAM_HASH_SAMPLE);
  let fnv = 0x811c9dc5;
  for (let i = 0; i < sampled; i++) {
    fnv ^= raw.charCodeAt(i) & 0xff;
    fnv = Math.imul(fnv, 0x01000193) >>> 0;
  }
  let prefix = '';
  const head = Math.min(raw.length, STREAM_BINARY_PREFIX);
  for (let i = 0; i < head; i++) prefix += raw.charCodeAt(i).toString(16).padStart(2, '0');
  return { binaryBytes: raw.length, binaryPrefix: prefix, fingerprint: fnv.toString(16).padStart(8, '0') };
}

function captureStream(log: TabLog, method: string, p: Record<string, any>): void { // eslint-disable-line @typescript-eslint/no-explicit-any
  const requestId = String(p.requestId ?? '');
  if (!requestId) return;
  if (method === 'Network.webSocketCreated') {
    connection(log, 'ws', requestId, String(p.url ?? ''));
    return;
  }
  if (method === 'Network.webSocketWillSendHandshakeRequest') {
    const house = connection(log, 'ws', requestId, '');
    house.handshakeHeaders = redactHeaders(p.request?.headers);
    return;
  }
  if (method === 'Network.webSocketHandshakeResponseReceived') {
    const house = connection(log, 'ws', requestId, '');
    const status = Number(p.response?.status);
    if (Number.isFinite(status) && status > 0) house.status = status;
    house.responseHeaders = redactHeaders(p.response?.headers);
    return;
  }
  if (method === 'Network.webSocketClosed') {
    const house = connection(log, 'ws', requestId, '');
    if (!house.closedAt) house.closedAt = Date.now();
    return;
  }
  if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
    const house = connection(log, 'ws', requestId, '');
    const opcode = Number(p.response?.opcode);
    const payload = String(p.response?.payloadData ?? '');
    const at = Date.now();
    const base: StreamMessage = {
      kind: 'ws',
      connectionId: requestId,
      url: house.url,
      direction: method === 'Network.webSocketFrameSent' ? 'sent' : 'received',
      at,
      ...(Number.isFinite(opcode) ? { opcode } : {}),
    };
    if (opcode === 2) {
      pushMessage(log, { ...base, ...binaryFacts(payload) });
      return;
    }
    // Redacted before it is kept: a frame can carry a token as easily as a header (secret-redact.ts).
    const hidden: RedactCount = { count: 0 };
    // Cut to a bounded size first: a busy socket's every frame is scanned in the service worker.
    const clean = redactText(payload.length > STREAM_SCAN_MAX ? payload.slice(0, STREAM_SCAN_MAX) : payload, hidden);
    pushMessage(log, {
      ...base,
      text: truncate(clean),
      textLength: payload.length,
      truncated: clean.length > STREAM_TEXT_MAX,
      ...(hidden.count ? { redacted: hidden.count } : {}),
    });
    return;
  }
  if (method === 'Network.eventSourceMessageReceived') {
    const house = connection(log, 'sse', requestId, '');
    const raw = String(p.data ?? '');
    const hidden: RedactCount = { count: 0 };
    const data = redactText(raw.length > STREAM_SCAN_MAX ? raw.slice(0, STREAM_SCAN_MAX) : raw, hidden);
    const eventName = clip(String(p.eventName ?? ''), 80);
    const eventId = clip(String(p.eventId ?? ''), 120);
    pushMessage(log, {
      kind: 'sse',
      connectionId: requestId,
      url: house.url,
      direction: 'server',
      at: Date.now(),
      text: truncate(data),
      textLength: raw.length,
      truncated: data.length > STREAM_TEXT_MAX,
      ...(hidden.count ? { redacted: hidden.count } : {}),
      ...(eventName ? { eventName } : {}),
      ...(eventId ? { eventId } : {}),
    });
  }
}

onCdpEvent(['Network.', 'Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded'], (source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined || !params) return;
  const p = params as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (method.startsWith('Network.')) {
    const log = logFor(tabId);
    if (STREAM_METHODS.has(method)) {
      captureStream(log, method, p);
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      const requestId = String(p.requestId ?? '');
      if (!requestId) return;
      if (p.redirectResponse && log.inflight.has(requestId)) {
        finish(log, requestId, {
          status: Number(p.redirectResponse.status) || null,
          statusText: clip(String(p.redirectResponse.statusText ?? ''), 80) || undefined,
          ...(p.redirectResponse.mimeType ? { mimeType: clip(String(p.redirectResponse.mimeType), 80) } : {}),
          responseHeaders: redactHeaders(p.redirectResponse.headers),
        }, p.timestamp);
      }
      if (log.inflight.size >= MAX_INFLIGHT) dropOldestInflight(log);
      const startedTs = Number(p.timestamp) || 0;
      const url = String(p.request?.url ?? '');
      const type = String(p.type ?? 'Other');
      // A WebSocket or an EventSource is a connection, not work: it lives in its own
      // ring (`streams`, page_stream) and is never "a request still waiting". One
      // predicate covers both halves — isStreamType, the same one `visible()` and
      // request-filter.ts use through isInjectedOrStreaming — so an open socket can
      // neither hold a settle nor show up as a request in flight.
      if (isStreamType(type)) {
        connection(log, type.toLowerCase() === 'websocket' ? 'ws' : 'sse', requestId, url, p.documentURL);
        return;
      }
      const initiator = initiatorOf(p.initiator, p.documentURL);
      log.inflight.set(requestId, {
        listed: false,
        startedTs,
        record: {
          requestId,
          method: String(p.request?.method ?? 'GET'),
          url: requestUrl(url, p.documentURL),
          type,
          status: null,
          durationMs: null,
          sizeBytes: null,
          at: Date.now(),
          // Values, never the credentials: redactHeaders runs before anything is kept.
          requestHeaders: redactHeaders(p.request?.headers),
          responseHeaders: [],
          timing: emptyTiming(),
          ...(Number.isFinite(Number(p.wallTime)) && Number(p.wallTime) > 0 ? { wallTime: Math.round(Number(p.wallTime) * 1000) } : {}),
          ...(initiator ? { initiator } : {}),
        },
      });
    } else if (method === 'Network.responseReceived') {
      const inflight = log.inflight.get(p.requestId);
      if (!inflight) return;
      const response = p.response ?? {};
      inflight.record.status = Number(response.status) || null;
      const statusText = clip(String(response.statusText ?? ''), 80);
      if (statusText) inflight.record.statusText = statusText;
      if (response.mimeType) inflight.record.mimeType = clip(String(response.mimeType), 80);
      if (response.protocol) inflight.record.protocol = clip(String(response.protocol), 20);
      if (response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache) inflight.record.fromCache = true;
      inflight.record.responseHeaders = redactHeaders(response.headers);
      inflight.raw = pickTiming(response.timing);
      inflight.record.durationMs = duration(inflight, p.timestamp);
      inflight.record.timing = timingOf(inflight.raw, inflight.record.durationMs);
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
      text: clip(redactText(String(d.exception?.description ?? d.text ?? 'Uncaught exception').slice(0, STREAM_SCAN_MAX))),
      ...(d.url ? { url: requestUrl(d.url, d.url), line: Number(d.lineNumber) + 1 } : {}),
      at: Date.now(),
    });
  } else if (method === 'Log.entryAdded') {
    const e = p.entry ?? {};
    pushConsole(logFor(tabId), {
      level: LEVEL[String(e.level)] ?? 'info',
      source: 'browser',
      // Chrome's own CORS and failed-load messages quote the full URL, query and all.
      text: clip(redactText(String(e.text ?? '').slice(0, STREAM_SCAN_MAX))),
      ...(e.url ? { url: requestUrl(e.url, e.url), line: typeof e.lineNumber === 'number' ? e.lineNumber + 1 : undefined } : {}),
      at: typeof e.timestamp === 'number' ? Math.round(e.timestamp) : Date.now(),
    });
  }
});

/**
 * Tabs where page_console or page_check asked for the console: capture is turned on again when the debugger attaches
 * again after an idle detach. Forgotten when the agent's control ends (devlogDetached) or the tab closes.
 */
const consoleWanted = new Set<number>();

/**
 * The debugger was just attached. The console's domains (Log, Runtime) are not turned on here any more (perf wave 1,
 * A11 / audit F6): every console call and browser message would cross to the extension for a page nobody asked about.
 * They go on with the first page_console (Chrome then replays what it still holds), and stay on for this tab after.
 */
export async function startDevlog(tabId: number, send: (method: string) => Promise<unknown>): Promise<void> {
  logFor(tabId);
  if (consoleWanted.has(tabId)) await enableConsole(tabId, send).catch(() => false);
  // Network is enabled once, by the attachment path (input.ts, ensureNetworkDomain),
  // with a bounded response buffer: headers, timings, sizes, WebSocket frames and
  // EventSource messages all arrive as events, and the buffer is what lets
  // page_request read a response body back with Network.getResponseBody (it reports
  // plainly when Chrome no longer has one). This module never sends Network.enable:
  // a second call with other parameters would replace those buffers.
}

/** Turn on console capture for this tab (Log and Runtime domains); Chrome replays what was logged before. */
export async function enableConsole(tabId: number, send: (method: string) => Promise<unknown>): Promise<boolean> {
  consoleWanted.add(tabId);
  if (consoleOn.has(tabId)) return false;
  // One enable per tab at a time: a second Runtime.enable makes Chrome replay its
  // console again, which would duplicate every entry already in the ring.
  const running = consoleEnabling.get(tabId);
  if (running) {
    await running;
    return false;
  }
  const work = (async () => {
    // The browser's own messages (CORS, failed loads); Chrome sends the ones it collected so far.
    await send('Log.enable').catch(() => {});
    await send('Runtime.enable');
    consoleOn.add(tabId);
  })();
  consoleEnabling.set(tabId, work);
  try {
    await work;
    return true;
  } finally {
    consoleEnabling.delete(tabId);
  }
}

/**
 * BrowserZap let go of the debugger while the agent keeps the tab (idle detach, D-35): the domains are off in Chrome,
 * so console capture must be turned on again at the next attach. The rings stay (they belong to the session).
 */
export function consoleDetached(tabId: number): void {
  consoleOn.delete(tabId);
  consoleEnabling.delete(tabId);
}

export function devlogDetached(tabId: number): void {
  consoleOn.delete(tabId);
  consoleEnabling.delete(tabId);
  consoleWanted.delete(tabId);
  // The agent's control is over (session end, Stop, hand-back): the request log, headers, stream rings and cached
  // bodies go with it. A tab the person keeps must not hand the next session what they did meanwhile (a login).
  logs.delete(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  logs.delete(tabId);
  consoleWanted.delete(tabId);
  consoleOn.delete(tabId);
  consoleEnabling.delete(tabId);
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

/** The requests `page_network` shows, in the order it shows them (oldest first). */
function visible(log: TabLog, q: NetworkQuery): RequestRecord[] {
  const needle = q.urlContains?.toLowerCase();
  const types = q.types?.length ? new Set(q.types.map((t) => t.toLowerCase())) : null;
  return log.requests.filter((r) => (
    // A security suite's long-poll is not the page's own request (D-32). Streams
    // are captured in `streams` and read by page_stream, not listed here.
    !isInjectedOrStreaming(r.url, r.type) &&
    (!q.sinceMs || r.at >= q.sinceMs) &&
    (!q.failedOnly || Boolean(r.failed) || (r.status !== null && r.status >= 400)) &&
    (!types || types.has(r.type.toLowerCase())) &&
    (!needle || r.url.toLowerCase().includes(needle))
  ));
}

/**
 * Requests still waiting for an answer that the page is actually waiting on: the
 * same list `page_network` shows, for the same reason. A stream or an injected
 * long-poll never finishes, so counting one would report "1 still loading" for
 * ever — the two halves of the stream rule (request-filter.ts) must agree.
 */
function waiting(log: TabLog): number {
  let count = 0;
  for (const inflight of log.inflight.values()) {
    if (!inflight.listed && !isInjectedOrStreaming(inflight.record.url, inflight.record.type)) count += 1;
  }
  return count;
}

/** The public list entry: what `page_network` returns, with nothing extra attached. */
function publicEntry(record: RequestRecord): RequestEntry {
  return {
    method: record.method,
    url: record.url,
    type: record.type,
    status: record.status,
    statusText: record.statusText,
    mimeType: record.mimeType,
    failed: record.failed,
    fromCache: record.fromCache,
    durationMs: record.durationMs,
    sizeBytes: record.sizeBytes,
    at: record.at,
  };
}

export function readNetwork(tabId: number, q: NetworkQuery = {}): { requests: RequestEntry[]; total: number; inflight: number; dropped: number } {
  const log = logFor(tabId);
  const match = visible(log, q);
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const out = { requests: match.slice(-limit).map(publicEntry), total: match.length, inflight: waiting(log), dropped: log.droppedRequests };
  if (q.clear) {
    log.requests = [];
    log.droppedRequests = 0;
    log.bodies.clear();
  }
  return out;
}

/**
 * The same list `page_network` shows, with each request's redacted headers and
 * timing attached: what page_request and page_har read. Default limit is
 * page_network's own (newest 50), so an index given from that list lands on the
 * same request here.
 */
export function listRequestRecords(tabId: number, q: NetworkQuery = {}): { records: RequestRecord[]; total: number; inflight: number; dropped: number } {
  const log = logFor(tabId);
  const match = visible(log, q);
  const limit = Math.min(Math.max(q.limit ?? 50, 1), MAX_REQUESTS);
  return {
    records: match.slice(-limit),
    total: match.length,
    inflight: waiting(log),
    dropped: log.droppedRequests,
  };
}

export interface StreamQuery {
  kind?: 'ws' | 'sse';
  urlContains?: string;
  limit?: number;
}

/**
 * Stream traffic of this tab: the connections (newest MAX_STREAMS) and the
 * newest messages of the ring, filtered by kind and URL.
 */
export function readStreams(tabId: number, q: StreamQuery = {}): { connections: StreamConnection[]; messages: StreamMessage[]; total: number; dropped: number } {
  const log = logFor(tabId);
  const needle = q.urlContains?.toLowerCase();
  const relates = (kind: 'ws' | 'sse', url: string): boolean => (
    (!q.kind || kind === q.kind) && (!needle || url.toLowerCase().includes(needle))
  );
  const connections = [...log.streams.connections.values()].filter((c) => relates(c.kind, c.url));
  const byId = new Map([...log.streams.connections.values()].map((c) => [c.id, c] as const));
  const match = log.streams.messages.filter((m) => {
    // A connection that was forgotten must not leave orphan messages readable.
    if (!byId.has(m.connectionId)) return false;
    return relates(m.kind, m.url || byId.get(m.connectionId)?.url || '');
  });
  const limit = Math.min(Math.max(q.limit ?? 50, 1), MAX_STREAM_MESSAGES);
  return { connections, messages: match.slice(-limit), total: match.length, dropped: log.streams.dropped };
}

/** Keep the body an agent just asked for, so page_har can include what was captured. Bounded, newest last. */
export function rememberBody(tabId: number, requestId: string, body: { text: string; base64Encoded: boolean; truncated: boolean }): void {
  const log = logFor(tabId);
  const text = body.text.length > BODY_CACHE_MAX ? body.text.slice(0, BODY_CACHE_MAX) : body.text;
  log.bodies.delete(requestId);
  log.bodies.set(requestId, {
    text,
    base64Encoded: body.base64Encoded,
    truncated: body.truncated || text.length < body.text.length,
    at: Date.now(),
  });
  while (log.bodies.size > MAX_CACHED_BODIES) {
    const oldest = log.bodies.keys().next().value;
    if (oldest === undefined) break;
    log.bodies.delete(oldest);
  }
}

export function cachedBody(tabId: number, requestId: string): CachedBody | undefined {
  return logs.get(tabId)?.bodies.get(requestId);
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
  // A listed request is already in `requests`; only unlisted ones are still waiting,
  // and a stream or injected long-poll never is (it never finishes, and counting it
  // would make every wait on that path run to its budget).
  const unlisted = [...log.inflight.values()]
    .filter((i) => !i.listed && !isInjectedOrStreaming(i.record.url, i.record.type) && matches(i.record))
    .map((i) => i.record);
  const done = finished.filter((entry) => entry.status !== null || entry.failed).pop();
  return { ...(done ? { done: publicEntry(done) } : {}), waiting: unlisted.length, seen: finished.length + unlisted.length };
}
