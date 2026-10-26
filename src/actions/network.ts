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

import { isInjectedOrStreaming } from './request-filter';

/** Request types that hold up what a page shows. Images, media and fonts never block a step. */
const TRACKED_TYPES = new Set(['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet']);
/** A page that stays quiet this long, with nothing loading and nothing indicating work, is not going to change. */
export const QUIET_MS = 3000;

/**
 * Forget a request after this long. A long-poll or stream is not tracked in the
 * first place (request-filter.ts); this is the backstop for a server that simply
 * never answers a normal request.
 */
const MAX_TRACKED_AGE_MS = 5 * 60_000;

interface Pending {
  url: string;
  type: string;
  startedAt: number;
}

interface TabNetwork {
  pending: Map<string, Pending>;
  /** When the last tracked request started or ended. */
  lastActivity: number;
}

const tabs = new Map<number, TabNetwork>();

export interface NetworkState {
  /** False when the debugger is not attached to this tab: nothing is known. */
  tracked: boolean;
  pending: number;
  /** ms since a tracked request last started or finished. */
  quietMs: number;
  slowest?: { url: string; type: string; ageMs: number };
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

/** Start tracking a tab whose debugger was just attached. */
export function trackTab(tabId: number): void {
  if (!tabs.has(tabId)) tabs.set(tabId, { pending: new Map(), lastActivity: Date.now() });
}

export function untrackTab(tabId: number): void {
  tabs.delete(tabId);
}

export function networkState(tabId: number): NetworkState {
  const tab = tabs.get(tabId);
  if (!tab) return { tracked: false, pending: 0, quietMs: 0 };
  const now = Date.now();
  let slowest: NetworkState['slowest'];
  for (const [id, p] of tab.pending) {
    const ageMs = now - p.startedAt;
    if (ageMs > MAX_TRACKED_AGE_MS) {
      tab.pending.delete(id);
      continue;
    }
    if (!slowest || ageMs > slowest.ageMs) slowest = { url: p.url, type: p.type, ageMs };
  }
  return { tracked: true, pending: tab.pending.size, quietMs: now - tab.lastActivity, slowest };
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
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tab = source.tabId === undefined ? undefined : tabs.get(source.tabId);
  if (!tab || !params) return;
  const p = params as { requestId?: string; type?: string; request?: { url?: string }; frameId?: string };
  if (method === 'Network.requestWillBeSent') {
    if (!p.requestId || !TRACKED_TYPES.has(p.type ?? '')) return;
    const url = p.request?.url ?? '';
    // Injected long-polls and streams are not the page waiting on its server:
    // counting one made a loaded page look slow and blamed the antivirus host.
    if (isInjectedOrStreaming(url, p.type ?? '')) return;
    tab.pending.set(p.requestId, { url: shortUrl(url), type: p.type ?? '', startedAt: Date.now() });
    tab.lastActivity = Date.now();
  } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
    if (p.requestId && tab.pending.delete(p.requestId)) tab.lastActivity = Date.now();
  }
});
