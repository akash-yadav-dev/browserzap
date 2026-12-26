/**
 * BrowserZap — time limits, in one place.
 *
 * `LIMITS` is shared with the extension (src/types/limits.ts, checked by
 * tests/contract.test.mjs). The rest are bridge-side deadlines: how long the
 * MCP server or the side-panel runner waits for the extension to answer.
 * See docs/ADR/ADR-007-waiting-and-timeouts.md.
 */

'use strict';

const LIMITS = Object.freeze({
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
});

/**
 * Per-profile requests (0.9.1, B4/B6): the bridge asks one extension at a time
 * and bounds every wait, so an extension older than 0.9.1 answers
 * "update BrowserZap" instead of leaving the caller to hang
 * (docs/MULTI_PROFILE.md).
 *
 * `browser_profile_probe` opens one background tab per profile, so one call
 * reads at most MAX_PROBE_PROFILES of them, all at once (each profile is its own
 * Chrome process), each within PROFILE_PROBE_TIMEOUT_MS: about 10 s at worst.
 *
 * PROFILE_PROBE_TIMEOUT_MS is the extension's own bound (PROBE_READY_MS in
 * src/background/profile-probe.ts: 10 s to open the tab, load it and read it).
 * The bridge waits that plus PROFILE_REPLY_MARGIN_MS, so the extension's own
 * answer — "TIMEOUT, the page did not finish loading" with its reason — arrives
 * before the bridge gives up. Waiting exactly as long as the extension does
 * made the bridge's generic timeout win every time.
 */
const MAX_PROBE_PROFILES = 6;
const PROFILE_PROBE_TIMEOUT_MS = 10_000;
/** Slack on top of one profile_action before the bridge stops waiting for it. */
const PROFILE_REPLY_MARGIN_MS = 2_000;
/** How long the bridge waits for one `profile_action` answer. */
const PROFILE_ACTION_TIMEOUT_MS = PROFILE_PROBE_TIMEOUT_MS + PROFILE_REPLY_MARGIN_MS;

/**
 * The least time any call to the extension gets before the caller gives up.
 * Calls that ask for long waits get more: see callDeadlineMs.
 */
const CALL_DEADLINE_MS = 45_000;
/** Room for engine calls, input and messaging on top of a call's own waits. */
const DEADLINE_MARGIN_MS = 15_000;
/** browser_status: the extension either answers at once or is not there. */
const STATUS_DEADLINE_MS = 4_000;
/**
 * One workflow run, counting active time only: time spent waiting for a
 * person (an approval in the side panel) does not count (audit AU-05).
 */
const RUN_DEADLINE_MS = 600_000;

/**
 * The debugging surface of 0.9.1 (`page_request`, `page_stream`, `page_har`,
 * `page_styles`, `page_storage`). Bridge-side bounds only: what one call may
 * carry back, so a HAR or a socket log can never arrive unbounded. Not part of
 * LIMITS, which is mirrored in src/types/limits.ts and contract-tested.
 *
 * Each number is the same number the extension enforces, and is used by the
 * tool schema (tools.js) and by the handlers (mcp-server.js clampPageArguments, mcp-file-tools.js saveHarFile) from here:
 *
 *   PAGE_REQUEST_LIST_LIMIT  requests `page_request` can address, newest last
 *                            (the extension lists the newest 50: PAGE_LIST_LIMIT
 *                            in src/actions/network-detail.ts)
 *   DEFAULT_STREAM_MESSAGES  frames/messages one `page_stream` call returns when
 *                            `limit` is not given (STREAM_LIMIT_DEFAULT)
 *   MAX_STREAM_MESSAGES      frames/messages one call returns at most
 *                            (STREAM_LIMIT_MAX)
 *   DEFAULT_STORAGE_ITEMS    cookie or storage-key rows one `page_storage` call
 *                            returns when `limit` is not given (DEFAULT_LIMIT in
 *                            src/actions/storage-view.ts)
 *   MAX_STORAGE_ITEMS        rows one call returns at most (MAX_LIMIT there)
 *   MAX_HAR_BYTES            the largest HAR 1.2 JSON `page_har` produces, and
 *                            the cap `save: true` enforces before writing
 *                            (HAR_MAX_BYTES in src/actions/network-detail.ts)
 */
const PAGE_REQUEST_LIST_LIMIT = 50;
const DEFAULT_STREAM_MESSAGES = 50;
const MAX_STREAM_MESSAGES = 200;
const DEFAULT_STORAGE_ITEMS = 50;
const MAX_STORAGE_ITEMS = 100;
const MAX_HAR_BYTES = 4 * 1024 * 1024;

/**
 * Device and network emulation (`page_emulate`): applying throttling, offline,
 * a CPU slowdown, media, geolocation, timezone or locale is a DevTools round
 * trip on a page that may now be slow on purpose, so it gets its own bound.
 * Clearing them (`reset: true`) never waits on the page.
 */
const EMULATION_TIMEOUT_MS = 10_000;
const EMULATION_RESET_TIMEOUT_MS = 5_000;

/**
 * Resolver engine bounds (`bridge-server/resolvers.js`, 0.6.0, D-37).
 * A step may spend at most MAX_STEP_RESOLVE_MS resolving blockers in place,
 * across at most MAX_RESOLVER_ATTEMPTS attempts, and a reversible click with
 * no effect at all is repeated at most MAX_INPLACE_CLICK_RETRIES times (AU-08).
 */
const MAX_STEP_RESOLVE_MS = 45_000;
const MAX_RESOLVER_ATTEMPTS = 2;
const MAX_INPLACE_CLICK_RETRIES = 2;

/**
 * How long the caller waits for the extension to answer one call: the sum of
 * every wait the call can do, plus a margin, and never less than
 * CALL_DEADLINE_MS. The extension bounds each wait itself, so it answers
 * before this; the deadline only catches a reply that was lost (audit AU-03).
 */
function callDeadlineMs(tool, args = {}) {
  const asked = Number.isFinite(args?.timeoutMs) && args.timeoutMs > 0 ? Math.min(args.timeoutMs, LIMITS.MAX_WAIT_MS) : null;
  let waits;
  switch (tool) {
    case 'browser_navigate':
      waits = asked ?? LIMITS.NAVIGATION_TIMEOUT_MS;
      break;
    case 'element_click':
      // find the target, maybe hold for an approval, then watch the result
      waits = (asked ?? LIMITS.DEFAULT_TARGET_WAIT_MS) + LIMITS.APPROVAL_HOLD_MS
        + (asked ?? (args?.expect ? LIMITS.DEFAULT_EXPECT_TIMEOUT_MS : LIMITS.DEFAULT_SETTLE_MS))
        + LIMITS.NAVIGATION_FOLLOW_MS;
      break;
    case 'element_drag':
      // find both ends, maybe hold for an approval (a drop on "Trash"), then watch the result
      waits = 2 * (asked ?? LIMITS.DEFAULT_TARGET_WAIT_MS) + LIMITS.APPROVAL_HOLD_MS + LIMITS.DEFAULT_SETTLE_MS;
      break;
    case 'browser_press_key':
      waits = LIMITS.APPROVAL_HOLD_MS + LIMITS.DEFAULT_SETTLE_MS;
      break;
    case 'field_fill':
    case 'select_option':
      waits = asked ?? LIMITS.DEFAULT_TARGET_WAIT_MS;
      break;
    case 'wait_for_state':
      waits = asked ?? LIMITS.DEFAULT_EXPECT_TIMEOUT_MS;
      break;
    case 'browser_set_mode':
      // Bypass mode waits for the person's yes, as long as an approval does.
      waits = LIMITS.APPROVAL_HOLD_MS;
      break;
    case 'task_resume':
      waits = Number.isFinite(args?.waitMs) ? args.waitMs : 20_000;
      break;
    case 'page_viewport':
      // A sweep applies each device, waits (bounded) for the page to report that
      // size and screenshots it. One device costs at most a few seconds.
      waits = Array.isArray(args?.sweep) ? args.sweep.length * 8000 : 0;
      break;
    case 'page_emulate':
      // Network throttling and offline make the page slow on purpose: the wait
      // is the emulation's own bound, not the page's.
      waits = args?.reset === true ? EMULATION_RESET_TIMEOUT_MS : EMULATION_TIMEOUT_MS;
      break;
    default:
      waits = 0;
  }
  return Math.max(CALL_DEADLINE_MS, waits + DEADLINE_MARGIN_MS);
}

/**
 * feedback_wait (the chat listener): how long one call waits for the person by default and at most, and how often
 * it looks. A bounded poll of the local feedback folder (ADR-007); progress keeps the client from timing out.
 */
const FEEDBACK_WAIT_DEFAULT_MS = 60_000;
const FEEDBACK_WAIT_MAX_MS = 300_000;
// 500 ms in use. A test may stretch it (tests/chat-listener.test.mjs) so the nudge, a local socket hop, can be told
// apart from the poll while the whole unit suite runs in parallel on a busy machine.
const FEEDBACK_POLL_MS = Number(process.env.BROWSERZAP_FEEDBACK_POLL_MS) > 0
  ? Number(process.env.BROWSERZAP_FEEDBACK_POLL_MS)
  : 500;

module.exports = {
  LIMITS,
  MAX_PROBE_PROFILES,
  PROFILE_PROBE_TIMEOUT_MS,
  PROFILE_REPLY_MARGIN_MS,
  PROFILE_ACTION_TIMEOUT_MS,
  PAGE_REQUEST_LIST_LIMIT,
  DEFAULT_STREAM_MESSAGES,
  MAX_STREAM_MESSAGES,
  DEFAULT_STORAGE_ITEMS,
  MAX_STORAGE_ITEMS,
  MAX_HAR_BYTES,
  EMULATION_TIMEOUT_MS,
  EMULATION_RESET_TIMEOUT_MS,
  CALL_DEADLINE_MS,
  FEEDBACK_WAIT_DEFAULT_MS,
  FEEDBACK_WAIT_MAX_MS,
  FEEDBACK_POLL_MS,
  STATUS_DEADLINE_MS,
  RUN_DEADLINE_MS,
  MAX_STEP_RESOLVE_MS,
  MAX_RESOLVER_ATTEMPTS,
  MAX_INPLACE_CLICK_RETRIES,
  callDeadlineMs,
};
