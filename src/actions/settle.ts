/**
 * Settle: give a single-page app the moment it needs between "the control is
 * there" and "the app can answer" (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md
 * §3b, D-34).
 *
 * The condition is the person's: nothing of the page's own is still coming
 * from the network, and it has been quiet for half a second. A page that is
 * ready costs one look at the in-memory request table, so a fast page pays
 * nothing; a page that is not costs at most SETTLE_MAX_MS. A bounded poll, like
 * every other wait (ADR-007) — never a fixed sleep.
 */

import { LIMITS } from '../types/limits';
import { type ActionContext, mark } from './context';
import { type NetworkState, networkState } from './network';
import { type Clock, poll, realClock } from './polling';

const SETTLE_POLL_MS = 100;
const SETTLE_POLL_MAX_MS = 250;

/** What the settle reads; injected so a fake clock and a fake request table can drive it in a unit test (A17). */
export interface SettleDeps {
  read: (tabId: number) => NetworkState;
  clock: Clock;
}

const realDeps: SettleDeps = { read: networkState, clock: realClock };

/**
 * Wait until the page has had no main-frame document, XHR or fetch in flight
 * for SETTLE_QUIET_MS (perf wave 1, A5: scripts and stylesheets no longer
 * count). Returns how long that took (0 when it was already quiet, or when the
 * network is not visible because the debugger is not attached).
 */
export async function settleBeforeAction(ctx: Pick<ActionContext, 'tabId' | 'signal' | 'timings'>, deps: SettleDeps = realDeps): Promise<number> {
  const waited = await settleWait(ctx, deps);
  mark(ctx, 'settle', waited);
  return waited;
}

async function settleWait(ctx: Pick<ActionContext, 'tabId' | 'signal'>, deps: SettleDeps): Promise<number> {
  const quiet = () => {
    const now = deps.read(ctx.tabId);
    return now.settle.pending === 0 && now.settle.quietMs >= LIMITS.SETTLE_QUIET_MS;
  };
  if (!deps.read(ctx.tabId).tracked) return 0;
  if (quiet()) return 0;

  const outcome = await poll<true>(
    { budgetMs: LIMITS.SETTLE_MAX_MS, intervalMs: SETTLE_POLL_MS, maxIntervalMs: SETTLE_POLL_MAX_MS, signal: ctx.signal, clock: deps.clock },
    async (elapsed) => {
      const { pending, quietMs } = deps.read(ctx.tabId).settle;
      if (pending) return { done: false };
      // Wake at the first eligible instant. Backoff can otherwise miss a
      // whole quiet window between two bursts of background activity.
      const remaining = LIMITS.SETTLE_QUIET_MS - quietMs;
      return remaining <= 0 ? { done: true, value: true } : { done: false, retryInMs: Math.max(1, Math.min(remaining, LIMITS.SETTLE_MAX_MS - elapsed)) };
    },
  );
  return outcome.done ? outcome.elapsedMs : LIMITS.SETTLE_MAX_MS;
}
