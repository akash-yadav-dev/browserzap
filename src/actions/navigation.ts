/**
 * browser_navigate: URL policy, the navigation itself, and waiting for the
 * page to load.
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

export async function doNavigate(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const url = validateNavigationUrl(params.url);
  if (!originAllowed(ctx, url.origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${url.origin} is outside the allowed origins for this session.`);
  }
  const budgetMs = boundedTimeout(params.timeoutMs, LIMITS.NAVIGATION_TIMEOUT_MS);
  const started = Date.now();
  await ensureDebuggerAttached(ctx.tabId);
  // Page.navigate returns once the server has answered and the new document is
  // committed. A server that never answers must not hold the call past its
  // budget (audit AU-02): the tab may still finish loading later.
  const result = await withTimeout(
    cdp<{ errorText?: string }>(ctx.tabId, 'Page.navigate', { url: url.href }),
    budgetMs,
    () => new ActionFailure('TIMEOUT', `The server at ${url.origin} did not answer within ${seconds(budgetMs)} s.`, {
      evidence: { requestedUrl: url.href, waitingFor: 'server response', elapsedMs: Date.now() - started },
      nextAction: 'The site is slow or not answering. The tab may still finish loading: check with page_inspect, ' +
        `or retry browser_navigate with a larger timeoutMs (up to ${LIMITS.MAX_WAIT_MS}).`,
    }),
  );
  if (result?.errorText) {
    throw new ActionFailure('NAVIGATION_FAILED', `Navigation to ${url.href} failed: ${result.errorText}.`);
  }
  const loaded = await waitForLoad(ctx, Math.max(0, budgetMs - (Date.now() - started)));
  const info = loaded ? await engine<LoadInfo>(ctx.tabId, 'loadInfo', {}, 2000).catch(() => null) : null;
  const state = await pageState(ctx.tabId);
  const finalUrl = state?.url ?? '';
  const finalOrigin = originOf(finalUrl);
  const evidence: Record<string, unknown> = {
    requestedUrl: url.href,
    finalUrl,
    redirected: finalUrl !== url.href,
    crossOrigin: finalOrigin !== url.origin,
    loaded: loaded ?? false,
    elapsedMs: Date.now() - started,
  };
  for (const key of ['httpStatus', 'ttfbMs', 'domContentLoadedMs', 'loadMs'] as const) {
    if (info?.[key]) evidence[key] = info[key];
  }
  if (!loaded) {
    return failed(id, 'TIMEOUT', `The page at ${url.href} did not finish loading within ${seconds(budgetMs)} s.`, {
      evidence: { ...evidence, waitingFor: 'page content' },
      nextAction: 'The server answered but the page is still loading. Check with page_inspect, or retry with a larger timeoutMs.',
    }, state);
  }
  if (!/^https?:/.test(finalUrl)) {
    return failed(id, 'NAVIGATION_FAILED', `Navigation ended on a non-web page (${finalUrl || 'unknown'}).`, { evidence }, state);
  }
  if (!originAllowed(ctx, finalOrigin)) {
    return failed(id, 'POLICY_BLOCKED',
      `Navigation was redirected to ${finalOrigin}, outside the allowed origins. No further actions will run there.`,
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
  const summary = evidence.crossOrigin
    ? `Navigated, but was redirected to a different origin: ${finalOrigin}. Treat it as a new site.`
    : `Navigated to "${state?.title || finalUrl}"${loaded === 'dom' ? ' (usable; some resources are still loading)' : ''}.`;
  return completed(id, summary, { evidence }, state);
}
