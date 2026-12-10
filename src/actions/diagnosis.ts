/**
 * Why was it slow, or why did it fail? One word an agent (or a person reading
 * the session log) can act on, with the evidence behind it (docs/AUDIT.md
 * AU-12, ADR-007 "Diagnosing slowness").
 *
 *   server_slow      a page or API request has been waiting for the server for over a second
 *   server_error     the server answered with an HTTP error
 *   still_rendering  the page shows a spinner, progress bar or "Loading…" status
 *   downloading      the page is still loading (readyState, or requests still pending)
 *   page_busy        the page's main thread did not answer (a heavy app, a frozen tab)
 *   not_on_page      nothing is loading and nothing indicates work: the element really is not there
 *   site_error       the app replaced the page with its own error page (500, "something went wrong")
 *   press_unconfirmed  a click's press was sent, but the hit guard never saw it reach the element and the page showed
 *                    no effect; the element is there, so `not_on_page` would be wrong (fix round 4, V4-2)
 *   unknown          not enough to tell (the debugger is not attached, so the network is not visible)
 */

import type { ActionResult } from '../types/protocol';
import type { ActionContext } from './context';
import { engine } from './engine-client';
import { networkState, type NetworkState } from './network';

export { QUIET_MS } from './network';

export type LikelyCause =
  'server_slow' | 'server_error' | 'still_rendering' | 'downloading' | 'page_busy' | 'not_on_page' | 'site_error' | 'press_unconfirmed' | 'unknown';

export interface Diagnosis {
  likelyCause: LikelyCause;
  readyState?: string;
  busyIndicator?: string;
  pendingRequests?: number;
  slowestRequest?: NetworkState['slowest'];
  pageBusyMs?: number;
}

/** A request that has waited this long for the server counts as "the server is slow". */
const SLOW_REQUEST_MS = 1000;

const SERVER_TYPES = new Set(['Document', 'XHR', 'Fetch']);

export function isServerSlow(slowest: NetworkState['slowest']): boolean {
  return Boolean(slowest && slowest.ageMs >= SLOW_REQUEST_MS && SERVER_TYPES.has(slowest.type));
}

/** Look at the page now and say what it is doing. Never throws; costs one short engine call. */
export async function diagnose(ctx: ActionContext, { busyMs = 0 }: { busyMs?: number } = {}): Promise<Diagnosis> {
  const net = networkState(ctx.tabId);
  const page = await engine<{ readyState: string; indicator: string | null }>(ctx.tabId, 'busyState', {}, 1000).catch(() => null);
  const out: Diagnosis = { likelyCause: 'unknown' };
  if (page) out.readyState = page.readyState;
  if (page?.indicator) out.busyIndicator = page.indicator;
  if (net.tracked) out.pendingRequests = net.pending;
  if (net.slowest) out.slowestRequest = net.slowest;
  if (busyMs) out.pageBusyMs = busyMs;

  if (!page) out.likelyCause = 'page_busy';
  else if (isServerSlow(net.slowest)) out.likelyCause = 'server_slow';
  else if (page.indicator) out.likelyCause = 'still_rendering';
  else if (page.readyState !== 'complete' || net.pending > 0) out.likelyCause = 'downloading';
  else if (busyMs > 0) out.likelyCause = 'page_busy';
  else if (net.tracked) out.likelyCause = 'not_on_page';
  return out;
}

/** Why a step that succeeded had to wait, from what was seen while it waited. */
export function waitCause(waitedMs: number, busyMs: number, slowestSeen: NetworkState['slowest']): LikelyCause {
  if (busyMs * 2 >= waitedMs) return 'page_busy';
  if (isServerSlow(slowestSeen)) return 'server_slow';
  return 'still_rendering';
}

/** One sentence for a summary. */
export function describeCause(d: Diagnosis): string {
  const s = (ms: number) => `${Math.round(ms / 1000)} s`;
  switch (d.likelyCause) {
    case 'server_slow':
      return d.slowestRequest
        ? `Likely cause: the server is slow (still waiting for ${d.slowestRequest.url}, ${s(d.slowestRequest.ageMs)}).`
        : 'Likely cause: the server is slow.';
    case 'server_error':
      return 'Likely cause: the server answered with an error.';
    case 'still_rendering':
      return `Likely cause: the page is still working (it shows "${d.busyIndicator}").`;
    case 'downloading':
      return `Likely cause: the page is still loading${d.pendingRequests ? ` (${d.pendingRequests} request(s) pending)` : ''}.`;
    case 'page_busy':
      return 'Likely cause: the page is busy and did not respond (a heavy script, or a frozen tab).';
    case 'not_on_page':
      return 'Likely cause: nothing is loading and the page is idle, so the element is not on this page.';
    case 'site_error':
      return 'Likely cause: the site is showing its own error page instead of the content it was asked for.';
    case 'press_unconfirmed':
      return 'Likely cause: the press was sent, but the page showed no effect that confirms it reached the element.';
    default:
      return '';
  }
}

const DIAGNOSED_CODES = new Set(['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE', 'TIMEOUT', 'POSTCONDITION_NOT_MET', 'NAVIGATION_FAILED']);
const DIAGNOSED_ACTIONS = new Set(['click', 'fill', 'select_option', 'wait_for', 'navigate']);

/** Add `likelyCause` and its evidence to a failed result of a waiting action. */
export async function withDiagnosis(action: string, ctx: ActionContext, result: ActionResult): Promise<ActionResult> {
  if (result.success || !DIAGNOSED_ACTIONS.has(action) || !DIAGNOSED_CODES.has(result.code ?? '')) return result;
  const data = (result.data ?? {}) as { evidence?: Record<string, unknown>; summary?: string };
  const evidence = data.evidence ?? {};
  // The action already looked at the page and found the site's own error page:
  // that is the reason, and the summary already says so (D-34).
  if (evidence.likelyCause === 'site_error') return result;
  let d: Diagnosis;
  if (evidence.httpStatus && Number(evidence.httpStatus) >= 400) d = { likelyCause: 'server_error' };
  else if (evidence.waitingFor === 'server response') d = { likelyCause: 'server_slow', ...slowestOf(ctx) };
  else d = await diagnose(ctx, { busyMs: Number(evidence.pageBusyMs) || 0 });
  // An unconfirmed click (V3-1): the element was found and pressed, so an idle page does not mean it is missing (V4-2).
  // A page that is still loading or busy keeps that cause: the effect may yet come.
  if (evidence.pressUnseen === true && (d.likelyCause === 'not_on_page' || d.likelyCause === 'unknown')) {
    d = { ...d, likelyCause: 'press_unconfirmed' };
  }
  if (d.likelyCause === 'server_error' && result.code === 'NAVIGATION_FAILED') {
    data.evidence = { ...evidence, likelyCause: d.likelyCause };
    return result;
  }
  const { likelyCause, ...detail } = d;
  data.evidence = { ...evidence, likelyCause, ...detail };
  const sentence = describeCause(d);
  if (sentence) {
    data.summary = `${data.summary ?? result.error ?? ''} ${sentence}`.trim();
    result.error = data.summary;
  }
  result.data = data as ActionResult['data'];
  return result;
}

function slowestOf(ctx: ActionContext): Partial<Diagnosis> {
  const net = networkState(ctx.tabId);
  return net.slowest ? { slowestRequest: net.slowest } : {};
}
