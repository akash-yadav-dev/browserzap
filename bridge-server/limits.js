/**
 * BrowserZap — time limits, in one place.
 *
 * The first four are shared with the extension (src/types/limits.ts, checked
 * by tests/contract.test.mjs). The rest are bridge-side deadlines: how long
 * the MCP server or the side-panel runner waits for the extension to answer.
 * See docs/ADR/ADR-007-waiting-and-timeouts.md.
 */

'use strict';

const LIMITS = Object.freeze({
  /** Longest wait any one call may ask for (timeoutMs). */
  MAX_WAIT_MS: 20000,
  /** click / fill / select: how long to wait for the target when no timeoutMs is given. */
  DEFAULT_TARGET_WAIT_MS: 5000,
  /** expect / wait_for_state when no timeoutMs is given. */
  DEFAULT_EXPECT_TIMEOUT_MS: 5000,
  /** browser_navigate when no timeoutMs is given. */
  NAVIGATION_TIMEOUT_MS: 15000,
});

/** Hard ceiling for one call to the extension; a lost reply can never hang the caller. */
const CALL_DEADLINE_MS = 45_000;
/** browser_status: the extension either answers at once or is not there. */
const STATUS_DEADLINE_MS = 4_000;
/** One workflow run. */
const RUN_DEADLINE_MS = 120_000;

module.exports = { LIMITS, CALL_DEADLINE_MS, STATUS_DEADLINE_MS, RUN_DEADLINE_MS };
