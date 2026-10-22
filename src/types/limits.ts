/**
 * Time limits shared by the extension and the bridge.
 *
 * Mirrored in bridge-server/limits.js; tests/contract.test.mjs fails if the
 * two disagree. Change both together (docs/ADR/ADR-007-waiting-and-timeouts.md).
 */

export const LIMITS = {
  /** Longest wait any one call may ask for (timeoutMs). */
  MAX_WAIT_MS: 20000,
  /** click / fill / select: how long to wait for the target when no timeoutMs is given. */
  DEFAULT_TARGET_WAIT_MS: 5000,
  /** expect / wait_for_state when no timeoutMs is given. */
  DEFAULT_EXPECT_TIMEOUT_MS: 5000,
  /** browser_navigate when no timeoutMs is given. */
  NAVIGATION_TIMEOUT_MS: 15000,
} as const;
