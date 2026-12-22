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

/**
 * How long the site-error check on its own may take: main's bound. It is a safety signal (D-34), not bookkeeping: a
 * navigated page may first need the engine injected, and its error page's own scripts may be slow (R2-09).
 */
export const SITE_ERROR_TIMEOUT_MS = 3000;

/** The page's site-error state now, or null. Never throws: this only colours a result. */
export async function siteErrorOn(tabId: number): Promise<SiteError | null> {
  try {
    const result = await engine<{ ok: true; siteError: SiteError | null }>(
      tabId, 'siteError', { network5xx: recentServerError(tabId) }, SITE_ERROR_TIMEOUT_MS,
    );
    return result.ok ? result.siteError : null;
  } catch {
    return null;
  }
}

/**
 * The site-error check and (optionally) the change report in one bounded engine call (A3). The report is capped in
 * the page (R1-03); if the joint call does not answer within BOOKKEEPING_TIMEOUT_MS, the site-error check is always
 * asked again on its own with main's SITE_ERROR_TIMEOUT_MS bound, with or without a report and also after a click
 * that navigated (R2-09): a slow report or a fresh document never costs the safety check (D-34). Only the optional
 * report keeps the short bound. A page too busy for the second check too gives neither, as on main.
 */
export async function concludeReads(tabId: number, wantReport: boolean, guard: boolean | number = false): Promise<Concluded> {
  const joint = await concludeOnce(tabId, wantReport, guard);
  if (joint) return joint;
  return { site: await siteErrorOn(tabId), report: null };
}

interface Concluded {
  site: SiteError | null;
  report: Record<string, unknown> | null;
  /** The hit guard cancelled a press that arrived after the click returned (R1-05): nothing was clicked. */
  blocked?: boolean;
  /** When the guard was asked: what it said (`hit`, `blocked`, `waiting`, `none`); absent when it was not answered. */
  guard?: string;
}

/** `guard`: ask the hit guard too; a number is the click attempt's guard id (V3-1). */
async function concludeOnce(tabId: number, wantReport: boolean, guard: boolean | number): Promise<Concluded | null> {
  try {
    const result = await engine<{ ok: true; siteError: SiteError | null; report: Record<string, unknown> | null; guard?: string }>(
      tabId, 'conclude', {
        network5xx: recentServerError(tabId), report: wantReport,
        ...(guard !== false ? { guard: true } : {}), ...(typeof guard === 'number' ? { guardId: guard } : {}),
      }, BOOKKEEPING_TIMEOUT_MS,
    );
    if (!result.ok) return { site: null, report: null };
    const report = result.report;
    const added = report?.added as unknown[] | undefined;
    const removed = report?.removed as unknown[] | undefined;
    return {
      site: result.siteError,
      report: added?.length || removed?.length ? report : null,
      ...(result.guard === 'blocked' ? { blocked: true } : {}),
      ...(typeof result.guard === 'string' ? { guard: result.guard } : {}),
    };
  } catch {
    return null;
  }
}

/** One sentence naming the error page, for a summary. */
export function describeSiteError(site: SiteError): string {
  return `the site is showing its own error page${site.status ? ` (HTTP ${site.status})` : ''}`;
}

/** What an agent can do on a page that is showing the site's own error page. */
export const SITE_ERROR_NEXT =
  'The site showed its own error page and will not recover by itself. Wait a moment, then go back (browser_navigate) ' +
  'and try again; a saved workflow retries from the last page-opening step on its own.';
