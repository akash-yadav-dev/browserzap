/**
 * browser_navigate: URL policy, the navigation itself, and waiting for the
 * page to load. Moves through the tab's own history — back, forward, reload —
 * and nothing else (0.9.1).
 */

import type { ActionResult } from '../types/protocol';
import type { ErrorCode } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, type Params, boundedTimeout, mark, originAllowed, originOf, pageState } from './context';
import { ActionFailure, completed, failed } from './results';
import { type Clock, realClock, withTimeout } from './polling';
import { engine } from './engine-client';
import { onCdpEvent } from './cdp-events';
import { cdp, ensureDebuggerAttached, setupBound } from './debugger';
import { enablePage } from './dialogs';
import { describeSiteError, siteErrorOn } from './site';
import { challengeStops } from './policy';

/** A page counts as fully loaded once it has stayed "complete" this long (catches script redirects). */
const SETTLE_WINDOW_MS = 60;
/**
 * After DOMContentLoaded, give the load event this long. A page whose images,
 * ads or analytics never finish is still usable once its DOM is ready, so it
 * counts as loaded ("dom") instead of failing the navigation (audit AU-02).
 */
const DOM_GRACE_MS = 1500;
/** How often to ask the page whether its DOM is ready while the tab still says "loading". */
const DOM_PROBE_MS = 250;
/** Statuses worth retrying after a pause: the server is busy or briefly down (audit AU-07). */
const RETRYABLE_STATUS = new Set([408, 425, 429, 502, 503, 504]);
/**
 * After a history move, how long to let the tab show it has started. Chrome
 * answers goBack / goForward / reload as soon as the move has begun; a load
 * check that lands first would read the page that is on its way out.
 */
const HISTORY_START_MS = 500;
/**
 * Bound on switching on the Page events before the navigation is sent. Both commands answer in a few ms on a healthy
 * tab; a tab still busy with an earlier navigation may hold them, and then the wait falls back to tab status and the
 * DOM probe instead of holding the call (the commands still apply, in order, before Page.navigate).
 */
const PAGE_EVENTS_WAIT_MS = 500;

interface LoadInfo {
  docId: string;
  challenge?: { kind: string; evidence: string } | null;
  editorReady?: boolean;
  readyState: string;
  httpStatus: number | null;
  ttfbMs: number | null;
  domContentLoadedMs: number | null;
  loadMs: number | null;
}

export function validateNavigationUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    throw new ActionFailure('INVALID_ARGUMENT', 'url must be a string of at most 2048 characters.');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ActionFailure('INVALID_ARGUMENT', 'url is not a valid absolute URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ActionFailure('POLICY_BLOCKED', `Only http and https URLs are allowed (got ${url.protocol}).`);
  }
  if (url.username || url.password) {
    throw new ActionFailure('POLICY_BLOCKED', 'URLs with embedded credentials are not allowed.');
  }
  return url;
}

/**
 * What stops a new tab from opening at `raw` (browser_new_tab), or null: the same rules as browser_navigate — http(s)
 * only, no embedded credentials — and an address inside the session's allowed origins when it has any (SEC-H5).
 */
export function newTabRefusal(raw: unknown, allowedOrigins: unknown): { code: ErrorCode; message: string } | null {
  let url: URL;
  try {
    url = validateNavigationUrl(raw);
  } catch (err) {
    if (err instanceof ActionFailure) return { code: err.code, message: err.message };
    throw err;
  }
  const allowed = Array.isArray(allowedOrigins) ? allowedOrigins.filter((o): o is string => typeof o === 'string') : [];
  if (allowed.length > 0 && !allowed.includes(url.origin)) {
    return { code: 'POLICY_BLOCKED', message: `${url.origin} is outside the allowed origins for this session.` };
  }
  return null;
}

/**
 * What the main frame of a tab has reported since the navigation committed (A13). Fed by CDP Page events and by
 * chrome.tabs.onUpdated; every event wakes the waiter, so readiness is noticed when it happens instead of on a
 * 25 ms `tabs.get` cadence. A commit of a new main-frame document resets the flags, so a late event of the page
 * being left never counts for the new one.
 */
export interface LoadSignals {
  committed: boolean;
  dcl: boolean;
  load: boolean;
  almostIdle: boolean;
  mainFrameId?: string;
  wake: () => void;
}

const loadWatch = new Map<number, LoadSignals>();

onCdpEvent(['Page.frameNavigated', 'Page.domContentEventFired', 'Page.loadEventFired', 'Page.lifecycleEvent'], (source, method, params) => {
  const s = source.tabId === undefined ? undefined : loadWatch.get(source.tabId);
  if (!s) return;
  if (method === 'Page.frameNavigated') {
    const frame = (params as { frame?: { id?: string; parentId?: string } } | undefined)?.frame;
    if (!frame || frame.parentId) return;
    Object.assign(s, { committed: true, dcl: false, load: false, almostIdle: false, mainFrameId: frame.id });
  } else if (method === 'Page.domContentEventFired') {
    if (s.committed) s.dcl = true;
  } else if (method === 'Page.loadEventFired') {
    if (s.committed) s.load = true;
  } else {
    const p = params as { frameId?: string; name?: string } | undefined;
    if (p?.frameId !== s.mainFrameId || !s.mainFrameId) return;
    if (p?.name === 'networkAlmostIdle') s.almostIdle = true;
    if (p?.name === 'DOMContentLoaded') s.dcl = true;
    if (p?.name === 'load') s.load = true;
  }
  s.wake();
});

chrome.tabs?.onUpdated?.addListener((tabId, change) => {
  if (change.status || change.url) loadWatch.get(tabId)?.wake();
});

/** Start collecting load signals for a tab; call before the navigation is sent. Returns the stop function. */
function watchLoad(tabId: number): { signals: LoadSignals; stop: () => void } {
  const signals: LoadSignals = { committed: false, dcl: false, load: false, almostIdle: false, wake: () => undefined };
  loadWatch.set(tabId, signals);
  return { signals, stop: () => { if (loadWatch.get(tabId) === signals) loadWatch.delete(tabId); } };
}

/**
 * Wait until an event wakes the waiter, `ms` passes, or the call is cancelled. This is a bounded wait for an event
 * (ADR-007), not a fixed sleep: the timer is only the fallback re-check for a page whose events never arrive.
 */
function nextWake(signals: LoadSignals, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (timer !== undefined) clearTimeout(timer);
      signals.wake = () => undefined;
      signal?.removeEventListener('abort', done);
      resolve();
    };
    signals.wake = done;
    signal?.addEventListener('abort', done, { once: true });
    timer = setTimeout(done, Math.max(0, ms));
  });
}

/** Fallback re-check when no event arrives: also the cadence of the in-page DOM probe. */
const LOAD_RECHECK_MS = DOM_PROBE_MS;

export interface LoadWaitDeps {
  clock: Clock;
  tab: (tabId: number) => Promise<chrome.tabs.Tab>;
  domReady: (tabId: number, timeoutMs: number) => Promise<boolean>;
}

const realLoadDeps: LoadWaitDeps = {
  clock: realClock,
  tab: (tabId) => chrome.tabs.get(tabId),
  domReady: (tabId, timeoutMs) => engine<LoadInfo>(tabId, 'loadInfo', {}, timeoutMs)
    .then((i) => i.readyState !== 'loading' || i.editorReady === true, () => false),
};

/**
 * Wait for the page to load: "full" (load event), "dom" (DOM ready, something still loading) or null (A13).
 *
 * "full": the tab reports complete and stays complete for SETTLE_WINDOW_MS (catches script redirects), as before.
 * "dom": DOMContentLoaded plus Chrome's networkAlmostIdle (at most 2 connections for 500 ms) — whichever of the two
 * outcomes comes first — or, when lifecycle events never arrive, DOM ready for DOM_GRACE_MS as before.
 * `waitUntil: "load"` skips the "dom" outcomes and waits for the load event only.
 */
export async function waitForLoad(ctx: ActionContext, signals: LoadSignals, budgetMs: number, untilLoad: boolean,
  deps: LoadWaitDeps = realLoadDeps): Promise<'full' | 'dom' | null> {
  const { clock } = deps;
  const deadline = clock.now() + budgetMs;
  let completeSince = 0;
  let domSince = 0;
  let lastProbe = 0;
  while (!ctx.signal?.aborted) {
    const tab = await deps.tab(ctx.tabId).catch(() => {
      throw new ActionFailure('NO_ACTIVE_TAB', 'The tab was closed while it was loading.');
    });
    const now = clock.now();
    if (tab.status === 'complete') {
      completeSince ||= now;
      if (now - completeSince >= SETTLE_WINDOW_MS) return 'full';
    } else {
      completeSince = 0;
      if (!untilLoad && signals.dcl && signals.almostIdle) return 'dom';
      if (signals.dcl) {
        domSince ||= now;
      } else if (!untilLoad && now < deadline && /^https?:/.test(tab.url ?? '') && now - lastProbe >= DOM_PROBE_MS) {
        lastProbe = now;
        const probeMs = Math.min(2000, deadline - now);
        const ready = await deps.domReady(ctx.tabId, probeMs);
        if (ctx.signal?.aborted) break;
        // A lifecycle event during the probe has no sleeping waiter to wake yet.
        if (signals.dcl && signals.almostIdle) return 'dom';
        domSince = ready || signals.dcl ? domSince || clock.now() : 0;
      }
      if (!untilLoad && domSince && clock.now() - domSince >= DOM_GRACE_MS) return 'dom';
    }
    const left = deadline - clock.now();
    if (left <= 0) break;
    const until = completeSince ? SETTLE_WINDOW_MS - (clock.now() - completeSince)
      : domSince && !untilLoad ? Math.min(LOAD_RECHECK_MS, DOM_GRACE_MS - (clock.now() - domSince)) : LOAD_RECHECK_MS;
    await nextWake(signals, Math.min(left, Math.max(1, until)), ctx.signal);
  }
  if (ctx.signal?.aborted) throw new ActionFailure('CANCELLED', 'The navigation wait was cancelled.');
  return domSince && !untilLoad ? 'dom' : null;
}

const seconds = (ms: number) => Math.round(ms / 1000);

/** The history moves browser_navigate accepts; each one is Chrome's own tab API. */
const HISTORY_KINDS = ['back', 'forward', 'reload'] as const;
type HistoryKind = typeof HISTORY_KINDS[number];

/** What the call asked for: open a URL, or move this tab through its own history. */
type Move = { kind: 'url'; url: URL } | { kind: HistoryKind };

function isHistoryKind(value: unknown): value is HistoryKind {
  return typeof value === 'string' && (HISTORY_KINDS as readonly string[]).includes(value);
}

/**
 * Exactly one of `url` and `history`. `ignoreCache` belongs to a reload — Chrome
 * applies it to that one reload — so it is refused with anything else rather
 * than silently ignored.
 */
function readMove(params: Params): Move {
  const { history, ignoreCache } = params;
  const hasUrl = params.url !== undefined && params.url !== null && params.url !== '';
  if (history !== undefined && history !== null && history !== '') {
    if (!isHistoryKind(history)) {
      throw new ActionFailure('INVALID_ARGUMENT',
        `history must be "back", "forward" or "reload" (got ${JSON.stringify(history)}).`);
    }
    if (hasUrl) {
      throw new ActionFailure('INVALID_ARGUMENT',
        'browser_navigate takes url or history, never both: pass url to open a page, or history to go back, forward or reload this tab.');
    }
    if (ignoreCache === true && history !== 'reload') {
      throw new ActionFailure('INVALID_ARGUMENT', 'ignoreCache applies to history "reload" only.');
    }
    return { kind: history };
  }
  if (ignoreCache === true) {
    throw new ActionFailure('INVALID_ARGUMENT',
      'ignoreCache applies to history "reload" only: browser_navigate { history: "reload", ignoreCache: true }.');
  }
  // The URL path, unchanged — including the error an absent or unusable url gets.
  return { kind: 'url', url: validateNavigationUrl(params.url) };
}

/**
 * Go back or forward in the tab's own history, or reload it. Chrome performs
 * the navigation; the load is waited for by the caller, exactly as it is for a
 * URL. A tab with nothing in that direction is refused, not retried.
 *
 * Only the tab's own history moves: `ctx.tabId` is the session's tab before and
 * after, so its tab group, the session record and every per-tab buffer keyed by
 * that id stay exactly as they were (0.9.1). Nothing here opens, groups or
 * replaces a tab.
 */
async function moveInHistory(ctx: ActionContext, kind: HistoryKind, ignoreCache: boolean, budgetMs: number): Promise<void> {
  const call = kind === 'back' ? chrome.tabs.goBack(ctx.tabId)
    : kind === 'forward' ? chrome.tabs.goForward(ctx.tabId)
      : ignoreCache ? chrome.tabs.reload(ctx.tabId, { bypassCache: true })
        : chrome.tabs.reload(ctx.tabId);
  const what = kind === 'reload' ? 'reload the page' : `go ${kind}`;
  try {
    await withTimeout(call, budgetMs, () => new ActionFailure(
      'TIMEOUT', `Chrome did not ${what} within ${seconds(budgetMs)} s.`, {
        evidence: { history: kind, waitingFor: 'the browser to start the navigation', elapsedMs: budgetMs },
        nextAction: 'The tab is busy or stuck. Check it with page_inspect, or open the page by url.',
      },
    ));
  } catch (err) {
    if (err instanceof ActionFailure) throw err;
    throw new ActionFailure('NAVIGATION_FAILED',
      `The tab cannot ${what}: ${err instanceof Error ? err.message : String(err)}`, {
        evidence: { history: kind },
        nextAction: kind === 'reload'
          ? 'Check the tab with page_inspect; the page may have been closed or replaced.'
          : 'This tab has no earlier page in its history: open a page with browser_navigate { url } first.',
      });
  }
}

export async function doNavigate(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const move = readMove(params);
  if (move.kind === 'url' && !originAllowed(ctx, move.url.origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${move.url.origin} is outside the allowed origins for this session.`);
  }
  const budgetMs = boundedTimeout(params.timeoutMs, LIMITS.NAVIGATION_TIMEOUT_MS);
  const untilLoad = params.waitUntil === 'load';
  const started = Date.now();
  await ensureDebuggerAttached(ctx.tabId);
  // Page events (commit, DOMContentLoaded, load, and an alert the page opens while it loads, which page_dialog then
  // answers) arrive only once Page is enabled; lifecycle events (networkAlmostIdle) only once asked for. Both are per
  // attach, so they are sent every navigation, side by side and bounded: a tab that holds them (an earlier navigation
  // still pending) loses only the early "dom", never the call. A failure is the same.
  await Promise.all([
    enablePage(ctx.tabId, PAGE_EVENTS_WAIT_MS).catch(() => undefined),
    setupBound(cdp(ctx.tabId, 'Page.setLifecycleEventsEnabled', { enabled: true }), PAGE_EVENTS_WAIT_MS).catch(() => undefined),
  ]);
  const watch = watchLoad(ctx.tabId);
  try {
    return await navigateWatched(id, ctx, params, move, budgetMs, untilLoad, started, watch.signals);
  } finally {
    watch.stop();
  }
}

async function navigateWatched(id: string, ctx: ActionContext, params: Params, move: Move, budgetMs: number,
  untilLoad: boolean, started: number, signals: LoadSignals): Promise<ActionResult> {
  // Where the tab was before a history move: the evidence names it, so an agent
  // can tell a reload of the same page from a move to another one.
  let fromUrl = '';
  if (move.kind === 'url') {
    // Page.navigate returns once the server has answered and the new document is
    // committed. A server that never answers must not hold the call past its
    // budget (audit AU-02): the tab may still finish loading later.
    const result = await withTimeout(
      cdp<{ errorText?: string }>(ctx.tabId, 'Page.navigate', { url: move.url.href }),
      budgetMs,
      () => new ActionFailure('TIMEOUT', `The server at ${move.url.origin} did not answer within ${seconds(budgetMs)} s.`, {
        evidence: { requestedUrl: move.url.href, waitingFor: 'server response', elapsedMs: Date.now() - started },
        nextAction: 'The site is slow or not answering. The tab may still finish loading: check with page_inspect, ' +
          `or retry browser_navigate with a larger timeoutMs (up to ${LIMITS.MAX_WAIT_MS}).`,
      }),
    );
    if (result?.errorText) {
      throw new ActionFailure('NAVIGATION_FAILED', `Navigation to ${move.url.href} failed: ${result.errorText}.`);
    }
  } else {
    fromUrl = (await chrome.tabs.get(ctx.tabId).catch(() => null))?.url ?? '';
    await moveInHistory(ctx, move.kind, params.ignoreCache === true, budgetMs);
    // Bounded and event-driven, never a sleep: until the main frame commits, the tab says "loading" or it is on
    // another URL, its status still describes the page it is leaving. A back-forward-cache restore commits too.
    const startBy = Date.now() + HISTORY_START_MS;
    while (!signals.committed && Date.now() < startBy && !ctx.signal?.aborted) {
      const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
      if (!tab || tab.status !== 'complete' || (tab.url ?? '') !== fromUrl) break;
      await nextWake(signals, Math.min(LOAD_RECHECK_MS, startBy - Date.now()), ctx.signal);
    }
  }
  mark(ctx, 'act', Date.now() - started);
  const waitStarted = Date.now();
  const loaded = await waitForLoad(ctx, signals, Math.max(0, budgetMs - (Date.now() - started)), untilLoad);
  mark(ctx, 'observe', Date.now() - waitStarted);
  const info = loaded ? await engine<LoadInfo>(ctx.tabId, 'loadInfo', {}, 2000).catch(() => null) : null;
  const state = await pageState(ctx.tabId);
  // The tab this call moved is `ctx.tabId` — the session's own tab — and it is named in the evidence of every
  // outcome, so an agent (and the person reading the log) can see that a back, a forward or a reload stayed in the
  // tab the session was already working in (0.9.1).
  const tabId = ctx.tabId;
  if (!state) {
    // A cancelled call says so, whatever closed its tab (C2).
    if (ctx.signal?.aborted) return failed(id, 'CANCELLED', 'The call was cancelled before it finished.');
    return failed(id, 'NO_ACTIVE_TAB', 'The tab was closed while it was navigating.', {
      evidence: move.kind === 'url'
        ? { requestedUrl: move.url.href, tabId }
        : { history: move.kind, fromUrl, tabId },
      nextAction: 'Call browser_new_tab, or browser_navigate { url } to open a page again.',
    });
  }
  const finalUrl = state.url;
  const finalOrigin = originOf(finalUrl);
  const evidence: Record<string, unknown> = move.kind === 'url'
    ? {
        requestedUrl: move.url.href,
        finalUrl,
        tabId,
        redirected: finalUrl !== move.url.href,
        crossOrigin: finalOrigin !== move.url.origin,
        loaded: loaded ?? false,
        elapsedMs: Date.now() - started,
      }
    : {
        history: move.kind,
        fromUrl,
        finalUrl,
        tabId,
        moved: finalUrl !== fromUrl,
        ...(params.ignoreCache === true ? { ignoreCache: true } : {}),
        loaded: loaded ?? false,
        elapsedMs: Date.now() - started,
      };
  for (const key of ['httpStatus', 'ttfbMs', 'domContentLoadedMs', 'loadMs'] as const) {
    if (info?.[key]) evidence[key] = info[key];
  }
  // A page the agent can work in is a web page, and that is decided first: a back that lands on chrome://, on a
  // downloaded file or on a PDF's own viewer document must be a failed navigation, never a "loaded" success and
  // never a crash in whatever comes next (0.9.1). The tab is not replaced: the session keeps it, unusable, until
  // the agent navigates it somewhere a page engine can run.
  if (!/^https?:/.test(finalUrl)) {
    const how = move.kind === 'url' ? 'Navigation' : `The ${move.kind === 'reload' ? 'reload' : `move ${move.kind}`}`;
    return failed(id, 'NAVIGATION_FAILED',
      `${how} ended on a non-web page (${finalUrl || 'unknown'}): BrowserZap can only act in a web page.`, {
        evidence: { ...evidence, nonWebPage: true },
        nextAction: 'Call browser_navigate { url } to open a web page in this tab; a browser page, a PDF and a ' +
          'download cannot be inspected or acted in.',
      }, state);
  }
  if (!loaded) {
    // The wording of the URL path is unchanged; a history move says which move it was.
    const message = move.kind === 'url'
      ? `The page at ${move.url.href} did not finish loading within ${seconds(budgetMs)} s.`
      : `The page did not finish loading within ${seconds(budgetMs)} s after the ` +
        `${move.kind === 'reload' ? 'reload' : `move ${move.kind}`}.`;
    return failed(id, 'TIMEOUT', message, {
      evidence: { ...evidence, waitingFor: 'page content' },
      nextAction: 'The server answered but the page is still loading. Check with page_inspect, or retry with a larger timeoutMs.',
    }, state);
  }
  if (!originAllowed(ctx, finalOrigin)) {
    return failed(id, 'POLICY_BLOCKED',
      `${move.kind === 'url' ? 'Navigation was redirected to' : 'The page the tab moved to is'} ${finalOrigin}, outside the allowed origins. No further actions will run there.`,
      { evidence }, state);
  }
  // A verification page (CAPTCHA, Cloudflare's check) is the person's to pass, whatever HTTP status it came with.
  if (info?.challenge && challengeStops(ctx, info.challenge, info.docId)) {
    return completed(id,
      `Navigated to ${finalOrigin}, which shows a verification page (${info.challenge.evidence}). ${info.challenge.kind === 'mfa' ? 'The code is for the user to enter; an agent types it only in bypass mode.' : 'BrowserZap does not solve CAPTCHAs.'}`, {
        evidence: { ...evidence, challenge: info.challenge },
        nextAction: 'Call task_pause with a message asking the user to complete verification, then task_resume.',
      }, state);
  }
  const status = info?.httpStatus ?? 0;
  if (status >= 400) {
    const retryable = RETRYABLE_STATUS.has(status);
    return failed(id, 'NAVIGATION_FAILED', `${finalOrigin} answered HTTP ${status} for ${new URL(finalUrl).pathname}.`, {
      evidence: { ...evidence, retryable },
      nextAction: retryable
        ? 'The server is busy or briefly unavailable. Wait a little and navigate again.'
        : 'The page is missing or not allowed. Check the URL; do not act on this error page.',
    }, state);
  }
  // A 200 that is the app's own error page is not a place to work: the run
  // must stop here, not act on it (D-34).
  const site = await siteErrorOn(ctx.tabId);
  if (site) {
    return failed(id, 'SITE_ERROR', `Navigated to ${finalOrigin}, but ${describeSiteError(site)}.`, {
      evidence: { ...evidence, siteError: site },
      nextAction: 'The site is showing its own error page rather than the page that was asked for. Wait a moment and ' +
        'navigate again; a saved workflow retries from the last page-opening step on its own.',
    }, state);
  }
  const title = state?.title || finalUrl;
  const domNote = loaded === 'dom' ? ' (usable; some resources are still loading)' : '';
  const summary = move.kind === 'url'
    ? evidence.crossOrigin
      ? `Navigated, but was redirected to a different origin: ${finalOrigin}. Treat it as a new site.`
      : `Navigated to "${title}"${domNote}.`
    : move.kind === 'reload'
      ? `Reloaded "${title}"${params.ignoreCache === true ? ' (the cache was bypassed)' : ''}${domNote}.`
      : `Went ${move.kind} to "${title}"${domNote}.`;
  return completed(id, summary, { evidence }, state);
}
