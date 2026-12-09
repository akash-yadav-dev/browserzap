/**
 * The site's own error page, seen from the action layer: the engine's rule plus
 * the one signal only the service worker has, a recent 5xx from the page's own
 * XHR/fetch (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md §3a).
 */

import type { SiteError } from '../types/engine';
import { BOOKKEEPING_TIMEOUT_MS, engine } from './engine-client';
import { networkState } from './network';

/** A 5xx this long ago is no longer about what the page shows now. */
const RECENT_SERVER_ERROR_MS = 10_000;

export function recentServerError(tabId: number): boolean {
  const net = networkState(tabId);
  return Boolean(net.lastServerError && net.lastServerError.ageMs <= RECENT_SERVER_ERROR_MS);
}

/** The page's site-error state now, or null. Never throws: this only colours a result. */
export async function siteErrorOn(tabId: number): Promise<SiteError | null> {
  try {
    const result = await engine<{ ok: true; siteError: SiteError | null }>(
      tabId, 'siteError', { network5xx: recentServerError(tabId) }, BOOKKEEPING_TIMEOUT_MS,
    );
    return result.ok ? result.siteError : null;
  } catch {
    return null;
  }
}

/**
 * The site-error check and (optionally) the change report in one bounded engine call (A3). A page that does not
 * answer in time gives neither, the same as the two separate reads did.
 */
export async function concludeReads(tabId: number, wantReport: boolean): Promise<{ site: SiteError | null; report: Record<string, unknown> | null }> {
  try {
    const result = await engine<{ ok: true; siteError: SiteError | null; report: Record<string, unknown> | null }>(
      tabId, 'conclude', { network5xx: recentServerError(tabId), report: wantReport }, BOOKKEEPING_TIMEOUT_MS,
    );
    if (!result.ok) return { site: null, report: null };
    const report = result.report;
    const added = report?.added as unknown[] | undefined;
    const removed = report?.removed as unknown[] | undefined;
    return { site: result.siteError, report: added?.length || removed?.length ? report : null };
  } catch {
    return { site: null, report: null };
  }
}

/** One sentence naming the error page, for a summary. */
export function describeSiteError(site: SiteError): string {
  return `the site is showing its own error page${site.status ? ` (HTTP ${site.status})` : ''}`;
}
