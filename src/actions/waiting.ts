/**
 * `wait_for_state`: waiting on evidence, never on a fixed sleep (ADR-007).
 */

import type { ActionResult } from '../types/protocol';
import type { Candidate, EngineFailure, Expectation, RequestPattern, ResolvedTarget, Target } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, boundedTimeout, pageState, type Params } from './context';
import { ActionFailure, completed, failed, fromEngine } from './results';
import { MAX_POLL_MS, poll, POLL_MS } from './polling';
import { engine, Navigating } from './engine-client';
import { ensureDebuggerAttached } from './debugger';
import { expectationMet, type Observation } from './verify';
import { networkState, retryCheckpoint } from './network';
import { describeSiteError, SITE_ERROR_NEXT, siteErrorOn } from './site';
import { findRequests } from './devlog';
import { checkPage } from './policy';
import { describeWaitTarget } from './targeting';

/**
 * `wait_for_state` — wait on evidence, never on a fixed sleep (ADR-007).
 *
 * Kinds, all bounded by `timeoutMs` and combined with AND:
 *   urlContains / text / target / targetGone   what the page shows (existing)
 *   indicatorGone                              no visible spinner or "Loading…" left
 *   actionable                                 the target is visible, enabled, uncovered and stable
 *   networkQuiet                               no tracked request in flight, quiet for SETTLE_QUIET_MS
 *   requestDone                                a matching request answered (4xx/5xx stops at once)
 *
 * The last four are the resolver engine's vocabulary (0.6.0); they also report
 * `notReady` so a caller can say what it was waiting on.
 */
export async function doWaitFor(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const expect: Expectation = {
    urlContains: params.urlContains as string | undefined,
    text: params.text as string | undefined,
    target: params.target as Target | undefined,
    targetGone: params.targetGone as Target | undefined,
    networkQuiet: params.networkQuiet === true ? true : undefined,
    requestDone: params.requestDone as RequestPattern | undefined,
    indicatorGone: params.indicatorGone === true ? true : undefined,
    actionable: params.actionable as Target | undefined,
  };
  const pageWait = expect.text !== undefined || Boolean(expect.target) || Boolean(expect.targetGone);
  const networkWait = Boolean(expect.networkQuiet || expect.requestDone);
  if (!expect.urlContains && !pageWait && !expect.indicatorGone && !expect.actionable && !networkWait) {
    throw new ActionFailure('INVALID_ARGUMENT',
      'wait_for_state needs one of urlContains, text, target, targetGone, networkQuiet, requestDone, indicatorGone or actionable.');
  }
  if (expect.requestDone && (typeof expect.requestDone.pathContains !== 'string' || !expect.requestDone.pathContains)) {
    throw new ActionFailure('INVALID_ARGUMENT', 'requestDone needs pathContains: a fragment of the request path.');
  }
  // Network conditions come from the debugger's own view of the page.
  if (networkWait) await ensureDebuggerAttached(ctx.tabId);

  const timeoutMs = boundedTimeout(params.timeoutMs, LIMITS.DEFAULT_EXPECT_TIMEOUT_MS);
  // Only the new kinds report progress, so only they can stall: an existing
  // text/target wait keeps its full budget, exactly as before.
  const trackStall = Boolean(expect.networkQuiet || expect.requestDone || expect.indicatorGone || expect.actionable);
  const state = {
    completed: false,
    stalled: false,
    progress: '',
    progressAt: Date.now(),
    notReady: null as string | null,
    ambiguity: null as Candidate[] | null,
    terminal: null as { code: 'POSTCONDITION_NOT_MET'; message: string; evidence: Record<string, unknown> } | null,
    point: null as { x: number; y: number } | null,
  };
  let lastUrl = page.url;
  const outcome = await poll<true>({ budgetMs: timeoutMs, intervalMs: POLL_MS, maxIntervalMs: MAX_POLL_MS, signal: ctx.signal }, async () => {
    const progress: string[] = [];
    let done = true;
    // Something the page is still working on (a request in flight, a spinner, a
    // target that is there but not usable yet) is evidence that waiting is
    // justified — it must never be mistaken for "the condition has not moved".
    let alive = false;

    if (expect.urlContains) {
      const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
      if (tab?.url) lastUrl = tab.url;
      if (!lastUrl.includes(expect.urlContains)) { done = false; progress.push('url'); }
    }

    if (pageWait) {
      try {
        const obs = await engine<Observation>(ctx.tabId, 'observe', {
          expect: { text: expect.text, target: expect.target, targetGone: expect.targetGone },
        });
        lastUrl = obs.url;
        // More than one element matches the target. Waiting cannot fix that, and
        // "the first" would be a guess, so answer at once with the candidates —
        // exactly what element_click does (ADR-007 §2; defect D-31).
        if (expect.target && obs.expect?.ambiguous) {
          state.ambiguity = obs.expect.candidates ?? [];
          return { done: true, value: true };
        }
        if (!expectationMet({ text: expect.text, target: expect.target, targetGone: expect.targetGone }, obs)) {
          done = false;
          progress.push(`dom=${obs.mutations}`);
        }
      } catch (err) {
        if (!(err instanceof Navigating)) throw err;
        done = false;
      }
    }

    if (expect.indicatorGone) {
      try {
        const busy = await engine<{ ok: boolean; indicator: string | null }>(ctx.tabId, 'busyState', {}, 2000);
        if (busy.ok && busy.indicator) { done = false; alive = true; progress.push(`indicator=${busy.indicator}`); }
      } catch (err) {
        // A page too busy to answer is still working.
        if (!(err instanceof Navigating) && !(err instanceof ActionFailure && err.code === 'TIMEOUT')) throw err;
        done = false;
        alive = true;
      }
    }

    if (expect.actionable) {
      const resolved = await engine<ResolvedTarget | EngineFailure>(ctx.tabId, 'resolve', {
        target: expect.actionable, purpose: 'click', scroll: true,
      });
      if (!resolved.ok) {
        if (resolved.code === 'TARGET_AMBIGUOUS') {
          state.ambiguity = resolved.candidates ?? [];
          return { done: true, value: true };
        }
        if (['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE', 'STALE_SNAPSHOT'].includes(resolved.code)) {
          done = false;
          state.notReady = resolved.message;
          // Present but not usable (disabled, covered), or mid-refresh: the page
          // is getting there. Nothing found at all is not: a wrong page stays wrong.
          if (resolved.code !== 'TARGET_NOT_FOUND') alive = true;
          progress.push(resolved.code);
        } else {
          throw fromEngine(resolved);
        }
      } else if (!resolved.point) {
        done = false;
        alive = true;
        state.notReady = 'the target has no visible position yet';
        progress.push('no-point');
      } else {
        // Stable: the same point twice, at least two frames apart (40 ms poll).
        const steady = Boolean(state.point && state.point.x === resolved.point.x && state.point.y === resolved.point.y);
        state.point = resolved.point;
        if (!steady) { done = false; alive = true; progress.push('moving'); }
      }
    }

    if (expect.networkQuiet) {
      const net = networkState(ctx.tabId);
      if (net.tracked && (net.pending > 0 || net.quietMs < LIMITS.SETTLE_QUIET_MS)) {
        done = false;
        // A request still in flight is the page working, however long it takes.
        if (net.pending > 0) alive = true;
        state.notReady = net.pending > 0 ? `${net.pending} request(s) still in flight` : 'the page was busy a moment ago';
        progress.push(`pending=${net.pending}`);
      }
    }

    if (expect.requestDone) {
      const match = findRequests(ctx.tabId, {
        method: expect.requestDone.method,
        pathContains: expect.requestDone.pathContains,
      });
      if (match.done) {
        const status = match.done.status;
        if (match.done.failed || (status !== null && status >= 400)) {
          state.terminal = {
            code: 'POSTCONDITION_NOT_MET',
            message: `The request ${expect.requestDone.method ?? ''} …${expect.requestDone.pathContains} ` +
              (match.done.failed ? `failed (${match.done.failed})` : `answered ${status}`) + '. Waiting longer will not change that.',
            evidence: { requestStatus: status, requestFailed: match.done.failed ?? null },
          };
          return { done: true, value: true };
        }
      } else {
        done = false;
        if (match.waiting > 0) alive = true;
        state.notReady = match.waiting ? 'the request has not answered yet' : 'the request has not started yet';
        progress.push(match.waiting ? 'request-waiting' : 'request-absent');
      }
    }

    if (done) { state.completed = true; return { done: true, value: true }; }

    const key = progress.join('|');
    if (key !== state.progress || alive) {
      state.progress = key;
      state.progressAt = Date.now();
    } else if (trackStall && Date.now() - state.progressAt >= LIMITS.STALL_MS) {
      state.stalled = true;
      return { done: true, value: true };
    }
    return { done: false };
  });

  if (state.ambiguity) {
    const target = expect.target ?? expect.actionable!;
    return failed(id, 'TARGET_AMBIGUOUS',
      `${state.ambiguity.length} elements match ${describeWaitTarget(target)}. Nothing was done. ` +
        'Use a ref from the candidates, or add role/within to narrow it.',
      {
        evidence: { elapsedMs: outcome.elapsedMs, url: lastUrl },
        payload: { candidates: state.ambiguity },
        nextAction: 'Call again with one of the candidate refs, or add role/within.',
      }, await pageState(ctx.tabId));
  }
  if (state.terminal) {
    return failed(id, state.terminal.code, state.terminal.message, {
      evidence: { ...state.terminal.evidence, elapsedMs: outcome.elapsedMs, url: lastUrl },
      nextAction: 'Inspect what the request answered; waiting for the same request again will not help.',
    }, await pageState(ctx.tabId));
  }
  if (state.completed) {
    const page = await pageState(ctx.tabId);
    const evidence: Record<string, unknown> = { elapsedMs: outcome.elapsedMs, url: lastUrl };
    if (expect.actionable && expect.networkQuiet) {
      const net = networkState(ctx.tabId);
      evidence.retryCheckpoint = retryCheckpoint(net.trackingId, net.outbound);
    }
    return completed(id, 'The expected state was reached.', { evidence }, page);
  }
  // The state will never come: the app replaced the page with its own error
  // page. Say so, so the reason a replay stopped is visible (D-34).
  const site = await siteErrorOn(ctx.tabId);
  const why = state.stalled ? ` Nothing changed for ${LIMITS.STALL_MS} ms, so waiting longer would not help.` : '';
  return failed(id, 'TIMEOUT', `The expected state did not appear within ${timeoutMs} ms.${why}` +
    (site ? ` ${describeSiteError(site)} instead.` : ''), {
    evidence: {
      elapsedMs: outcome.elapsedMs,
      url: lastUrl,
      ...(state.notReady ? { notReady: state.notReady } : {}),
      ...(state.stalled ? { stalled: true } : {}),
      ...(site ? { likelyCause: 'site_error', siteError: site } : {}),
    },
    nextAction: site ? SITE_ERROR_NEXT : undefined,
  }, await pageState(ctx.tabId));
}
