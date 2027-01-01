/**
 * What the page is still waiting for from the network, so a slow step can say
 * "waiting for api.shop.example/orders (28 s)" instead of a bare TIMEOUT
 * (docs/AUDIT.md AU-12).
 *
 * Read-only: the debugger's Network domain reports the requests the page
 * itself makes; BrowserZap makes none (lint INV-7). Kept per tab, in memory,
 * as origin + path only: no query strings, headers or bodies. Available while
 * the debugger is attached (every navigation attaches it); otherwise
 * `tracked` is false and nothing is claimed.
 */

import { onCdpEvent } from './cdp-events';
import { isInjectedOrStreaming, isInjectedRequest, isTelemetry } from './request-filter';

/** Request types that hold up what a page shows. Images, media and fonts never block a step. */
const TRACKED_TYPES = new Set(['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet']);
/**
 * The subset the settle before an action waits for (perf wave 1, A5 / audit F4): the page's own data and documents,
 * from its main frame. A lazy script or stylesheet rarely gates a control that already resolved as usable, and on busy
 * sites they kept restarting the 500 ms quiet window. Diagnosis and `requestsStarted` still see every tracked type.
 */
const SETTLE_TYPES = new Set(['Document', 'XHR', 'Fetch']);

/**
 * Forget a request after this long. A long-poll or stream is not tracked in the
 * first place (request-filter.ts); this is the backstop for a server that simply
 * never answers a normal request.
 */
const MAX_TRACKED_AGE_MS = 5 * 60_000;

/** A page that repeats the same request at a near-regular interval is polling, not working. */
const POLL_REPEATS = 3;
const POLL_MIN_GAP_MS = 250;
const POLL_GAP_TOLERANCE = 0.25;
const POLL_RECENT_MAX = 5;
/** `type url` keys remembered per document: a page that puts ids in its paths must not grow this for ever. */
const POLL_KEYS_MAX = 200;
/**
 * Requests remembered as in flight. A page that starts more than this without any
 * of them finishing (a site that opens a request per keystroke and abandons them)
 * would otherwise grow the map until a read pruned the old ones: the oldest is
 * forgotten instead.
 */
const MAX_PENDING = 500;

interface Pending {
  url: string;
  type: string;
  startedAt: number;
  /** `type url` — the key polling is learned by. */
  key: string;
  /** Counts for the settle before an action (SETTLE_TYPES, main frame). */
  settles: boolean;
  /** Made by the tab's own frame (or the frame is unknown), not by an embed. */
  mainFrame: boolean;
}

/** How many ended main-frame requests are remembered for `requestsSince` (a click only looks at its own). */
const RECENT_ENDED_MAX = 32;

interface TabNetwork {
  trackingId: number;
  outbound: number;
  pending: Map<string, Pending>;
  /** When the last tracked request started or ended. */
  lastActivity: number;
  /** The same, for requests that count for the settle only. */
  lastSettleActivity: number;
  /** The last 5xx an XHR/fetch of this page got, and when: a signal a site error page is often behind one. */
  lastErrorStatus: number | null;
  lastErrorAt: number;
  /** Requests started since tracking began: did an action cause any network work at all? */
  started: number;
  /**
   * Signs that the main frame is loading a new document: a main-frame Document request, or the Page domain's
   * `frameRequestedNavigation` / `frameStartedLoading`. Lets a click skip the navigation follow when nothing points
   * at a navigation (perf wave 1, A4).
   */
  navigations: number;
  /**
   * Main-frame XHR/fetch requests that may write (any method but GET, HEAD and OPTIONS). A click that sends one may
   * navigate once the answer arrives (a POST, then `location.assign`), so its navigation follow is kept (R1-04, N-6).
   */
  writes: number;
  /** Recent start times per `type url` key, to recognise a page that polls. */
  recent: Map<string, number[]>;
  /** Keys that repeat at a near-regular interval: not work, so they never hold up a wait. */
  polling: Set<string>;
  /** The tab's main frame (its debugger target id): documents of other frames are embeds, not the page. */
  mainFrameId?: string;
  /** Main-frame requests that ended lately (not learned polls), oldest first: start and end times only. */
  recentEnded: Array<{ startedAt: number; endedAt: number }>;
}

/** Request methods that only read: a click that sent only these is not followed for a late navigation (N-6). */
const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const tabs = new Map<number, TabNetwork>();
let nextTrackingId = 0;
const workerInstance = crypto.randomUUID();

/** Compare activity across a workflow wait, including worker or debugger restarts. */
export function retryCheckpoint(trackingId?: number, outbound?: number): string | undefined {
  if (trackingId === undefined || outbound === undefined) return undefined;
  return `${workerInstance}:${trackingId}:${outbound}`;
}

export interface NetworkState {
  /** Changes when the debugger detaches and starts a fresh request counter. */
  trackingId?: number;
  /** Includes traffic ignored by settle. Used only to rule out a no-effect retry. */
  outbound?: number;
  /** False when the debugger is not attached to this tab: nothing is known. */
  tracked: boolean;
  pending: number;
  /** ms since a tracked request last started or finished. */
  quietMs: number;
  /** Monotonic count of tracked requests started since the debugger attached. */
  started: number;
  /** Monotonic count of main-frame navigation signals (a Document request, a frame starting to load). */
  navigations: number;
  /** Monotonic count of main-frame XHR/fetch requests with a method other than GET, HEAD or OPTIONS. */
  writes?: number;
  /** The settle's view (SETTLE_TYPES from the main frame): in flight, and ms since one last started or ended. */
  settle: { pending: number; quietMs: number };
  slowest?: { url: string; type: string; ageMs: number };
  /** The page's last XHR/fetch that answered 5xx (origin + path only), with its age. */
  lastServerError?: { status: number; ageMs: number };
}

/** origin + path only: query strings and fragments often carry tokens or personal data. */
function shortUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return '(unparsable url)';
  }
}

function keyFor(type: string, url: string): string {
  return `${type} ${shortUrl(url)}`;
}

/** True when the same key started at least twice before, at a regular enough interval to be a poll. */
function looksRegular(times: number[]): boolean {
  if (times.length < POLL_REPEATS) return false;
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  const average = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (average < POLL_MIN_GAP_MS) return false;
  const spread = Math.max(...gaps) - Math.min(...gaps);
  return spread <= Math.max(250, average * POLL_GAP_TOLERANCE);
}

/** Start tracking a tab whose debugger was just attached. */
export function trackTab(tabId: number): void {
  if (!tabs.has(tabId)) {
    tabs.set(tabId, {
      trackingId: ++nextTrackingId,
      outbound: 0,
      pending: new Map(),
      lastActivity: Date.now(),
      lastSettleActivity: Date.now(),
      lastErrorStatus: null,
      lastErrorAt: 0,
      started: 0,
      navigations: 0,
      writes: 0,
      recent: new Map(),
      polling: new Set(),
      recentEnded: [],
    });
    // The main frame's id is the tab's target id: requests for other frames' documents (an embedded video player, an
    // ad frame) are not the page's own work.
    chrome.debugger.getTargets().then((targets) => {
      const target = targets.find((t) => t.tabId === tabId && t.type === 'page');
      const entry = tabs.get(tabId);
      if (target && entry) entry.mainFrameId = target.id;
    }).catch(() => {});
  }
}

export function untrackTab(tabId: number): void {
  tabs.delete(tabId);
}

// The tab itself is gone: `trackTab` is the only thing that creates an entry, and a
// service worker that never saw the detach (`chrome.debugger.onDetach` is best
// effort across a worker restart) must not keep one for a tab that no longer exists.
chrome.tabs.onRemoved.addListener((tabId) => { tabs.delete(tabId); });

/**
 * The page's own requests that started at or after `sinceMs` (an action's start): every tracked type, including a lazy
 * script or stylesheet, from the main frame, never a learned poll. `pending` are still in flight; `quietMs` is the time
 * since the last of them started or ended (null when none started). A click waits on these, bounded, before it says the
 * page settled (REALBROWSER-FINDINGS F1): an SPA often draws its result only when the script its fetch pulled in runs.
 */
export function requestsSince(tabId: number, sinceMs: number): { started: number; pending: number; quietMs: number | null } {
  const tab = tabs.get(tabId);
  if (!tab) return { started: 0, pending: 0, quietMs: null };
  const now = Date.now();
  let started = 0;
  let pending = 0;
  let lastAt = -Infinity;
  for (const p of tab.pending.values()) {
    if (!p.mainFrame || p.startedAt < sinceMs || tab.polling.has(p.key) || now - p.startedAt > MAX_TRACKED_AGE_MS) continue;
    started += 1;
    pending += 1;
    lastAt = Math.max(lastAt, p.startedAt);
  }
  for (const r of tab.recentEnded) {
    if (r.startedAt < sinceMs) continue;
    started += 1;
    lastAt = Math.max(lastAt, r.endedAt);
  }
  return { started, pending, quietMs: started ? now - lastAt : null };
}

export function networkState(tabId: number): NetworkState {
  const tab = tabs.get(tabId);
  if (!tab) return { tracked: false, pending: 0, quietMs: 0, started: 0, navigations: 0, settle: { pending: 0, quietMs: 0 } };
  const now = Date.now();
  let slowest: NetworkState['slowest'];
  let pending = 0;
  let settlePending = 0;
  for (const [id, p] of tab.pending) {
    const ageMs = now - p.startedAt;
    if (ageMs > MAX_TRACKED_AGE_MS) {
      tab.pending.delete(id);
      continue;
    }
    // A request the page repeats on a timer is not holding anything up.
    if (tab.polling.has(p.key)) continue;
    pending += 1;
    if (p.settles) settlePending += 1;
    if (!slowest || ageMs > slowest.ageMs) slowest = { url: p.url, type: p.type, ageMs };
  }
  const out: NetworkState = {
    tracked: true, trackingId: tab.trackingId, outbound: tab.outbound,
    pending, quietMs: now - tab.lastActivity, started: tab.started, navigations: tab.navigations, writes: tab.writes,
    settle: { pending: settlePending, quietMs: now - tab.lastSettleActivity }, slowest,
  };
  if (tab.lastErrorStatus !== null) out.lastServerError = { status: tab.lastErrorStatus, ageMs: now - tab.lastErrorAt };
  return out;
}

// A new page in the tab: requests of the page before it are no longer waited on.
// The new document's own request may already have started; keep that one.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  const tab = tabs.get(tabId);
  if (!tab || info.status !== 'loading') return;
  const now = Date.now();
  for (const [id, p] of tab.pending) {
    if (!(p.type === 'Document' && now - p.startedAt < 2000)) tab.pending.delete(id);
  }
  tab.lastActivity = now;
  tab.lastSettleActivity = now;
  // Polling is learned per document; a new page may behave differently.
  tab.recent.clear();
  tab.polling.clear();
  // A new document: a 5xx from the page before it says nothing about this one.
  tab.lastErrorStatus = null;
  tab.lastErrorAt = 0;
});

onCdpEvent([
  'Page.frameRequestedNavigation', 'Page.frameStartedLoading',
  'Network.webSocketCreated', 'Network.webSocketFrameSent',
  'Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFinished', 'Network.loadingFailed',
], (source, method, params) => {
  const tab = source.tabId === undefined ? undefined : tabs.get(source.tabId);
  if (!tab || !params) return;
  // A beacon, a write to a polled URL or a socket send can act without
  // affecting page readiness. Count the event without reading its payload.
  if (method === 'Network.webSocketCreated' || method === 'Network.webSocketFrameSent') tab.outbound += 1;
  const p = params as {
    requestId?: string; type?: string; frameId?: string; documentURL?: string;
    request?: { url?: string; method?: string };
    response?: { url?: string; status?: number };
  };
  if (method === 'Page.frameRequestedNavigation' || method === 'Page.frameStartedLoading') {
    // Only the tab's own frame: an ad or a video player loading is not the page navigating. Unknown main frame: count it.
    if (!tab.mainFrameId || !p.frameId || p.frameId === tab.mainFrameId) tab.navigations += 1;
  } else if (method === 'Network.responseReceived') {
    // A 5xx in answer to the page's own XHR/fetch is one signal that the site
    // is failing (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md §3a).
    const status = Number(p.response?.status) || 0;
    if ((p.type === 'XHR' || p.type === 'Fetch') && status >= 500 && status < 600) {
      const url = p.response?.url ?? p.request?.url ?? '';
      if (!isInjectedOrStreaming(url, p.type ?? '') && !isTelemetry(url)) {
        tab.lastErrorStatus = status;
        tab.lastErrorAt = Date.now();
      }
    }
  } else if (method === 'Network.requestWillBeSent') {
    // Ignore known injected sources only. The page's own streams, beacons
    // and requests to a polled endpoint still rule out an automatic retry.
    if (!isInjectedRequest(p.request?.url ?? '', p.documentURL)) tab.outbound += 1;
    if (!p.requestId || !TRACKED_TYPES.has(p.type ?? '')) return;
    const url = p.request?.url ?? '';
    // Injected long-polls, streams and analytics beacons are not the page
    // waiting on its server: counting one made a loaded page look slow and
    // blamed the antivirus host (D-32), or never let a polling page go quiet.
    if (isInjectedOrStreaming(url, p.type ?? '') || isTelemetry(url)) return;
    // An embedded frame's document (a video player, an ad slot) loads on its own time: not the page's work.
    if (p.type === 'Document' && tab.mainFrameId && p.frameId && p.frameId !== tab.mainFrameId) return;
    if (p.type === 'Document') tab.navigations += 1;
    const now = Date.now();
    const key = keyFor(p.type ?? '', url);
    const times = tab.recent.get(key) ?? [];
    times.push(now);
    while (times.length > POLL_RECENT_MAX) times.shift();
    tab.recent.set(key, times);
    if (tab.recent.size > POLL_KEYS_MAX) {
      // Forget the oldest key (it is learned again after 3 starts).
      const oldest = tab.recent.keys().next().value;
      if (oldest !== undefined && oldest !== key) {
        tab.recent.delete(oldest);
        tab.polling.delete(oldest);
      }
    }
    if (!tab.polling.has(key) && looksRegular(times)) tab.polling.add(key);
    // A learned poll is not work: it never counts as pending and never resets quiet.
    if (tab.polling.has(key)) return;
    // Bounded: an abandoned request that never finishes is forgotten rather than
    // kept for ever (networkState prunes by age on every read; this is the cap
    // between two reads).
    if (tab.pending.size >= MAX_PENDING) {
      const oldest = tab.pending.keys().next().value;
      if (oldest !== undefined) tab.pending.delete(oldest);
    }
    tab.started += 1;
    const mainFrame = !tab.mainFrameId || !p.frameId || p.frameId === tab.mainFrameId;
    if ((p.type === 'XHR' || p.type === 'Fetch') && mainFrame && !READ_ONLY_METHODS.has((p.request?.method ?? 'GET').toUpperCase())) {
      tab.writes += 1;
    }
    // XHR/fetch of an embedded frame is that frame's work, not the page's.
    const settles = SETTLE_TYPES.has(p.type ?? '') && (!tab.mainFrameId || !p.frameId || p.frameId === tab.mainFrameId);
    tab.pending.set(p.requestId, { url: shortUrl(url), type: p.type ?? '', startedAt: now, key, settles, mainFrame });
    tab.lastActivity = now;
    if (settles) tab.lastSettleActivity = now;
  } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
    if (!p.requestId) return;
    const ended = tab.pending.get(p.requestId);
    if (!ended) return;
    tab.pending.delete(p.requestId);
    if (!tab.polling.has(ended.key)) {
      tab.lastActivity = Date.now();
      if (ended.settles) tab.lastSettleActivity = tab.lastActivity;
      if (ended.mainFrame) {
        tab.recentEnded.push({ startedAt: ended.startedAt, endedAt: tab.lastActivity });
        if (tab.recentEnded.length > RECENT_ENDED_MAX) tab.recentEnded.shift();
      }
    }
  }
});
