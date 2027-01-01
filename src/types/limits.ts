/**
 * Time limits shared by the extension and the bridge.
 *
 * Mirrored in bridge-server/limits.js; tests/contract.test.mjs fails if the
 * two disagree. Change both together (docs/ADR/ADR-007-waiting-and-timeouts.md).
 *
 * `__BROWSERZAP_E2E__` is substituted at compile time by webpack
 * (webpack.config.js): `npm run build:e2e` compiles `extension-e2e/` with the
 * four long timers at 2.5–8 s so the E2E lane can prove the same state
 * transitions without waiting out production values. A normal build gets
 * `false`, so there is no runtime switch in a shipped extension.
 */

declare const __BROWSERZAP_E2E__: boolean;

export const PRODUCTION_LIMITS = {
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
   * The same watch in a canvas editor (Google Docs, Excalidraw): what it draws never shows in the DOM, so the full
   * watch always ran out and every key, click and drag paid 1.5 s for nothing. Long enough to see a navigation.
   */
  CANVAS_WATCH_MS: 300,
  /**
   * After a click started a request, how long to keep watching for a navigation
   * once the page has settled. A form POST in a background tab can navigate a
   * moment after the visible change, and the evidence must not say `navigated:
   * false` (B-02). A bounded poll, never a fixed sleep.
   */
  NAVIGATION_FOLLOW_MS: 1200,
  /** Before acting, the page must have had no tracked request in flight for this long. */
  SETTLE_QUIET_MS: 500,
  /** How long that settle waits for a busy page (it costs nothing on a quiet one). */
  SETTLE_MAX_MS: 5000,
  /** A wait whose condition makes no progress for this long ends early: a page that is stuck does not get better. */
  STALL_MS: 3000,
  /**
   * Before "Re-run failed" resumes at the step that failed, that step's target
   * must be actionable within this. A bounded probe, not a pause (A6-09).
   */
  RESUME_PROBE_MS: 3000,
  /** Longest per-step pacing a person may set on a saved workflow step. */
  MAX_STEP_PACING_MS: 30000,
  /** A tab with no agent action for this long is detached, so Chrome's "debugging" bar goes away (D-35). */
  DEBUGGER_IDLE_MS: 300000,
  /** Tabs a session may have while it works (main + helpers); one more closes the least recently used helper (D-38). */
  MAX_SESSION_TABS: 5,
  /** Tabs a session keeps once it has been idle for TAB_TRIM_IDLE_MS. */
  MAX_IDLE_TABS: 3,
  /** No agent action for this long counts as "the task is done": helpers are trimmed to MAX_IDLE_TABS. */
  TAB_TRIM_IDLE_MS: 120000,
  /** A session whose connection dropped keeps its tabs this long, in case the same session reconnects. */
  SESSION_GRACE_MS: 30000,
  /**
   * How long the MCP server waits for the extension after opening Chrome itself
   * (docs/AUTO_LAUNCH.md). Polled, never a fixed sleep.
   */
  CHROME_LAUNCH_WAIT_MS: 20000,
} as const;

/** The E2E build's timers: short enough to run per commit, same transitions. */
export const E2E_LIMITS = {
  ...PRODUCTION_LIMITS,
  DEBUGGER_IDLE_MS: 2_500,
  TAB_TRIM_IDLE_MS: 3_000,
  // Allow the 2 s bridge poll and session handshake to complete before orphan cleanup.
  SESSION_GRACE_MS: 8_000,
  // The bridge keeps allowing the production 20 s for it: its deadline is an upper bound, so a shorter hold always fits.
  APPROVAL_HOLD_MS: 5_000,
} as const;

export const LIMITS = __BROWSERZAP_E2E__ ? E2E_LIMITS : PRODUCTION_LIMITS;
