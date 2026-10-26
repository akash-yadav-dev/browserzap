/**
 * Time limits shared by the extension and the bridge.
 *
 * Mirrored in bridge-server/limits.js; tests/contract.test.mjs fails if the
 * two disagree. Change both together (docs/ADR/ADR-007-waiting-and-timeouts.md).
 */

export const LIMITS = {
  /** Longest wait any one call may ask for (timeoutMs). */
  MAX_WAIT_MS: 120000,
  /** click / fill / select: how long to wait for the target when no timeoutMs is given. */
  DEFAULT_TARGET_WAIT_MS: 5000,
  /** expect / wait_for_state when no timeoutMs is given. */
  DEFAULT_EXPECT_TIMEOUT_MS: 5000,
  /** browser_navigate when no timeoutMs is given. */
  NAVIGATION_TIMEOUT_MS: 15000,
  /** How long the extension holds a call while its approval is pending; the agent then repeats it. */
  APPROVAL_HOLD_MS: 20000,
  /** A click or key press without `expect` watches this long for the page to react. */
  DEFAULT_SETTLE_MS: 1500,
  /**
   * How long the MCP server waits for the extension after opening Chrome itself
   * (docs/AUTO_LAUNCH.md). Polled, never a fixed sleep.
   */
  CHROME_LAUNCH_WAIT_MS: 20000,
} as const;
