/**
 * browser_navigate: URL policy, the navigation itself, and waiting for the
 * page to load.
 */

import type { ActionResult } from '../types/protocol';
import { LIMITS } from '../types/limits';
import { type ActionContext, type Params, boundedTimeout, originAllowed, originOf, pageState } from './context';
import { ActionFailure, completed, failed } from './results';
import { poll } from './polling';
import { cdp, ensureDebuggerAttached } from './input';

/** A page counts as loaded once it has stayed "complete" this long. */
const SETTLE_WINDOW_MS = 60;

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

async function waitForSettledLoad(ctx: ActionContext, budgetMs: number): Promise<boolean> {
  let completeSince = 0;
  const outcome = await poll<true>({ budgetMs, intervalMs: 25, signal: ctx.signal }, async () => {
    const tab = await chrome.tabs.get(ctx.tabId).catch(() => {
      throw new ActionFailure('NO_ACTIVE_TAB', 'The tab was closed while it was loading.');
    });
    if (tab.status !== 'complete') {
      completeSince = 0;
      return { done: false };
    }
    completeSince ||= Date.now();
    // Stay complete for a moment so a script redirect (location.replace) is caught.
    return { done: Date.now() - completeSince >= SETTLE_WINDOW_MS };
  });
  return outcome.done;
}

export async function doNavigate(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const url = validateNavigationUrl(params.url);
  if (!originAllowed(ctx, url.origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${url.origin} is outside the allowed origins for this session.`);
  }
  await ensureDebuggerAttached(ctx.tabId);
  const result = await cdp<{ errorText?: string }>(ctx.tabId, 'Page.navigate', { url: url.href });
  if (result?.errorText) {
    throw new ActionFailure('NAVIGATION_FAILED', `Navigation to ${url.href} failed: ${result.errorText}.`);
  }
  const settled = await waitForSettledLoad(ctx, boundedTimeout(params.timeoutMs, LIMITS.NAVIGATION_TIMEOUT_MS));
  const state = await pageState(ctx.tabId);
  const finalUrl = state?.url ?? '';
  const finalOrigin = originOf(finalUrl);
  const evidence = {
    requestedUrl: url.href,
    finalUrl,
    redirected: finalUrl !== url.href,
    crossOrigin: finalOrigin !== url.origin,
    loaded: settled,
  };
  if (!settled) {
    return failed(id, 'TIMEOUT', `The page at ${url.href} did not finish loading in time.`, { evidence }, state);
  }
  if (!/^https?:/.test(finalUrl)) {
    return failed(id, 'NAVIGATION_FAILED', `Navigation ended on a non-web page (${finalUrl || 'unknown'}).`, { evidence }, state);
  }
  if (!originAllowed(ctx, finalOrigin)) {
    return failed(id, 'POLICY_BLOCKED',
      `Navigation was redirected to ${finalOrigin}, outside the allowed origins. No further actions will run there.`,
      { evidence }, state);
  }
  const summary = evidence.crossOrigin
    ? `Navigated, but was redirected to a different origin: ${finalOrigin}. Treat it as a new site.`
    : `Navigated to "${state?.title || finalUrl}".`;
  return completed(id, summary, { evidence }, state);
}
