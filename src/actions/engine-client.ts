/**
 * The service worker's line to the page engine (src/engine/page-engine.ts),
 * which runs in the page's isolated world via chrome.scripting.
 */

import type { EngineFailure } from '../types/engine';
import type { ActionContext } from './context';
import { ActionFailure } from './results';
import { POLL_MS, poll, withTimeout } from './polling';

/** No single page-engine call may take longer; a stuck page fails clearly. */
const ENGINE_CALL_TIMEOUT_MS = 10_000;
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

export function engine<T>(tabId: number, op: string, args: Record<string, unknown> = {}): Promise<T> {
  return withTimeout(engineCall<T>(tabId, op, args), ENGINE_CALL_TIMEOUT_MS, () => new ActionFailure(
    'TIMEOUT',
    'The page did not respond in time. It may be busy, frozen, or still loading.',
    { nextAction: 'Try page_inspect again; if it keeps failing, ask the user to check the tab.' },
  ));
}

/** Run one page-engine operation (injecting the engine if needed). Used by teach-by-demonstration. */
export function runEngine<T>(tabId: number, op: string, args: Record<string, unknown> = {}): Promise<T> {
  return engine<T>(tabId, op, args);
}

async function engineCall<T>(tabId: number, op: string, args: Record<string, unknown>): Promise<T> {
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

/**
 * Run a target-resolving engine operation, polling while the target is not
 * there yet or not yet usable: a form still loading, a button still disabled,
 * a spinner still covering it. Polls at 50 ms, backing off to 250 ms, and
 * returns the moment the target is ready, or the last failure when `waitMs`
 * runs out. A failing call changes nothing on the page, so retrying it is safe.
 */
export async function untilTargetReady<T extends { ok: boolean }>(
  ctx: ActionContext,
  op: string,
  args: Record<string, unknown>,
  waitMs: number,
): Promise<{ result: T | EngineFailure; waitedMs: number }> {
  const deadline = Date.now() + waitMs;
  const outcome = await poll<T | EngineFailure>(
    { budgetMs: waitMs, intervalMs: TARGET_POLL_START_MS, maxIntervalMs: TARGET_POLL_MAX_MS, signal: ctx.signal },
    async () => {
      let result: T | EngineFailure;
      try {
        result = await engine<T | EngineFailure>(ctx.tabId, op, args);
      } catch (err) {
        if (!(err instanceof Navigating) || Date.now() > deadline) throw err;
        return { done: false, retryInMs: POLL_MS };
      }
      return { done: !isWaitable(result), value: result };
    },
  );
  const result = outcome.value;
  if (result === undefined) throw new Navigating('the page kept navigating');
  if (!outcome.done && outcome.elapsedMs > 0) {
    const failure = result as EngineFailure;
    failure.message = `${failure.message} (waited ${outcome.elapsedMs} ms)`;
  }
  return { result, waitedMs: outcome.elapsedMs };
}

function isWaitable(result: { ok: boolean }): boolean {
  return !result.ok && WAITABLE_CODES.has((result as EngineFailure).code);
}
