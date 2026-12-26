# ADR-007 — Waiting for slow pages: bounded polling, not fixed sleeps

**Status:** Accepted — implemented in 0.3.0; revised by audit phase 2 (see *Revision: slow servers* below)
**Date:** 2026-10-22

---

## Context

Some sites are slow: a form is rendered after a network request, a button stays disabled until something loads, a
spinner covers the page, a list gets its options late, or a click's effect appears seconds later. Until 0.3.0,
BrowserZap waited properly for **navigation** (polled until loaded, up to 15 s) and for **explicit** `wait_for_state` /
`expect`. But click, fill and select resolved their target **once**: if the form was not there yet, they failed at
once with `TARGET_NOT_FOUND`, and the agent had to know to call `wait_for_state` first.

The question raised was whether to give such pages "2–3 seconds, but polled". The constraints are speed (a ready page
must not pay for a slow one), correctness (never act on a half-rendered page as if it were ready, never act twice),
and honesty (say how long was waited and why something failed).

## Decision

### 1. Every wait is a poll with a bound; nothing is a fixed sleep

| What | Default bound | Poll | Ends early when |
|---|---|---|---|
| **Target of click / fill / select** to exist and be usable (rendered, enabled, not covered, option present) | **5 s** (`timeoutMs`, ≤ 20 s) | 50 ms, backing off to 250 ms | The target is ready, or a failure that waiting cannot fix |
| **Effect of a click** with no `expect` | **1.5 s** (`timeoutMs` raises it) | 40 ms | The page changed and stayed quiet for 150 ms, or navigated and loaded |
| **Click `expect` / `wait_for_state`** | 5 s / as given (≤ 20 s) | 40 ms | The condition holds |
| **Navigation** | 15 s | 25 ms | The page stays `complete` for 60 ms |

A ready element therefore costs no wait at all. Only a target that never appears costs the full bound, and the agent
can set `timeoutMs: 500` when it only wants to check.

### 2. Only failures that can clear up are waited on

Polling continues only for `TARGET_NOT_FOUND` and `TARGET_NOT_INTERACTABLE` (not there yet, disabled, hidden, covered,
option missing). **Ambiguity, stale refs, sensitive fields, verification pages, policy and approval** are answered at
once. Waiting cannot fix them, and an ambiguity that "resolves itself" mid-render would be a guess. A failed resolve
changes nothing on the page, so retrying it is safe: there is no risk of a double click or a double fill.

### 3. Why 5 s for targets

Measured on `fixtures/site/slow.html`, a form that renders 1.4 s after load appeared after **1.44 s in one run and
2.23 s in the next**. BrowserZap acts in a background tab, and Chrome throttles a background page's timers, so a page's
own delays stretch. A 3 s bound sits too close to that. 5 s matches Playwright MCP's default action timeout, covers
throttled timers and typical slow API calls, and costs nothing when the page is ready.

Rejected: **giving up early once the page goes quiet.** A form waiting on a slow network request looks exactly like an
idle page (no DOM changes until the response arrives), which is precisely the slow-site case. **Waiting on network
idle** is not visible to the isolated-world engine, and on the trusted path it would need extra debugger traffic for
every call.

### 4. Workflows learn the site's speed

When a recorded step had to wait (≥ 1 s for its target, or for a click's effect), the saved step gets `timeoutMs` of
3× what it took (at least 5 s, at most 20 s). A replay on the same slow site does not stop early, and a fast replay
still returns at once.

### 5. Evidence

Results report `waitedForTargetMs` when a target was waited for. A failure after waiting says so (`… (waited 5004 ms)`).
A click whose effect did not appear within its window says `noObservableChange` (it never claims success), and the
agent can repeat the observation with a longer `timeoutMs` or use `wait_for_state`.

## Consequences

- Slow sites work without extra `wait_for_state` calls; agents spend fewer calls and tokens.
- A mistyped target now costs up to 5 s before `TARGET_NOT_FOUND` (it was instant). The near-miss candidates in the
  error still point at the typo.
- **Chrome's intensive throttling** of pages hidden for more than five minutes can delay a page's own timers by up to
  a minute; no bound in BrowserZap can make that page faster. Network-driven rendering is not throttled. For such sites,
  bring the tab to the front (TROUBLESHOOTING.md §17).

## Revision: slow servers (audit phase 2, 2026-10-22)

The first version was tested only against pages that delay themselves with timers on a fast local server. The audit
(docs/AUDIT.md) traced what a slow *server* does and found that a page taking a minute could not work at all. Changes:

| Finding | Before | Now |
|---|---|---|
| AU-01 | Every `timeoutMs` capped at 20 s | Capped at **120 s**. Defaults are unchanged, so a fast page is just as fast |
| AU-03 | Every call cut off after 45 s, however long it was allowed to wait; a slow click could be reported as `TIMEOUT` after it happened | Each call's deadline is the sum of its own waits + 15 s (`callDeadlineMs`) |
| AU-02 | Navigation waited for the full `load` event; one hanging image or tracker failed it after 15 s. And the navigation request itself was unbounded: a server that never answered held the call until the 45 s cut-off, ignoring `timeoutMs` | The request is bounded by `timeoutMs` (`TIMEOUT`, `waitingFor: "server response"`). The page counts as loaded at DOMContentLoaded + 1.5 s (`loaded: "dom"`) when `load` never comes |
| AU-07 | A 4xx/5xx error page was a successful navigation | `NAVIGATION_FAILED` with `httpStatus` and `retryable` |
| AU-06 | A page whose main thread was blocked >10 s failed with `TIMEOUT` at once | Retried within the target wait; `pageBusyMs` reports how long it did not respond |
| AU-05 | A workflow run's 120 s limit counted time spent waiting for a person's approval | 10 minutes of **active** time |

### Phase 3: diagnostics (audit, 2026-10-22)

| Finding | Now |
|---|---|
| AU-12 | Every slow or failed wait says `likelyCause` (server_slow, server_error, still_rendering, downloading, page_busy, not_on_page, unknown) with its evidence; the page's own requests are watched through the debugger's Network domain (origin + path only) |
| AU-04 | MCP `notifications/progress` every 5 s during a call and per workflow step, when the client sends a `progressToken` |
| AU-08 | Workflow steps that are safe to repeat are retried twice (2 s, 5 s) on `TIMEOUT` or a retryable HTTP status; clicks and keys never |
| AU-09 | Recorded navigations and waits learn their timeout too; run history (durations only) gives each step 3× its p95 and flags slowdowns |
| AU-10 | Nodes that keep changing on their own, or were already changing before the action, do not count as the page reacting |
| AU-11 | Polls back off from 40 to 250 ms, and return to 40 ms after a change |
| AU-32 | A click's `timeoutMs` is its whole budget (target, then effect) |

**Rejected: stopping a long wait early when the page looks idle.** It was built and taken out. A page that shows
content after its own timer (no request, no spinner, no DOM change) is indistinguishable from an idle page, so an
early stop would fail a step the caller explicitly gave a long bound. The diagnosis says `not_on_page` instead, and
the agent decides.

## Revision: settling, and pacing set by the person (0.4.0, D-34)

The first real-site bulk run showed a gap this ADR could not cover: the app's API was ready 1–2 s *after* its
dashboard was drawn, and replay acted as soon as the control existed. Part of the answer stays a condition:

- **Settle (automatic, condition-based).** Before a click, fill, select, key press or scroll acts, the page must
  have had no tracked request in flight for **500 ms**, for at most **5 s** (`SETTLE_QUIET_MS`, `SETTLE_MAX_MS`).
  It is a bounded poll over the request table the debugger already gives us, so a quiet page — the usual case —
  pays a single in-memory check and no wait at all; only a busy page pays, and at most 5 s. Long-polls and
  streams are ignored exactly as in diagnosis (§Revision: slow servers).

The other part cannot be a condition: a site whose readiness depends on something BrowserZap cannot see (a
server-side warm-up, a cache fill) looks idle. So this ADR now has **one deliberate exception**:

- **A pace the person set on a saved workflow step is allowed.** `waitBeforeMs` (0–30 000) on a saved step, or
  `pace.waitBeforeMs` as the workflow default, is a fixed pause before that step runs. It is a user setting for a
  site they know is slow, not a hidden sleep in BrowserZap: it is never added automatically, never recorded, never
  accepted by a live tool call, bounded to 30 s, counted toward the run's active-time limit, and it is not behind
  Pro. The same exception covers the backoff between step-group recovery attempts (2 s then 5 s by default), which
  is a configured pause between two deliberate retries, not a wait for luck.

Rejected: **a hidden automatic pause.** A "wait 2 s after navigation" in the engine would slow every site for one
slow site, hide a number the person cannot see or tune, and turn a diagnosis ("the app was not ready") into luck.
The settled request table is honest for the network; an explicit `waitBeforeMs` is honest for everything else.

The rest of the ADR is unchanged: every wait is still a bounded poll, and a failing call is never re-run blindly.

**0.9.3 (D-0.10-6):** waiting for a person is a wait too. A call that needs an approval or a hand-off holds until they answer, at
most 58 s from its start, by repeating itself through the same path. It is repeated only while nothing has been done.

## Revision: evidence-based wait kinds (0.6.0, D-37)

The resolver engine needs to wait for *what a step is blocked on*, not just for a target. `wait_for_state` gains four
kinds, all bounded polls over state the extension already holds:

- `actionable` — the target is visible, enabled, uncovered **and stable**: the same click point on two consecutive
  checks. Stability is two samples from the service worker, not a new page-engine operation, so a click still costs
  one resolve plus one 40 ms re-check.
- `indicatorGone` — no visible spinner, progress bar or "Loading…" (`busyState`, already used by diagnosis).
- `networkQuiet` — no tracked request in flight and 500 ms quiet (`SETTLE_QUIET_MS`), from the same request table the
  settle uses. Two additions keep that honest: analytics/telemetry hosts and CDP beacons are never "the page waiting
  on its server", and a request the page repeats at a regular interval (≥ 3 starts, near-regular gaps) is learned as
  **polling** per tab and stops counting toward busy. A dashboard that refreshes every 300 ms is not a busy page.
- `requestDone { method?, pathContains }` — a matching request answered. Path only: query strings, headers and bodies
  are never matched. A 4xx/5xx or a failed request ends the wait at once with `POSTCONDITION_NOT_MET` and
  `evidence.requestStatus`: waiting for the same answer cannot change it.

**Early stop, scoped.** The earlier revision rejected "stop when the page looks idle" because a page that reveals
content on its own timer looks idle. That stands for `urlContains` / `text` / `target` / `targetGone`, which keep
their full budget. The new kinds are different: they can report progress, so when the condition has not moved at all
for `STALL_MS` (3 s) the wait ends early with `TIMEOUT`, `stalled: true` and `notReady` (what it was waiting on).
"The page looks idle" is not evidence; "the condition I am waiting on has not moved" is. Evidence that the page is
still working — a tracked request in flight, a visible spinner, or a target that is present but not usable yet — is
never a stall: those waits run to `timeoutMs`, which is why `api_pending`'s 15 s budget is reachable at all.

The page engine changed once in 0.6.0 for the recorder, not for the waits: `observe` can report the open modal
(`ENGINE_VERSION` 15), so a step's recorded expectation can name a dialog. The wait kinds themselves are service-worker
side. The only new shared limit is `STALL_MS`, mirrored in `bridge-server/limits.js` and checked by the contract test.

## Revision: an early stop for a missing named target (perf wave 1, 2026-12-09, owner-confirmed)

§3 above rejected giving up early once the page goes quiet, because a form waiting on a slow request looks idle. Perf
wave 1 adds one narrow early stop that does not have that hole, and the owner kept it (REVIEW-1 N-4): a target named
by `name` / `label` / `text` (no `ref`), with **no `timeoutMs` given**, that is still `TARGET_NOT_FOUND` **with near
misses listed** fails after about **1 s** (`FAIL_FAST_MS`) instead of 5 s, but only when the page's DOM has not changed
for that long **and** none of its own requests is in flight (the request table is watched). A page waiting on its server
therefore still gets the full bound, and so does any call that names `timeoutMs` or a `ref`. What it does not cover:
a control a page draws after its own timer with no request in flight (an animation, a countdown); the agent passes
`timeoutMs` for those, and the failure's near misses usually point at a typo, which is the common case this serves.

## Tests

`tests/e2e/slow-server.e2e.mjs` (3 s first byte, a server slower than `timeoutMs`, a request that never finishes,
HTTP 503 and 404, data from a 50 s API, a main thread blocked for 12 s), `tests/e2e/slow.e2e.mjs` (late form, disabled button, overlay, late options, slow effect, a target that never comes,
ambiguity not waited on), `tests/workflows.test.mjs` (recorded timeouts), `tests/e2e/reliability.e2e.mjs` (a page
that is not ready, `SITE_ERROR`, the settle, pacing and step-group recovery), `tests/e2e/wait-kinds.e2e.mjs` (the four
resolver kinds: `networkQuiet` on a page that polls forever and on one slow request that must not be abandoned,
`indicatorGone`, `actionable` for a disabled and for a covered target, `requestDone` 2xx and a 500 that stops the wait
at once).
