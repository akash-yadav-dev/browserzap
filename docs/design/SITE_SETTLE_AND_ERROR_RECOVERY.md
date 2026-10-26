# Site not ready yet: settling and recovering from a site's own error page (D-34)

**Status:** open, design only (2026-10-26). **Found by:** the first real-site bulk run (an account switcher on a
React admin app, 5 accounts, `workflow_run` with `paramSets`). **Scope:** [NEXT_RELEASE_SCOPE.md](../NEXT_RELEASE_SCOPE.md) P0-1…P0-3 (owner asked for per-step `waitBefore` and step-group retry on top of this plan). **Related:** ADR-007 (no fixed sleeps),
[WORKFLOWS.md](../WORKFLOWS.md) §4, TOOL_CONTRACT §4a (`likelyCause`).

## 1. What happened

The workflow, saved as `gonimo-switch-account` v2 with one parameter `{{account}}`:

| # | Step |
|---|---|
| 0 | `browser_navigate` to the app root |
| 1 | `wait_for_state` text "Welcome Back" (the dashboard is drawn) |
| 2 | `element_click` "Select an Account" |
| 3 | `wait_for_state` text "Records per page" (the selector is open) |
| 4 | `field_fill` "Search..." = `{{account}}` |
| 5 | `wait_for_state` text `{{account}}` |
| 6 | `element_click` text `{{account}}` (the result row, D-33) |
| 7 | `element_click` "Change Account" |
| 8 | `wait_for_state` URL contains `/{{account}}` |

Run for 5 accounts (AA-10003, AA-10050, AA-10053, AK-10060, AP-10172): **0 of 5 completed**. Each run stopped at
step 3 after about 39 s (the wait, then its two retries).

The same steps done by hand, or by an agent at its own pace, work. With a 3 s pause after step 1 the selector opened
in 9 ms. The cause, confirmed by the site owner, is that the app's API is not ready for about 1–2 s after the
dashboard appears. Clicking "Select an Account" in that window makes the app render its own **500 error page**
("Error — Looks like we have encountered an error", a "Go Home" button). The page never recovers by itself.

## 2. Why BrowserZap did not cope

1. **The click reported success.** Step 2's postcondition is "the page changed", and an error page is a change.
   Nothing recognises the site's own error page, so the result was `ok: true` and the run carried on.
2. **The retry retried the wrong thing.** `wait_for_state` is retried after 2 s and 5 s (WORKFLOWS.md §4.7), but the
   error page is terminal. Only going back and repeating the click (or the navigation) would help, and clicks are
   never retried, by design: they may have submitted something.
3. **Replay is faster than people.** Steps run back to back. The recording does not keep the time a person or agent
   naturally took between steps, so a site that needs a moment after it looks ready fails only on replay.
4. **The diagnosis was vague.** `likelyCause` said "nothing is loading and the page is idle, so the element is not
   on this page", which is true but does not say "the site is showing an error".

## 3. Fix plan (no fixed sleeps — every wait is a bounded poll on a condition, ADR-007)

### 3a. Recognise a site error page — `likelyCause: "site_error"`

The page engine flags a document as a site error when, in the visible main content, a heading or prominent text is
an HTTP error status (`500`, `502`, `503`, `504`, `404`) or a known phrase ("something went wrong", "encountered an
error", "internal server error", "service unavailable"), **or** the last XHR/fetch the page made returned 5xx.
Conservative: one signal alone (e.g. the number 500 in a table) is not enough; a heading-level status or phrase plus
the absence of the expected content is.

- `page_inspect` reports `snapshot.siteError: { status, text }`.
- A click or navigation whose result is a site error page returns `ok: false`, code **`SITE_ERROR`** (new, waitable),
  with `likelyCause: "site_error"` and a `nextAction` ("the site showed its own error page; go back and try again in a
  moment"). It is never reported as "the page changed".

### 3b. Settle before acting on a single-page app

After a navigation, and after a click that changed the page, wait until the page is **settled** before the next step
acts: no XHR/fetch in flight (ignoring long-polls, D-32) for 500 ms, bounded by 5 s. This is the condition a person
satisfies by looking, and it costs nothing on a fast page. Applies to live calls and to workflow steps.

### 3c. Workflow recovery from a site error

When a workflow step meets `SITE_ERROR`, the runner does not stop. It goes back to the **last navigation step**,
replays from there after a backoff (2 s, then 5 s), at most twice per run, and only when every step it would repeat
is safe to repeat: navigations, waits, fills, selects, and clicks whose risk is `reversible` (never one that needed
approval). The step record carries `recoveredFrom: "site_error"` and the retry count; a run that still fails stops
with `SITE_ERROR` and says so.

### 3d. Learn the pace from the recording

The recorder keeps how long the page took to settle after each step (numbers only). On replay a step waits at most
that long for the page to settle (3b), never a fixed delay. The run history (WORKFLOWS.md §4.8) already keeps step
durations; the settle time joins them.

## 4. Tests to add

- Fixture `slow-api.html`: a dashboard whose "Select an account" button renders a 500 page when clicked within
  1.5 s of load (the API is "not ready"), and the selector after that.
- E2E: a live click in the not-ready window returns `SITE_ERROR` (not `ok`); `page_inspect` reports `siteError`.
- E2E: the same workflow run for 5 parameter sets completes 5/5, with `recoveredFrom: "site_error"` on the runs that
  hit the window; a click that needed approval is never repeated.
- Unit: the site-error rules (heading status, phrase, 5xx XHR, no false positive for a "500" in a price or a table).

## 5. Until then

- An agent driving the site live is usually fine: it reads the page between steps.
- A saved workflow can wait for content that only appears once the API has answered, rather than for the dashboard
  title. If nothing like that exists, run single accounts and expect to retry.
