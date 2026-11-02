# Next release (0.4.0) — scope

**Written:** 2026-10-26, after the first real-site test (an account switcher on a React admin app, in the owner's
own Chrome) and the first real bulk run. **Goal:** recorded workflows run unattended on real, slow sites, for many
inputs, with almost no agent involvement, and the person can see afterwards exactly what failed. The free core and
its safety rules stay as they are.

Everything below is a bug or gap we actually hit, with the evidence. Priority: **P0** must ship, **P1** should ship,
**P2** if time allows.

**Progress (2026-10-27):** P0-1, P0-2, P0-3 and P1-3 done (PR #28); P0-4 and P0-5 done (unattended runs, see
STATUS.md). Still open: P0-6 cursor UI (needs the owner's list), P1-1, P1-2, P2, and the live gonimo re-run. Deferred
from P0-1: the learned per-step settle; from P0-4: resuming a re-run at the failed step (re-run failed starts each set
from step 1).

---

## 1. What the real-site test showed

| Worked | Did not |
|---|---|
| One-call connect, password hand-off ("Your turn" → Done), cursor that stays, exact targeting, modal scoping, ambiguous waits answered at once, long-poll not blamed (D-29…D-33, PRs #19–#26) | Bulk run of 5 accounts: **0/5** — each stopped at the same step after ~39 s (D-34) |
| Live agent flow: sign-in → search 10172 → click row (231 ms) → Change Account → verified | The app showed its own 500 page and BrowserZap called it "the page changed" |
| Bulk runner: ran all 5 sets, kept going after failures, compact result (~1,050 tokens) | One `workflow_run` call held the agent for 201 s |
| | Recording: failed steps silently left out; a click on a typed value not turned into a parameter |
| | Cursor UI needs work (owner: "the major issue") |

---

## 2. Scope

### P0-1 · Per-step pacing: `waitBefore` and settle (D-34)

Sites draw fast and load their data slowly. A replay that acts as soon as a control exists can be faster than the
site's API (gonimo: ~1–2 s after the dashboard appears).

- **Settle (automatic, every step):** before a step acts, wait until the page is quiet — no XHR/fetch in flight for
  500 ms (long-polls ignored, D-32), at most 5 s. Costs nothing on a fast page. Condition-based (ADR-007).
- **`waitBefore` (per step, configured by the person):** `{ "waitBeforeMs": 3000 }` on a step means "give the site this
  long before this step". A fixed pause, bounded to 30 s, **only** when the person or agent sets it on a saved step.
  This is a deliberate, documented exception to ADR-007 (amend the ADR): pacing a site you know is slow is a user
  setting, not a hidden sleep in our code. Never used by live tool calls or added automatically.
- **Workflow default:** `pace: { waitBeforeMs, settleMs }` at the workflow level, overridable per step.
- **Learned pace:** the recorder keeps how long the page took to settle after each step; replay waits up to that
  (as a condition, not a sleep). The run history already keeps step durations.
- Side panel: each step shows "wait before: 3 s" with an edit control; `workflow_save` and `workflow_get` carry it.

### P0-2 · Recover by retrying a group of steps (D-34)

When a step fails in a way that can clear up, retry **from an anchor step**, not just the failed step. For gonimo:
"selector did not open → close it, wait 5 s, open it again", without reloading the whole page each time.

- Per step: `retry: { from: <step index>, attempts: 2, backoffMs: [5000, 10000], before: [<steps>] }`.
  `before` is optional cleanup (e.g. press Escape / click Cancel) run before the retry.
- Default when nothing is configured: retry from the **last step that opened something** (a click that changed
  the page), then from the **last navigation**, at most twice per run.
- Only steps that are safe to repeat are ever repeated: navigations, waits, fills, selects, and clicks whose risk is
  `reversible`. A step that needed approval, submitted, paid or deleted is **never** repeated (unchanged rule).
- The step record says `recovered: { from, attempt, cause }`.

### P0-3 · Recognise a site's own error page: `SITE_ERROR` (D-34)

- The engine flags a site error: a heading-level HTTP status (500/502/503/504/404) or error phrase in the main
  content ("something went wrong", "encountered an error", "service unavailable"…), or the page's last XHR/fetch
  returned 5xx. Conservative: one weak signal alone is not enough (a "500" in a price is not an error).
- A click or navigation that lands on one returns `ok: false`, **`SITE_ERROR`** (waitable, triggers P0-2), never
  "the page changed". `page_inspect` reports `snapshot.siteError`. `likelyCause: "site_error"`.

### P0-4 · Never get stuck: log, skip, continue, report — **done 2026-10-27**

As built: one field, `onFail: "skip"`, marks a step optional (no separate `optional` flag); re-run failed always
starts from step 1.


Unattended means one bad input or one flaky step must not stop the batch, and the person must find out later.

- **Per parameter set** (exists: `onError: "continue"`): a failed set is recorded and the next set runs. Keep.
- **Per step:** `onFail: "stop" | "skip"`, default `stop` for the set. `skip` is allowed only on steps marked
  optional (a "dismiss banner" click, a wait for a toast), so a missing optional element does not fail the set.
  Steps that change data can never be `skip`.
- **Failure evidence:** on a failed step, keep a screenshot (local, under the screenshots directory, never sent
  anywhere, same redaction rules as `screenshot_capture`) and the diagnosis (`code`, `likelyCause`, `siteError`).
- **Run report (Pro, exists — extend):** per set: done / failed at step N (tool, target, code, cause, screenshot
  path, retries); side panel "Runs" view lists failed sets with **Re-run failed** (same params, from the failed step
  or from the start).
- **Notification** when an unattended batch finishes: "5 of 5 done" or "3 of 5 done, 2 need attention".

### P0-5 · Almost no agent involvement while a workflow runs — **done 2026-10-27**

As built: the E2E asserts 3 calls and < 6 KB for 20 sets; the CLI runs one batch (≤ 50 rows) per call and has no
`--background` (the terminal is already unattended).


Measured: the 5-set result was ~1,050 tokens (~600 bytes per set, no step detail). Tokens are fine; **time** is the
problem: one call blocked the agent for 201 s, and 50 sets would take ~30 min — longer than many MCP clients allow
for one call.

- **`workflow_run` with `background: true`:** returns at once with `runId` (≈150 tokens). The run continues in the
  bridge. `workflow_status { runId }` returns one compact line ("3/5 done, running set 4, step 6/9"); the final
  result is the existing compact summary plus the report path. An agent can start a batch and end its turn.
- **No agent at all:** run from the side panel (exists for single runs — add parameter sets from a pasted list or
  CSV) and from the command line: `npx browserzap run gonimo-switch-account --params accounts.csv`.
- **Result size budget:** keep ≤ 700 bytes per set in the final result; details stay in the report. Progress
  notifications stay one short line each and are never needed by the agent.
- **Test:** an E2E that runs 20 sets in the background and asserts the agent made ≤ 3 calls and received ≤ 6 KB.

### P0-6 · Cursor UI (owner: the major issue)

The cursor now stays visible (caret in fields, arrow elsewhere), but the UI needs a design pass. To do first: the
owner's list of what looks wrong (size, look, colour, motion, label). Then: a cursor that reads as "the agent" at a
glance (distinct from the person's pointer), smooth glide between targets, clear click feedback, a readable label,
correct in dark and light pages, zoom, and fullscreen. Verified headed (`npm run demo`), plus screenshots in the
report.

### P1-1 · Recording keeps what you did, and says what it left out

- A click whose target text equals a value typed earlier in the recording (search "AA-10003" → click "AA-10003")
  becomes `{{same parameter}}`. Today only typed values become parameters.
- Failed calls during a recording are not silently dropped: `stop` lists them ("2 calls failed and were not
  recorded: fill "Search…" (not found), wait "AA-10003" (timeout)") so the person can redo them.
- The time between steps while recording feeds the learned pace (P0-1).

### P1-2 · A session survives an extension reload or update

After a reload the session lost its tab and had to open a new one (by design, an agent cannot take a tab the person
opened). Keep the session's tab ids across a service-worker restart (session storage), and re-adopt them only if the
same session reconnects. Never adopt a tab the session did not own.

### P1-3 · Error-page and slow-API fixtures and tests

Fixture `slow-api.html`: a dashboard whose "Select an account" renders a 500 page if clicked within 1.5 s of load.
E2E: live click → `SITE_ERROR`; the gonimo-shaped workflow for 5 sets → 5/5 with recoveries recorded; an approved
click is never repeated; background run with ≤ 3 agent calls.

### P2 · Carried over (release housekeeping)

- Tag v0.3.0; back up `key.pem` and the licence signing key; Web Store submission (images, `<all_urls>` narrowing).
- Pro download after licence (decided 2026-10-26: Pro not bundled) and the licence/payment backend.
- `BROWSERZAP_ALLOWED_ORIGINS` enforced in the extension.

---

## 3. What does not change

Free core: one-call connect, exact targeting, no guessing, approvals for consequential clicks, refusal of sensitive
fields with the on-page hand-off, Stop, loopback-only authenticated bridge, no `execute_js`, no values or page text
in logs. Pacing, retries and recovery never bypass any of these: every retried step goes through `executeTool` like a
live call. Bulk, background runs, run reports and re-run-failed are Pro; pacing and `SITE_ERROR` are free (they are
reliability and safety, not features).

## 4. Done means

- The gonimo workflow, saved once, switches 5 accounts **5/5** unattended in the owner's Chrome, started by one agent
  call that returns at once, and the side panel shows the report.
- A forced failure (an account id that does not exist) leaves 4/5 done, 1 failed with the step, cause and screenshot,
  and **Re-run failed** works.
- `npm run verify`, `npm run test:e2e`, `npm run demo` (headed) pass; new tests above included.
