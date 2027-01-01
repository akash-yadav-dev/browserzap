/**
 * Postcondition checks: watch the page after an action and say what changed.
 */

import type { Candidate, Expectation } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, mark, timed } from './context';
import { Navigating, engine } from './engine-client';
import { type Clock, MAX_POLL_MS, POLL_MS, poll, sleep } from './polling';
import { networkState, requestsSince } from './network';
import { requestCount } from './request-count';
import { ActionFailure } from './results';

export interface Before {
  docId: string;
  mutations: number;
  /** When the action began (Date.now()), so a change long before it is not taken for the page moving on its own. */
  at?: number;
  url: string;
  ref?: string;
  disclosureToken?: number;
  state?: Record<string, unknown>;
  /** The action itself is known to have had an effect the DOM does not show (focus moved, page scrolled). */
  acted?: boolean;
  /** A non-submitting key with no navigation or request hold. */
  ordinaryKey?: boolean;
  /** Tracked requests started when the action began, to tell "nothing happened" from "a request went out". */
  networkStarted?: number;
  networkTrackingId?: number;
  networkOutbound?: number;
  /** Main-frame navigation signals counted when the action began (network.ts `navigations`). */
  networkNavigations?: number;
  /** Main-frame XHR/fetch requests that may write, counted when the action began (network.ts `writes`). */
  networkWrites?: number;
  /** The acted-on element can load a new document by itself (a link, a submit control, inside a form). */
  mayNavigate?: boolean;
  /**
   * When the action started (Date.now()). Given, a settled page is not reported until the main-frame requests started
   * since then have ended and stayed quiet for a moment, bounded by LIMITS.NAVIGATION_FOLLOW_MS (F1).
   */
  networkSinceMs?: number;
}

/** After the action's own requests end, how long the page gets to draw what they brought before it counts as settled. */
const REQUEST_QUIET_MS = 150;
const DOM_QUIET_MS = 150;

export interface Observation {
  disclosureExpanded?: boolean;
  disclosureFallback?: string;
  ok: true;
  docId: string;
  url: string;
  title: string;
  readyState: string;
  mutations: number;
  /** When this was read (Date.now()). */
  at?: number;
  /** Distinct nodes changed since the action, not counting nodes that keep changing on their own. */
  changes?: number;
  /** ms since the latest of those changes. */
  changeQuietMs?: number | null;
  target?: Record<string, unknown>;
  /** A modal dialog open right now, when asked for once after an action. */
  modal?: { role: string; name: string | null } | null;
  expect?: {
    text?: boolean;
    target?: boolean;
    targetGone?: boolean;
    /** The `target` matched more than one element: waiting cannot fix that. */
    ambiguous?: boolean;
    candidates?: Candidate[];
  };
}

export interface FillApplied {
  ok: true;
  verified: boolean;
  method: string;
  length: number;
}

export function expectationMet(expect: Expectation, obs: Observation): boolean {
  if (expect.urlContains && !obs.url.includes(expect.urlContains)) return false;
  if (expect.text === undefined && !expect.target && !expect.targetGone) return true;
  const result = obs.expect;
  if (!result) return false;
  if (expect.text !== undefined && result.text !== true) return false;
  if (expect.target && result.target !== true) return false;
  if (expect.targetGone && result.targetGone !== true) return false;
  return true;
}

/**
 * A click that started a request can navigate a moment after the visible change
 * has settled (a form POST in a background tab, B-02). Keep watching, as a
 * bounded poll, so the evidence does not claim `navigated: false` about a page
 * that moved. Never fails the action: this only sharpens what is reported.
 */
async function followNavigation(ctx: ActionContext, before: Before, budgetMs: number): Promise<{ navigated: boolean; obs: Observation | null }> {
  let latest: Observation | null = null;
  let navigated = false;
  await poll<true>({ budgetMs, intervalMs: POLL_MS, maxIntervalMs: MAX_POLL_MS, signal: ctx.signal }, async () => {
    try {
      const obs = await engine<Observation>(ctx.tabId, 'observe', { since: before.mutations }, 2000);
      latest = obs;
      if (obs.docId !== before.docId || obs.url !== before.url) {
        navigated = true;
        return { done: true, value: true };
      }
      return { done: false };
    } catch (err) {
      // The document went away: that is the navigation being watched for. Keep
      // looking for the new document so the evidence can name its URL too. A tab
      // that was really closed (or a cancelled call) is not evidence — pass it on.
      if (err instanceof Navigating) {
        navigated = true;
        return { done: false };
      }
      if (err instanceof ActionFailure && (err.code === 'CANCELLED' || err.code === 'NO_ACTIVE_TAB')) throw err;
      return { done: false };
    }
  });
  return { navigated, obs: latest };
}

/**
 * Watch the page after an action. With an expectation, wait for it (bounded).
 * Without one, wait for the page to react and settle, and say honestly when
 * nothing observable happened.
 */
export async function observeAfter(
  ctx: ActionContext,
  before: Before,
  expect: Expectation | undefined,
  timeoutMs: number,
  clock?: Clock,
): Promise<Record<string, unknown>> {
  const start = Date.now();
  let navigated = false;
  let mutations = before.mutations;
  let domChanged = false;
  let lastChange = start;
  let last: Observation | null = null;
  let targetStateChanged = false;
  let appeared: { role: string; name: string | null } | null = null;
  const acted = before.acted === true;
  // When the page first looked settled while requests the action started were still loading (F1), or null.
  let heldSince: number | null = null;
  let panelSince: number | null = null;
  let verifiedToggle: boolean | undefined;
  let disclosureFallback: string | undefined;

  // URL-only expectations need no page probe; the engine call does the rest.
  const probeExpect = expect && (expect.text !== undefined || expect.target || expect.targetGone) ? expect : undefined;
  const watchStarted = Date.now();
  const outcome = await poll<boolean>({ clock, budgetMs: timeoutMs, intervalMs: POLL_MS, maxIntervalMs: MAX_POLL_MS, signal: ctx.signal, sleepFirst: true }, async () => {
    let obs: Observation;
    try {
      obs = await engine<Observation>(ctx.tabId, 'observe', { ref: before.ref, disclosureToken: before.disclosureToken, expect: probeExpect, since: before.mutations, sinceAt: before.at, modal: appeared === null });
    } catch (err) {
      if (err instanceof Navigating) {
        navigated = true;
        return { done: false };
      }
      throw err;
    }
    last = obs;
    disclosureFallback = obs.disclosureFallback;
    // A dialog often opens only after the request the action started, so keep
    // looking until one shows up (the `modal` probe costs one query while none has).
    if (!appeared && obs.modal) appeared = obs.modal;
    if (obs.docId !== before.docId) navigated = true;
    let changedNow = false;
    if (!navigated && obs.mutations !== mutations) {
      mutations = obs.mutations;
      changedNow = true;
      lastChange = Date.now();
    }
    // Only nodes that are not changing on their own count as the page reacting (AU-10).
    if (!navigated) domChanged = (obs.changes ?? (obs.mutations !== before.mutations ? 1 : 0)) > 0;
    if (before.state && obs.target && obs.target.connected !== false) {
      targetStateChanged = JSON.stringify({ ...before.state }) !== JSON.stringify(stripConnected(obs.target));
    }
    if (expect) return expectationMet(expect, obs) ? { done: true, value: true } : { done: false };
    if (navigated && obs.readyState === 'complete') return { done: true, value: false };
    // Settled: no change that counts for 150 ms (a ticker elsewhere does not keep the click waiting).
    const quietMs = obs.changes !== undefined && domChanged ? (obs.changeQuietMs ?? 0) : Date.now() - lastChange;
    if ((domChanged || targetStateChanged || acted) && quietMs > DOM_QUIET_MS) {
      // The page's own requests from this action are still loading, or just ended: what they bring (an SPA's panel,
      // drawn by the lazy script its fetch pulled in) is not on the page yet. Wait for them, bounded by the budget
      // main spent on its navigation follow after any request, so a click is never held longer than it was on main.
      if (before.networkSinceMs !== undefined && !navigated) {
        const work = requestsSince(ctx.tabId, before.networkSinceMs);
        if (work.pending > 0 || (work.quietMs !== null && work.quietMs <= REQUEST_QUIET_MS)) {
          heldSince ??= Date.now();
          if (Date.now() - heldSince < LIMITS.NAVIGATION_FOLLOW_MS) return { done: false, retryInMs: POLL_MS };
        }
      }
      if (before.disclosureToken !== undefined && !appeared && !navigated && obs.url === before.url
        && obs.readyState === 'complete' && obs.target?.connected === true) {
        verifiedToggle = obs.disclosureExpanded;
        // Focus or an unrelated mutation is not evidence that the panel opened.
        // Allow a delayed handler to run within the existing observation budget.
        if (disclosureFallback === 'state-unchanged' && !followWorthwhile(ctx, before)) {
          return { done: false };
        }
        // A CSS transition or lazy panel can outlast DOM quiet. Spend only
        // time already reserved for following a write, never a second budget.
        if (disclosureFallback === 'panel-not-ready' && followWorthwhile(ctx, before)) {
          panelSince ??= Date.now();
          heldSince ??= panelSince;
          const left = LIMITS.NAVIGATION_FOLLOW_MS - (Date.now() - heldSince);
          if (left > 0) return { done: false, retryInMs: Math.min(left, 120) };
        }
      }
      return { done: true, value: false };
    }
    // Once a key has changed the page, probe again when it can first be quiet.
    // A later mutation restarts the quiet period. Submits keep their request checks.
    if (before.ordinaryKey && domChanged && !navigated && obs.changeQuietMs != null) {
      return { done: false, retryInMs: DOM_QUIET_MS + 1 - Math.max(0, quietMs) };
    }
    // Something is happening: look again soon, so a settled page is noticed at once.
    return changedNow && domChanged ? { done: false, retryInMs: POLL_MS } : { done: false };
  });
  mark(ctx, 'observe', Date.now() - watchStarted);
  const heldMs = heldSince === null ? 0 : Date.now() - heldSince;
  const panelMs = panelSince === null || heldSince === null ? 0 : heldMs - (panelSince - heldSince);
  if (panelMs > 0) mark(ctx, 'panelWait', panelMs);
  if (heldMs > panelMs) mark(ctx, 'requests', heldMs - panelMs);
  if (outcome.value === true) return evidence(true);

  // The page settled, but the click started a request: a form POST in a
  // background tab often navigates just after the visible change (B-02).
  // Only when a navigation is possible (perf wave 1, A4): the element can navigate by itself, or the main frame
  // started loading a document. An SPA click that fetched data or loaded a lazy chunk no longer pays the follow.
  // The time already spent waiting for the action's requests counts against the follow: the observe watched for a
  // navigation all along, so together they never exceed main's follow.
  const followBudget = LIMITS.NAVIGATION_FOLLOW_MS - heldMs;
  if (!expect && !navigated && before.networkStarted !== undefined && followBudget > 0 && followWorthwhile(ctx, before)) {
    const started = Math.max(0, networkState(ctx.tabId).started - before.networkStarted);
    if (started > 0) {
      if (verifiedToggle !== undefined && deferDisclosure(ctx.tabId, before, followBudget)) {
        const result = evidence(undefined);
        // Report only what was verified. A late navigation is still possible.
        delete result.navigated;
        delete result.noObservableChange;
        return { ...result, disclosureExpanded: verifiedToggle, navigationPending: true, targetStateChanged: true };
      }
      if (before.disclosureToken !== undefined) disclosureFallback ??= verifiedToggle === undefined ? 'page-unsettled' : 'network-changed';
      const follow = await timed(ctx, 'follow', followNavigation(ctx, before, followBudget));
      if (follow.obs) last = follow.obs;
      if (follow.navigated) navigated = true;
    }
  }

  return evidence(expect ? false : undefined);

  function evidence(verified: boolean | undefined): Record<string, unknown> {
    const url = (last as Observation | null)?.url ?? before.url;
    const requestsStarted = before.networkStarted === undefined
      ? undefined
      : requestCount(before, networkState(ctx.tabId));
    const out: Record<string, unknown> = {
      ...(!navigated && !appeared && url === before.url && disclosureFallback ? { disclosureFallback } : {}),
      navigated,
      urlChanged: url !== before.url,
      domChanged,
      targetStateChanged,
      elapsedMs: Date.now() - start,
    };
    if (verified !== undefined) out.expectationMet = verified;
    if (requestsStarted !== undefined) out.requestsStarted = requestsStarted;
    if (appeared) out.appeared = appeared;
    // A request that went out is reported separately: a replay's in-place click
    // rule needs "no effect AND no request started", while `expectChange` keeps
    // meaning "nothing visible changed".
    if (!navigated && !domChanged && !targetStateChanged && !acted && url === before.url) {
      out.noObservableChange = true;
    }
    return out;
  }
}

/**
 * Whether a settled click may still be about to navigate (A4, R1-04). Followed when the element can navigate by
 * itself, when the main frame already started loading a document, or when the click sent a main-frame request that
 * may write (POST, PUT, PATCH, DELETE): a page often navigates once such a request answers. Read-only traffic (a GET
 * fetch, a lazy chunk) is not followed (owner decision N-6). Without a baseline, keep the old behaviour.
 */
function followWorthwhile(ctx: ActionContext, before: Before): boolean {
  if (before.mayNavigate !== false) return true;
  if (before.networkNavigations === undefined) return true;
  const now = networkState(ctx.tabId);
  if (now.navigations > before.networkNavigations) return true;
  return before.networkWrites !== undefined && (now.writes ?? 0) > before.networkWrites;
}

export function stripConnected(target: Record<string, unknown>): Record<string, unknown> {
  const { connected: _ignored, ...rest } = target;
  return rest;
}

// Keep the rest of the normal POST follow window on this tab. No background
// probes and no replay. A read can inspect the panel immediately.
interface PendingDisclosure {
  deadline: number;
  url: string;
  trackingId: number;
  navigations: number;
}
const pendingDisclosures = new Map<number, PendingDisclosure>();

function deferDisclosure(tabId: number, before: Before, budget: number): boolean {
  const now = networkState(tabId);
  if (before.mayNavigate !== false || before.networkTrackingId === undefined
    || now.trackingId !== before.networkTrackingId || now.navigations !== before.networkNavigations
    || before.networkSinceMs === undefined || requestsSince(tabId, before.networkSinceMs).pending) return false;
  pendingDisclosures.set(tabId, {
    deadline: Date.now() + budget, url: before.url, trackingId: now.trackingId, navigations: now.navigations,
  });
  return true;
}

export function forgetDisclosure(tabId: number): void {
  pendingDisclosures.delete(tabId);
}

export async function finishDisclosure(ctx: ActionContext, action: string): Promise<void> {
  const pending = pendingDisclosures.get(ctx.tabId);
  if (!pending) return;
  const left = pending.deadline - Date.now();
  if (action === 'measure' || action === 'check' || action === 'console' || action === 'style_list') return;
  if (action === 'inspect') {
    if (left <= 0) forgetDisclosure(ctx.tabId);
    return;
  }
  if (left > 0) await timed(ctx, 'navigationGuard', sleep(left, ctx.signal));
  const tab = await chrome.tabs.get(ctx.tabId);
  const current = networkState(ctx.tabId);
  if (pendingDisclosures.get(ctx.tabId) !== pending || ctx.signal?.aborted) {
    throw new ActionFailure('CANCELLED', 'The tab was released before the next action.');
  }
  forgetDisclosure(ctx.tabId);
  if (tab.url !== pending.url || tab.pendingUrl || tab.status === 'loading'
    || current.trackingId !== pending.trackingId || current.navigations !== pending.navigations) {
    throw new ActionFailure('NAVIGATION_FAILED', 'The page may have moved after the disclosure. The next action was not sent.', {
      nextAction: 'Run page_inspect before acting again.',
    });
  }
}
