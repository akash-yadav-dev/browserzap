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
import type { ActionContext } from './context';
import { networkState } from './network';
import { poll } from './polling';

const SETTLE_POLL_MS = 100;
const SETTLE_POLL_MAX_MS = 250;

/**
 * Wait until the page has had no tracked request in flight for
 * SETTLE_QUIET_MS. Returns how long that took (0 when it was already quiet, or
 * when the network is not visible because the debugger is not attached).
 */
export async function settleBeforeAction(ctx: ActionContext): Promise<number> {
  const net = networkState(ctx.tabId);
  if (!net.tracked) return 0;
  if (net.pending === 0 && net.quietMs >= LIMITS.SETTLE_QUIET_MS) return 0;

  const outcome = await poll<true>(
    { budgetMs: LIMITS.SETTLE_MAX_MS, intervalMs: SETTLE_POLL_MS, maxIntervalMs: SETTLE_POLL_MAX_MS, signal: ctx.signal },
    async () => {
      const now = networkState(ctx.tabId);
      return { done: now.pending === 0 && now.quietMs >= LIMITS.SETTLE_QUIET_MS };
    },
  );
  return outcome.done ? outcome.elapsedMs : LIMITS.SETTLE_MAX_MS;
}
