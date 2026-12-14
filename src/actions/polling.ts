/**
 * Waiting, in one place. Every wait in the action layer is a bounded poll
 * (ADR-007): it checks, and only if the answer is "not yet" waits a little and
 * checks again, until a time budget runs out. No fixed sleeps.
 */

import { ActionFailure } from './results';

/** Verification poll. Clicks and late fields are checked in the page, not screenshots. */
export const POLL_MS = 40;
/**
 * Long waits back off to this. A text check reads the whole page's text, so
 * polling at 40 ms for a minute would cost the waited-on page ~1,500 full
 * layouts; with backoff it is ~240 (audit AU-11).
 */
export const MAX_POLL_MS = 250;

/** A cancellable sleep; rejects with CANCELLED when the call is cancelled. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ActionFailure('CANCELLED', 'The request was cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ActionFailure('CANCELLED', 'The request was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function withTimeout<T>(promise: Promise<T>, ms: number, failure: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(failure()), ms); }),
  ]);
}

export interface PollStep<T> {
  done: boolean;
  value?: T;
  /** Check again after this long instead of the current interval, without backing off (e.g. something just changed). */
  retryInMs?: number;
}

/** Time as the waiting code sees it. Injected so a fake clock can drive every wait in a unit test (perf wave 1, A17). */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: Clock = { now: () => Date.now(), sleep };

export interface PollOptions {
  budgetMs: number;
  /** First interval between checks. */
  intervalMs: number;
  /** When set, the interval doubles after each "not yet", up to this. */
  maxIntervalMs?: number;
  signal?: AbortSignal;
  /** Wait before every check (watching the page after an action) instead of after it. */
  sleepFirst?: boolean;
  /** Defaults to the real clock. */
  clock?: Clock;
}

export interface PollOutcome<T> {
  done: boolean;
  /** The value of the last check, done or not. */
  value: T | undefined;
  elapsedMs: number;
}

/**
 * Run `check` until it reports done or the budget runs out. Never sleeps past
 * the budget: a check that would land after it is not started.
 */
export async function poll<T>(options: PollOptions, check: (elapsedMs: number) => Promise<PollStep<T>>): Promise<PollOutcome<T>> {
  const clock = options.clock ?? realClock;
  const start = clock.now();
  const deadline = start + options.budgetMs;
  let delay = options.intervalMs;
  let wait = delay;
  let value: T | undefined;
  let checks = 0;
  for (;;) {
    if (options.sleepFirst) {
      // Never sleep past the budget: the last sleep is cut to what is left, so the final check lands on the budget, not
      // up to one interval after it. A budget of 0 still gets its one check.
      const left = deadline - clock.now();
      if (left <= 0 && checks > 0) break;
      await clock.sleep(Math.max(0, Math.min(wait, left)), options.signal);
    }
    checks += 1;
    const step = await check(clock.now() - start);
    value = step.value;
    if (step.done) return { done: true, value, elapsedMs: clock.now() - start };
    if (step.retryInMs !== undefined) {
      wait = step.retryInMs;
    } else {
      wait = delay;
      if (options.maxIntervalMs) delay = Math.min(delay * 2, options.maxIntervalMs);
    }
    if (!options.sleepFirst) {
      if (clock.now() + wait > deadline) break;
      await clock.sleep(wait, options.signal);
    }
  }
  return { done: false, value, elapsedMs: clock.now() - start };
}
