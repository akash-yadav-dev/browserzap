/**
 * browser_navigate: URL policy, the navigation itself, and waiting for the
 * page to load. Moves through the tab's own history — back, forward, reload —
 * and nothing else (0.9.1).
 */

import type { ActionResult } from '../types/protocol';
import { LIMITS } from '../types/limits';
import { type ActionContext, type Params, boundedTimeout, originAllowed, originOf, pageState } from './context';
import { ActionFailure, completed, failed } from './results';
import { poll, withTimeout } from './polling';
import { engine } from './engine-client';
import { cdp, ensureDebuggerAttached } from './input';
import { describeSiteError, siteErrorOn } from './site';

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

/** Wait for the page to load: "full" (load event), "dom" (DOM ready, something still loading) or null. */
async function waitForLoad(ctx: ActionContext, budgetMs: number): Promise<'full' | 'dom' | null> {
  const deadline = Date.now() + budgetMs;
  let completeSince = 0;
  let domSince = 0;
  let lastProbe = 0;
  const outcome = await poll<'full' | 'dom'>({ budgetMs, intervalMs: 25, signal: ctx.signal }, async () => {
    const tab = await chrome.tabs.get(ctx.tabId).catch(() => {
      throw new ActionFailure('NO_ACTIVE_TAB', 'The tab was closed while it was loading.');
    });
    if (tab.status === 'complete') {
      completeSince ||= Date.now();
      return Date.now() - completeSince >= SETTLE_WINDOW_MS ? { done: true, value: 'full' } : { done: false };
    }
    completeSince = 0;
    if (/^https?:/.test(tab.url ?? '') && Date.now() - lastProbe >= DOM_PROBE_MS) {
      lastProbe = Date.now();
      const probeMs = Math.max(250, Math.min(2000, deadline - Date.now()));
      const ready = await engine<LoadInfo>(ctx.tabId, 'loadInfo', {}, probeMs).then((i) => i.readyState !== 'loading' || i.editorReady === true, () => false);
      domSince = ready ? domSince || Date.now() : 0;
    }
    return domSince && Date.now() - domSince >= DOM_GRACE_MS ? { done: true, value: 'dom' } : { done: false };
  });
  return outcome.done ? outcome.value ?? null : domSince ? 'dom' : null;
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
  const started = Date.now();
  await ensureDebuggerAttached(ctx.tabId);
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
    // Bounded poll, never a sleep: until the tab says "loading" (or is on
    // another URL) its status still describes the page it is leaving.
    await poll<true>({ budgetMs: HISTORY_START_MS, intervalMs: 25, signal: ctx.signal }, async () => {
      const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
      if (!tab) return { done: true, value: true };
      return { done: tab.status !== 'complete' || (tab.url ?? '') !== fromUrl, value: true };
    });
  }
  const loaded = await waitForLoad(ctx, Math.max(0, budgetMs - (Date.now() - started)));
  const info = loaded ? await engine<LoadInfo>(ctx.tabId, 'loadInfo', {}, 2000).catch(() => null) : null;
  const state = await pageState(ctx.tabId);
  // The tab this call moved is `ctx.tabId` — the session's own tab — and it is named in the evidence of every
  // outcome, so an agent (and the person reading the log) can see that a back, a forward or a reload stayed in the
  // tab the session was already working in (0.9.1).
  const tabId = ctx.tabId;
  if (!state) {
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
  if (info?.challenge && !ctx.challengeCleared(info.docId)) {
    return completed(id,
      `Navigated to ${finalOrigin}, which shows a verification page (${info.challenge.evidence}). BrowserZap does not automate CAPTCHA or MFA steps.`, {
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
