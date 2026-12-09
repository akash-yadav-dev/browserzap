/**
 * The service worker's line to the page engine (src/engine/page-engine.ts),
 * which runs in the page's isolated world via chrome.scripting.
 */

import type { EngineFailure } from '../types/engine';
import { type ActionContext, mark } from './context';
import { ActionFailure } from './results';
import { type Clock, POLL_MS, poll, realClock, withTimeout } from './polling';
import { networkState, type NetworkState } from './network';

/** No single page-engine call may take longer; a stuck page fails clearly. */
const ENGINE_CALL_TIMEOUT_MS = 10_000;
/**
 * Bound on best-effort bookkeeping around an action (tab snapshots, the site-error check, canvas detection, overlays):
 * each already returns null on failure, so a busy page must not hold the reply for up to ENGINE_CALL_TIMEOUT_MS
 * (perf wave 1, A2 / audit F1). The call itself still runs in the page; only the wait for it is cut short.
 */
export const BOOKKEEPING_TIMEOUT_MS = 500;
export const TARGET_POLL_START_MS = 50;
const TARGET_POLL_MAX_MS = 250;

/** Runs inside the page's isolated world. Must stay self-contained. */
function callEngine(op: string, args: Record<string, unknown>): unknown {
  const engine = (globalThis as { __browserzapEngine?: { run: (o: string, a: Record<string, unknown>) => unknown } }).__browserzapEngine;
  return engine ? engine.run(op, args) : { missing: true };
}

export class Navigating extends Error {}

function classifyScriptingError(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  if (/No tab with id/i.test(message)) throw new ActionFailure('NO_ACTIVE_TAB', 'The tab was closed.');
  if (/Cannot access|cannot be scripted|showing error page|chrome:\/\/|extensions gallery/i.test(message)) {
    throw new ActionFailure('UNSUPPORTED_PAGE', `BrowserZap cannot act on this page (${message}).`);
  }
  if (/frame|document|removed|navigat|context invalidated|Receiving end/i.test(message)) {
    throw new Navigating(message);
  }
  throw new ActionFailure('INTERNAL', message);
}

export function engine<T>(tabId: number, op: string, args: Record<string, unknown> = {}, timeoutMs = ENGINE_CALL_TIMEOUT_MS): Promise<T> {
  return withTimeout(engineCall<T>(tabId, op, args), timeoutMs, () => new ActionFailure(
    'TIMEOUT',
    'The page did not respond in time. It may be busy, frozen, or still loading.',
    { nextAction: 'Try page_inspect again; if it keeps failing, ask the user to check the tab.' },
  ));
}

/** Run one page-engine operation (injecting the engine if needed). Used by teach-by-demonstration. */
export function runEngine<T>(tabId: number, op: string, args: Record<string, unknown> = {}, timeoutMs = ENGINE_CALL_TIMEOUT_MS): Promise<T> {
  return engine<T>(tabId, op, args, timeoutMs);
}

/** Engine round trips started per tab, for `evidence.timings.engineCalls` (A1). Removed with the tab. */
const engineCalls = new Map<number, number>();
export function engineCallCount(tabId: number): number {
  return engineCalls.get(tabId) ?? 0;
}
chrome.tabs.onRemoved.addListener((tabId) => { engineCalls.delete(tabId); });

async function engineCall<T>(tabId: number, op: string, args: Record<string, unknown>): Promise<T> {
  engineCalls.set(tabId, (engineCalls.get(tabId) ?? 0) + 1);
  const call = async () => {
    try {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: callEngine,
        args: [op, args],
      });
      return frame?.result as unknown;
    } catch (err) {
      return classifyScriptingError(err);
    }
  };
  let result = await call();
  if (result && typeof result === 'object' && (result as { missing?: boolean }).missing) {
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['engine.js'] });
    } catch (err) {
      classifyScriptingError(err);
    }
    result = await call();
  }
  if (result === null || result === undefined) throw new Navigating('engine returned nothing');
  return result as T;
}

/** Retry an engine call across a navigation, until the deadline. */
export async function engineSettled<T>(ctx: ActionContext, op: string, args: Record<string, unknown>, deadline: number): Promise<T> {
  const outcome = await poll<T>({ budgetMs: Math.max(0, deadline - Date.now()), intervalMs: POLL_MS, signal: ctx.signal }, async () => {
    try {
      return { done: true, value: await engine<T>(ctx.tabId, op, args) };
    } catch (err) {
      if (!(err instanceof Navigating) || Date.now() > deadline) throw err;
      return { done: false };
    }
  });
  if (!outcome.done) throw new Navigating('the page kept navigating');
  return outcome.value as T;
}

/** Failures that can clear up on their own while a slow page renders. Ambiguity, staleness and policy never do. */
const WAITABLE_CODES = new Set<string>(['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE']);

/** How long a missing target with near misses, on a page that has stopped changing, is waited for (A8). */
export const FAIL_FAST_MS = 1000;

/**
 * Stop waiting for a missing target early (perf wave 1, A8; NEEDS OWNER, ADR-007 §Revision "rejected: stopping
 * early when the page looks idle"). Deliberately narrow, so a slow page is still waited for:
 * - only TARGET_NOT_FOUND that came with near-miss candidates (most likely a wrong or changed name),
 * - only when the caller gave no timeoutMs (an explicit bound is always honoured),
 * - only when the request table is visible and quiet (a form waiting on its server is not idle),
 * - only when the page's DOM has not changed for FAIL_FAST_MS, and at least FAIL_FAST_MS was waited.
 * Pure, so a unit test can drive it.
 */
export function shouldFailFast(input: {
  result: { ok: boolean; code?: string; candidates?: unknown[] };
  allowed: boolean;
  elapsedMs: number;
  domQuietMs: number;
  network: Pick<NetworkState, 'tracked' | 'settle'>;
}): boolean {
  const { result, allowed, elapsedMs, domQuietMs, network } = input;
  if (!allowed || result.ok || result.code !== 'TARGET_NOT_FOUND' || !result.candidates?.length) return false;
  if (elapsedMs < FAIL_FAST_MS || domQuietMs < FAIL_FAST_MS) return false;
  return network.tracked && network.settle.pending === 0;
}

/** What a target wait reads; injected so a fake clock and a fake engine can drive it (A17). */
export interface TargetWaitDeps {
  clock: Clock;
  call: <T>(tabId: number, op: string, args: Record<string, unknown>, timeoutMs: number) => Promise<T>;
  network: (tabId: number) => NetworkState;
}

const realTargetDeps: TargetWaitDeps = { clock: realClock, call: engine, network: networkState };

/**
 * Run a target-resolving engine operation, polling while the target is not
 * there yet or not yet usable: a form still loading, a button still disabled,
 * a spinner still covering it. Polls at 50 ms, backing off to 250 ms, and
 * returns the moment the target is ready, or the last failure when `waitMs`
 * runs out. A failing call changes nothing on the page, so retrying it is safe.
 *
 * A page whose main thread is blocked (a heavy app booting) cannot answer the
 * engine at all; within the wait that is retried too, and the time it was
 * unresponsive is reported as `busyMs` (audit AU-06).
 *
 * The slowest request the page was waiting on is remembered (`slowestSeen`)
 * to explain a slow wait (audit AU-12). The wait never stops early because the
 * page looks idle: a page that reveals content on its own timer looks exactly
 * like an idle one, and the caller chose the bound.
 */
export async function untilTargetReady<T extends { ok: boolean }>(
  ctx: Pick<ActionContext, 'tabId' | 'signal' | 'timings'>,
  op: string,
  args: Record<string, unknown>,
  waitMs: number,
  options: { failFast?: boolean } = {},
  deps: TargetWaitDeps = realTargetDeps,
): Promise<{ result: T | EngineFailure; waitedMs: number; busyMs: number; slowestSeen?: NetworkState['slowest']; failedFast?: boolean }> {
  const { clock } = deps;
  const began = clock.now();
  try {
    return await targetWait<T>(ctx, op, args, waitMs, options, deps);
  } finally {
    mark(ctx, 'resolve', clock.now() - began);
  }
}

async function targetWait<T extends { ok: boolean }>(
  ctx: Pick<ActionContext, 'tabId' | 'signal'>,
  op: string,
  args: Record<string, unknown>,
  waitMs: number,
  options: { failFast?: boolean },
  deps: TargetWaitDeps,
): Promise<{ result: T | EngineFailure; waitedMs: number; busyMs: number; slowestSeen?: NetworkState['slowest']; failedFast?: boolean }> {
  const { clock } = deps;
  const deadline = clock.now() + waitMs;
  let lastMutations: number | undefined;
  let lastChangeAt = clock.now();
  let failedFast = false;
  let busyMs = 0;
  let busyError: unknown = null;
  let slowestSeen: NetworkState['slowest'];
  // How many times the page was asked. A target that is ready on the first
  // check cost no wait at all: the first check's own round-trip is not waiting,
  // and is not reported as `waitedForTargetMs` (ADR-007).
  let checks = 0;
  const outcome = await poll<T | EngineFailure>(
    { budgetMs: waitMs, intervalMs: TARGET_POLL_START_MS, maxIntervalMs: TARGET_POLL_MAX_MS, signal: ctx.signal, clock },
    async (elapsedMs) => {
      checks += 1;
      let result: T | EngineFailure;
      const callStarted = clock.now();
      // While waiting, one unanswered call must not outlast the wait itself.
      const callMs = waitMs > 0 ? Math.max(1000, Math.min(ENGINE_CALL_TIMEOUT_MS, deadline - callStarted)) : ENGINE_CALL_TIMEOUT_MS;
      try {
        result = await deps.call<T | EngineFailure>(ctx.tabId, op, args, callMs);
      } catch (err) {
        const busy = err instanceof ActionFailure && err.code === 'TIMEOUT';
        if (busy) {
          busyMs += clock.now() - callStarted;
          busyError = err;
        }
        if (!(err instanceof Navigating || busy) || clock.now() > deadline) throw err;
        return { done: false, retryInMs: POLL_MS };
      }
      const net = deps.network(ctx.tabId);
      if (net.slowest && (!slowestSeen || net.slowest.ageMs > slowestSeen.ageMs)) slowestSeen = net.slowest;
      const mutations = (result as { mutations?: unknown }).mutations;
      if (typeof mutations === 'number' && mutations !== lastMutations) {
        if (lastMutations !== undefined) lastChangeAt = clock.now();
        lastMutations = mutations;
      }
      if (isWaitable(result) && shouldFailFast({
        result: result as EngineFailure,
        allowed: options.failFast === true && typeof mutations === 'number',
        elapsedMs,
        domQuietMs: clock.now() - lastChangeAt,
        network: net,
      })) {
        failedFast = true;
        return { done: true, value: result };
      }
      return { done: !isWaitable(result), value: result };
    },
  );
  const result = outcome.value;
  if (result === undefined) {
    if (busyError) {
      throw new ActionFailure('TIMEOUT', `The page did not respond for ${busyMs} ms of the ${waitMs} ms wait: it is busy or frozen.`, {
        evidence: { pageBusyMs: busyMs },
        nextAction: 'The page is overloaded. Wait and try again with a larger timeoutMs, or ask the user to check the tab.',
      });
    }
    throw new Navigating('the page kept navigating');
  }
  if ((!outcome.done || failedFast) && outcome.elapsedMs > 0) {
    const failure = result as EngineFailure;
    failure.message = failedFast
      ? `${failure.message} (waited ${outcome.elapsedMs} ms; the page stopped changing and near matches exist, so it was not waited for longer — pass timeoutMs to wait the full time)`
      : `${failure.message} (waited ${outcome.elapsedMs} ms)`;
  }
  return { result, waitedMs: checks > 1 ? outcome.elapsedMs : 0, busyMs, slowestSeen, failedFast: failedFast || undefined };
}

function isWaitable(result: { ok: boolean }): boolean {
  return !result.ok && WAITABLE_CODES.has((result as EngineFailure).code);
}
