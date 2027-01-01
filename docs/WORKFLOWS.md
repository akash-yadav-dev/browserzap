# Workflows — record once, replay safely

**Since:** 0.3.0 · **Code:** `bridge-server/workflows.js` (the interface) over `workflow-schema.js`, `workflow-store.js`, `workflow-runner.js`, `workflow-history.js` and `workflow-recorder.js`, `bridge-server/mcp-server.js`
(tools) · **Decision record:** [ADR-005](ADR/ADR-005-workflow-persistence.md) · **Tests:** `tests/workflows.test.mjs`,
`tests/workflows-mcp.test.mjs`, `tests/e2e/workflows.e2e.mjs`

A workflow is a named, versioned list of ordinary BrowserZap tool calls that worked once, so an agent can repeat
the task without rediscovering the page. A run is never blind: each step goes through the same checks as a live
call, and the run stops at the first step it cannot verify.

---

## 1. Quick start (what an agent does)

```text
workflow_record  { "action": "start", "name": "weekly-report", "description": "Download the weekly sales report" }
browser_navigate { "url": "https://reports.example.com/" }
field_fill       { "target": { "label": "Week" }, "value": "2026-W43" }
element_click    { "target": { "role": "button", "name": "Export CSV" } }
workflow_record  { "action": "stop" }
   → Saved "weekly-report" v1: 3 step(s), parameters: week.

workflow_run     { "name": "weekly-report", "params": { "week": "2026-W44" } }
   → Ran "weekly-report" v1: 3 step(s), all verified.
```

The user can ask in plain words: *"Record what you just did as `weekly-report`"* and later *"Run weekly-report for week
44"*. The MCP server's `instructions` tell agents these tools exist.

## 1a. From the side panel, with no agent (Phase 9)

**Run:** open the BrowserZap side panel → *Workflows* → *Run…* next to a workflow → fill in its values → *Start*.
The run shows its progress step by step. A step that submits, sends, pays or deletes shows an **Approve once** card
and continues by itself when you approve. A step only you can do (a password, a CAPTCHA) stops with **Continue**: do
it in the workflow's tab, then press Continue. Each workflow shows its last result. The bridge must be running
(`npm run bridge`, or any MCP client).

**Teach by demonstration:** open the page where the task starts → *Record* → do the task once as usual → *Stop*. Review
the steps (remove any you did not mean), name it, optionally keep what you typed as default values, then *Save
workflow*.
- Save before closing Chrome. Unsaved drafts live in the extension worker and disappear if it restarts. A delayed Save cannot overwrite a newer draft.
- Only your own clicks, typing, choices and Enter presses are recorded (`isTrusted` events). A page cannot add steps.
- Each target is checked to be unique when recorded, and flagged **check** when it is not.
- Passwords and other sensitive fields are never recorded, whoever typed them. They become "you type this during the run".
- Navigations are followed: a click that opened another page verifies it arrived there.

**Run for many:** under *Start*, open *Run for many*, paste a CSV whose first row names the parameters (or, for
a one-parameter workflow, one value per line) and press *Run all*. Rows run one after the other; a row that fails is
listed with its step, cause and the path of a screenshot of the page, and the next row runs. **Re-run failed** runs
just those rows again once you have fixed the cause, resuming at the step that failed when the page is still where
that step expects it (§5a). The values stay in the bridge's memory for that and are never written to disk. A desktop
notification says "3 of 5 done, 2 need attention" when the batch ends.

Design: ADR-008.

## 2. Tools

| Tool | What it does |
|---|---|
| `workflow_record` | `start` (name, description, overwrite) · `status` · `stop` (keepValues) · `discard` |
| `workflow_save` | Save from explicit `steps` (for agents that build or edit a workflow) |
| `workflow_list` | Saved workflows |
| `workflow_get` | One workflow's steps, parameters and origins |
| `workflow_run` | Replay once with `params`; continue a stopped run with `startAt` (+ `approvalId`) |
| `workflow_delete` | Delete (its history stays and can be restored) |
| `workflow_run` + `version` | Run an older saved version |
| `workflow_run` + `paramSets` | Run once per parameter set (≤ 50), unattended (`onError: "continue"`, the default) |
| `workflow_run` + `background: true` | Return a `runId` at once; the run goes on while the agent does other things (§5b) |
| `workflow_run` + `rerunFailed` | Run again, in the background, only the sets of an earlier background run that did not complete |
| `workflow_status` | One line on a background run; its compact result when finished; `cancel: true` stops it |
| `workflow_history` | List all versions; `restoreVersion` makes an old one the newest |
| `workflow_reports` | Local reports of past runs (no values, no page text) |


## 3. What gets recorded, and what never does

While recording, every **successful** call to `browser_navigate`, `element_click`, `field_fill`, `select_option`,
`wait_for_state`, `browser_press_key` or `browser_scroll` becomes a step. Failed calls, `page_inspect`,
`screenshot_capture` and tab tools are not steps.

| Recorded call | Stored as |
|---|---|
| Target given as `ref` | `role` + `name` + `within` (nearest container) of the element it acted on. If that cannot be stated, `stop` refuses to save and says which step |
| Text typed by `field_fill` | A `{{parameter}}` named after the field (`Full name` → `full_name`). The value stays in memory only; saving ordinary defaults requires both `BROWSERZAP_ALLOW_RECORDED_DEFAULTS=1` in the MCP process environment and `keepValues: true` on `stop`. Without opt-in, retry without `keepValues` or discard. The setting covers all recordings in that process and does not restrict manually authored workflows |
| Checkbox / radio `true`/`false`, option labels, keys, URLs | Literal |
| `approvalId` | Dropped. Each run asks the user again |
| A click that changed the page | `expectChange: true`: on replay it must change the page again |
| A click that navigated (no `expect` given) | `expect.urlContains` = the destination path, so replay verifies it arrived |
| A step that had to wait ≥ 1 s (slow site) | `timeoutMs` = 3× what it took (at least 5 s, at most 20 s), so a replay on the same slow site does not stop early (ADR-007) |

Pacing and recovery are **not** recorded automatically: `waitBeforeMs` and `retry` are set by the person (or the agent
on their behalf) on a saved step, and `pace.waitBeforeMs` at the workflow level — see §4.7. BrowserZap never adds a
pause by itself.

**Never stored:** refs, approval ids, page content, screenshots, values for sensitive fields. `workflow_save` refuses
a literal value next to a target named like a password, one-time code, card number, CVV, IBAN, SSN or passport
(a `{{parameter}}` is allowed; at run time the extension types it only in bypass mode, and a card or bank field never).

## 4. How a run is kept safe

1. **Same path as a live call.** Each step is sent through `executeTool` in the MCP server, exactly like a tool call
   from the agent. Approvals, sensitive-field refusal, CAPTCHA/MFA gates, ambiguity, visibility and stale checks all
   apply per step.
2. **Semantic targets only.** A page that changed fails `TARGET_NOT_FOUND` or `TARGET_AMBIGUOUS` (nothing is
   clicked) instead of hitting a different element.
3. **Origin confinement.** Every step carries the workflow's `origins` as its allowlist, intersected with
   `BROWSERZAP_ALLOWED_ORIGINS` when set. A parameter cannot send the tab elsewhere (`POLICY_BLOCKED`).
4. **Verified progress.** Recorded postconditions (`expect`, `expectChange`) are checked; a step that does nothing it
   did before stops the run with `POSTCONDITION_NOT_MET`.
5. **Stop and explain.** The run stops at the first step that is not verified. The result says which step
   (`evidence.stoppedAt`, zero-based), what happened, and how to continue.
6. **Bounded.** ≤ 100 steps; ≤ 10 minutes of active time per run (then `TIMEOUT` with a `startAt` to continue). Time
   spent waiting for a person's approval does not count. Cancellable through MCP `notifications/cancelled`, which also
   cancels the step in flight.
7. **Safe retries, and a step-group recovery.** `browser_navigate`, `wait_for_state`, `field_fill` and
   `select_option` are retried up to twice (after 2 s, then 5 s) when they time out or the server answers
   408/425/429/502/503/504. Clicks and key presses are **never** retried on their own: they may already have
   submitted something. A step's `retries` count is in its record. This is unchanged. What is new in 0.4.0 is
   recovery by repeating a **group** of steps — see §4.7.

### 4.7 Pacing, a site's own error page, and step-group recovery (D-34)

Real sites draw before they are ready. The first real bulk run (an account switcher on a React admin app)
replayed faster than the app's API: the click on "Select an Account" landed 1–2 s before the app could
answer, the app rendered its **own** 500 page, and the click truthfully reported "the page changed" because
it had. Three things fix that.

**Settle (free, automatic, every acting step).** Before a click, fill, select, key press or scroll acts,
BrowserZap waits — as a bounded poll — until nothing of the page's own is still coming from the network
and it has been quiet for 500 ms, for at most 5 s (`SETTLE_QUIET_MS`, `SETTLE_MAX_MS`). Long-polls and
streams are ignored, exactly as in diagnosis. A quiet page costs one look at an in-memory request table,
so a fast page pays nothing; a page that is busy costs at most 5 s, reported as `waitedForSettleMs`.

**`SITE_ERROR` (free).** The page engine flags the site's own error page conservatively: an h1 that is
`404/500/502/503/504`, a known error phrase in an h1/h2, or a phrase in the main content together with a
5xx from the page's own last XHR/fetch. A bare "500" in a price or a table cell is not a signal. A click,
key press or navigation whose result is such a page returns `ok: false` with code **`SITE_ERROR`**
(+ `likelyCause: "site_error"`, `evidence.siteError`), never a success; `page_inspect` reports
`snapshot.siteError`; and a `wait_for_state` that times out on one says `likelyCause: "site_error"`
(docs/TOOL_CONTRACT.md §4d).

**Step-group recovery (free).** On `SITE_ERROR`, `TARGET_NOT_FOUND` or `TIMEOUT`, the runner checks
the proposed restart range before any cleanup or backoff. Only a safe range runs again. Every repeated
step uses the live tool path with its usual approval, sensitive-field, ambiguity and origin checks.

| Setting | Where | Meaning |
|---|---|---|
| `waitBeforeMs` | a step, 0–30 000 | Give the site this long before this step runs. The one deliberate fixed pause, and only because a person set it (ADR-007, "Pacing set by the person") |
| `pace.waitBeforeMs` | the workflow | The default for every step without its own `waitBeforeMs` |
| `retry` | a step | `{ from, attempts (1–3), backoffMs: [ms…], before: [cleanup steps] }`: on a recoverable failure, repeat steps `from`…this step, running the cleanup steps first |
| `patience` | a step | `fast` / `normal` / `patient`: ×0.5 / ×1 / ×3 on the resolver budget for this step. Never a fixed sleep |
| `maxWaitMs` | a step | An explicit cap on one resolver wait for this step (100–120000) |

The settle itself is not a setting: it is a condition with fixed bounds (500 ms quiet, 5 s at most), so
`pace` accepts only `waitBeforeMs` — a `settleMs` would be a hidden sleep again.

By default the runner considers at most **2** group retries after **2 s** and **5 s**. A site error can
restart at the last navigation only if the whole range is safe. For example, if clicking an
account picker leads to a 500 page, the row needs attention. The click may have taken effect.
The batch continues with the remaining rows unless you chose to stop on error. Inspect the
account before explicitly retrying that row. A missing target may point back to an earlier page-changing press,
but a press that already succeeded blocks replay. Check the page before restarting manually.
A cleanup failure stops recovery. After a cleanup press, the same cleanup cannot run again.
This applies to configured ranges too. A click, key or drag can be revisited by group recovery
only when the failure proves it never ran. The separate in-place no-effect exception requires
an explicit zero request count. An absent count is insufficient.

**Never repeated.** If the range to repeat contains a step that needed the user's approval, a step whose
risk is not `reversible`, or a fill into a sensitive field, nothing is repeated: the run stops with the
original failure and `retrySkipped: { from, reason }` plus a "Not retried: …" sentence. A range also
never reaches back before a resumed run's `startAt`. Time spent in `waitBeforeMs` and in a backoff counts
toward the run's 10 minutes of active time (time waiting for a person still does not).

New saved batch reports use row numbers and count summaries. Live labels, retry instructions,
free-form problems and failed-step targets and messages stay out of those files. Use the live
result for those details. Older reports retain the information saved by their original version.

A step record carries `recovered: { from, attempt, cause }` when that step's result came from a recovery;
the failed attempt says `recoveredBy: { from, attempt }`; and the run evidence lists every recovery in
`recoveries: [{ at, code, from, attempt, cause }]` (`code` is the failure that started it). `completedSteps`
counts each step once however often it was replayed, and the run summary says "Recovered N time(s)". When a
retry stops at an earlier step than the one that first failed, the summary says so ("...did not complete (while
retrying after step 9 failed with TIMEOUT)"), and the batch report names the first failure as `failedStep`, with
`replayStoppedAt: { number, tool, code }` for where the retry stopped.

```json
{ "tool": "wait_for_state", "args": { "text": "Records per page", "timeoutMs": 1200 },
  "retry": { "from": 2, "attempts": 2, "backoffMs": [2000, 5000],
             "before": [{ "tool": "browser_press_key", "args": { "key": "Escape" } }] } }
```
8. **Learns the site's speed and its blockers.** A step that was slow while recording is saved with `timeoutMs` of 3× what it took
   (navigation, waits, clicks, fills, selects). Every successful run also records each step's duration (numbers
   only) in `<config dir>/workflow-history/<name>.json`; once a step has run three times it gets 3× its 95th
   percentile as its timeout, and a step that takes over 3× its usual time is flagged in the summary and in
   `evidence.slowSteps` ("step 3 took 41 s (usually 6 s)"). The same file becomes a **step profile** (0.6.0): which
   blocker the step hit, whether its wait cleared it, and how long the settle took — blocker ids, counts and
   milliseconds only. With ≥ 3 runs the resolver budget is p95 × 1.5; a blocker that appears in ≥ 60 % of the
   **last 10 runs** is waited for **before** acting (the hint says so), and one that stops happening stops being
   waited for as soon as it drops out of those 10 runs, so a site that was fixed is no longer pre-waited. The
   profile keeps a bounded ring of the last 10 runs' blocker ids for exactly that; a profile written before the
   ring exists (0.6.0 or 0.5.x) loads without error — its durations still count, and promotion starts again from
   three new runs. A resolver that matched ≥ 3 times and never cleared is skipped for that step. `patience` and
   `maxWaitMs` override the budget per step. Hints appear in `evidence.hints`; the saved workflow is never changed
   automatically.
9. **Progress.** An agent run reports `notifications/progress` per step, and every 5 s while a step waits, when the
   client sends a `progressToken`. The side panel shows how long the current step has been waiting.

**A site that needs a moment (D-34, fixed in 0.4.0).** The settle, `SITE_ERROR` and step-group recovery in §4.7 are
what used to be the "steps run back to back" limit. A step that still needs a longer pause on a specific site gets
`waitBeforeMs`, set on that step by the person. Design and evidence:
[design/SITE_SETTLE_AND_ERROR_RECOVERY.md](design/SITE_SETTLE_AND_ERROR_RECOVERY.md).

**Resolver engine (free, 0.6.0, D-37).** A step that fails, or a click that landed but changed nothing, asks the
resolver registry (`bridge-server/resolvers.js`) what it is blocked on. Each answer is a bounded condition wait
(`wait_for_state` with `actionable`, `indicatorGone`, `networkQuiet` or `requestDone`), run through the normal tool
path; when the condition clears, **the same step** is tried again — never a group, never from step 1. At most two
attempts per step, at most 45 s of resolving, all inside the run's own deadline.

| Blocker | Waits for | Then |
|---|---|---|
| `expectation_unmet` | the step's recorded expectation (`appears`, `request`) | the step stays failed (`POSTCONDITION_NOT_MET`); never a second click |
| `click_no_effect` | the target actionable and the network quiet | retry the **reversible** click only while the same observation remains quiet (at most 2) |
| `target_not_ready` | the target visible, enabled, uncovered and stable | retry the step |
| `target_late` | the target to appear, while the page is still busy | retry the step |
| `api_pending` | the step's recorded request, otherwise network quiet | retry the step |
| `still_rendering` | the spinner / "Loading…" to go | retry the step |
| `site_error`, `context_lost` | — | the group recovery above |

A blocker is only considered for a failure that can clear up (`TIMEOUT`, `TARGET_NOT_FOUND`, `TARGET_NOT_INTERACTABLE`,
`STALE_SNAPSHOT`, `NAVIGATION_FAILED`, `BRIDGE_DISCONNECTED`, `POSTCONDITION_NOT_MET`, `SITE_ERROR`) or for a click that
reported no change; a bad argument or a missing workflow is never waited on.

**Never repeated.** A step that needed the user's approval, whose risk is not `reversible`, or a fill into a sensitive
field is never retried. A click or key press is retried only when the action provably did not run (`TARGET_NOT_FOUND`,
`TARGET_NOT_INTERACTABLE`, `STALE_SNAPSHOT`) or under `click_no_effect`'s narrow rule: reversible, nothing visible
changed, **and no request started**. A click that started a request is never repeated. A person, a policy refusal and
an ambiguous target are never auto-resolved.

The bridge requires an explicit zero and reserves two seconds of the resolver budget
to observe delayed writes before rechecking activity and readiness. A budget below
2.25 seconds disables this retry, as does missing evidence on older extensions. Page heartbeats,
socket opens and sends can prevent a retry. The retry check ignores extension URLs
and the observed Kaspersky injection host on unrelated pages only when the HTTP
or HTTPS scheme matches the page and the port is the default. It counts requests
to other vendor APIs. The tab debugger may miss worker traffic and activity after the observation
window. For a step that can commit changes, use an explicit outcome and check the site
before repeating it.

The step record says `resolved: { by, attempt, waitedMs }` when a resolver cleared it, or `blocker: { by, attempt }`
when it was tried and the condition never came. The summary says "Resolved N step(s) in place", and the batch report
counts `resolvedSteps`. Blocker ids and milliseconds only: no targets, no page text, no values.

**Step expectations (free, 0.6.0).** The recorder saves what a step produced: a dialog that appeared
(`expect.appears`), the request it started (`expect.request`: method plus a path fragment with id-looking segments
replaced by `*`), and how long the page took to settle (`expect.settleMs`). A `*` in `request.pathContains` stands for
any characters, so `/api/orders/*` matches `/api/orders/10172`. On replay the step is done when that is
there, not merely when the click landed; the check is a normal `wait_for_state`, bounded by the step's `maxWaitMs`,
otherwise by the settle the recording measured, otherwise 5 s — the budget of a poll that ends as soon as the
evidence appears, never a pause. If it never comes the step fails `POSTCONDITION_NOT_MET` with `expectationMet: false`
and a summary that says what was missing — and a click is never repeated for it. An expectation that carries only
`settleMs` has no second condition to wait for: the settle is the budget for the checks above, and the click's own
`expectChange` is what verifies that step. No values, query strings or page text are stored.

### 4.8 Optional steps (`onFail: "skip"`)

A step that is there "if it shows up" — dismiss a cookie banner, close a tip, wait for a toast — can be marked
`"onFail": "skip"`. When its element is missing, unusable or late (`TARGET_NOT_FOUND`, `TARGET_NOT_INTERACTABLE`,
`TIMEOUT`), or a click on it changes nothing, the step is recorded as skipped and the run goes on. It is not retried
first (it is optional).

- Only `element_click`, `browser_press_key`, `browser_scroll` and `wait_for_state` can be optional. A fill, a select
  or a navigation changes data or the page the rest depends on, and is refused at save time.
- An optional step still stops the run for an approval, a step only the person can do, a policy refusal, an
  ambiguous target or a site error page, and a click that turned out to be consequential is never skipped past.
- An optional step cannot also carry `retry`.
- The result says `Done with 2 optional step(s) skipped (step 2, step 3)` and lists them in `evidence.skipped`.

### 4.9 When a step finally fails: the evidence

After retries and recovery, a step that still fails (target missing, ambiguous or unusable, a timeout, a site error
page, a postcondition not met, a failed navigation) leaves a **screenshot** of the page: taken with the same
`screenshot_capture` action as a live call (same redaction, kept locally in the screenshots folder, pruned like the
others) and recorded as `screenshot` on the step. The step also carries `code`, `likelyCause` and, on a site error
page, `siteErrorStatus` (the status only; the page's own text is not kept). No screenshot is taken for an approval or
a step the person must do.

A step that is safe to send again (navigate, wait, fill, select) is also retried when the bridge connection drops for
a moment (`BRIDGE_DISCONNECTED`), as for a timeout. A click or key press is not: it may already have reached the page.

### Continuing a stopped run

| Stopped with | Do this |
|---|---|
| `USER_CONFIRMATION_REQUIRED` (consequential click) | Ask the user to approve in the side panel, then `workflow_run` with the same `params`, `startAt: <stoppedAt>`, `approvalId` from `evidence.steps[-1].approvalId` |
| `USER_ACTION_REQUIRED` (sensitive field, CAPTCHA, MFA) | The refused step starts a **hand-off** (the page shows **Your turn** with **Done**; the agent is locked out). Call `task_resume` until the person is done, check with `page_inspect`, then `startAt: <stoppedAt + 1>`. If there is no hand-off (a CAPTCHA/MFA gate), `task_pause` first |
| `TARGET_NOT_FOUND` / `TARGET_AMBIGUOUS` / `STALE_SNAPSHOT` | The site changed. Inspect it and record the workflow again (the old version stays in history) |
| `POSTCONDITION_NOT_MET` | **Do not rerun from the start**; a submit may be in progress. Check the page first |
| `TIMEOUT` (run limit) | `startAt` from `nextAction` |

## 5. Result shape

`workflow_run` returns the standard envelope. `evidence` holds:

```json
{
  "workflow": "registration", "version": 2, "startAt": 0, "totalSteps": 6,
  "origins": ["http://127.0.0.1:8788"], "completedSteps": 5, "stoppedAt": 5, "elapsedMs": 812,
  "steps": [
    { "index": 0, "tool": "browser_navigate", "ok": true, "state": "completed", "code": null, "summary": "…", "ms": 201, "retries": 1 },
    { "index": 5, "tool": "element_click", "ok": false, "state": "needs_user", "code": "USER_CONFIRMATION_REQUIRED",
      "summary": "…", "ms": 22, "approvalId": "a1b2…" }
  ]
}
```

A step record can also carry `retries`, `likelyCause` (why it was slow or failed, see TOOL_CONTRACT.md §4a),
`expectationMet` (a recorded expectation was checked: true, or false and the step failed), `resolved:
{ by, attempt, waitedMs }` (a resolver waited for the blocker in place, §4.7) or `blocker: { by, attempt }`
(it was tried and the condition never came), and `recovered: { from, attempt, cause }` (that result came from a
step-group recovery, §4.7); the failed attempt it recovered from carries `recoveredBy: { from, attempt }`. A completed
run whose steps were much slower than usual adds `slowSteps`; one that recovered adds
`recoveries: [{ at, from, attempt, cause }]`, and a stop carries `retrySkipped: { from, reason }` at the top level of
the result when a range was refused because it contains a consequential step.

Bulk runs return `evidence.runs[]`, `completedRuns` and `nextParamSetIndex`.

## 5a. Unattended batches and run reports

`workflow_run` with `paramSets` runs the same workflow for many people or rows, one after another, **without
stopping** when one of them goes wrong (`onError: "continue"`, the default). A set that fails, or that needs a person
(an approval, a password, a CAPTCHA), is recorded and the next set runs. Use `onError: "stop"` to stop at the first.

```json
{ "name": "onboard-customer",
  "paramSets": [{ "email": "…" }, { "email": "…" }, { "email": "…" }],
  "labels": ["row 1", "row 2", "row 3"] }
```

The live result tells you whether each set completed and, if not,
**which step** stopped (number, tool, and the element as the workflow names it, e.g. `field_fill "Email" in "Signup"`),
the **error** (code, the step's message, `likelyCause`), and **how to run just that set again** (`startAt`, plus the
`approvalId` for an approval). That is enough for you to finish it by hand, or for an AI agent to retry it.

Read the reports when you come back:

```cmd
npm run runs                       :: last 10 runs and batches
npm run runs -- 30 --workflow onboard-customer
npm run runs -- --json             :: one JSON report per line, for an agent
```

```
2026-10-23 14:02  BATCH  "onboard-customer" v3  NEEDS ATTENTION  (6 min)
  8 of 10 completed. 2 need attention. 0 not run.
  ✓ #1  4/4 steps
  ✗ #5  stopped at step 3 of 4: field_fill
      error: TARGET_NOT_FOUND (likely not_on_page)
```

**What a report holds.** New local reports keep workflow and parameter names, step numbers, tool names,
outcomes, timings, retries and diagnostic codes. Batches identify rows by number. Use the live result
for targets, messages, screenshot paths, labels and retry instructions. Older reports retain their
original contents. Screenshot files have their own retention rules (§4.9).

**Limits.** A fresh set starts at the workflow's first step, so begin workflows with a `browser_navigate`; a set that
failed half-way does not leave the next one on the wrong page. **Re-run failed resumes** (0.6.0): a set that did not
complete starts at the step that failed when no navigation happened after its last verified step, otherwise at the
nearest earlier `browser_navigate` — never step 1 unless that is the anchor. Before a set is resumed **at the failed
step**, that step's target must be actionable on the page as it is now (`wait_for_state { actionable }`, bounded by
`RESUME_PROBE_MS` 3 s, values substituted for the set): a probe that does not hold sends the set back to its
navigation anchor, and a workflow with no anchor at all fails the set with `RESUME_UNVERIFIED` instead of clicking on
a page nobody checked. A failed step with no target to probe (a key press such as Enter acts on whatever has
focus) is never resumed in place: it goes to the anchor, or fails `RESUME_UNVERIFIED`; a step that only reads the
page (`wait_for_state`, `page_inspect`, `screenshot_capture`, `page_console`, `page_network`) resumes as it is. The set record keeps the last verified step as `checkpoint` and, when it was resumed, the
step it started from as `startAt`; the batch summary says "2 from the step that failed". A step that needs an approval
cannot finish unattended; it is reported with its `approvalId` and the batch moves on. A batch may run for up to
60 minutes (each run 10 minutes of active time); progress is reported per set and step when the client asks for it.

## 5b. Background runs: start, walk away, read one line

A batch of 20 accounts takes minutes. With `background: true` the agent does not wait for it:

```json
→ workflow_run { "name": "switch-account", "paramSets": [ …20 sets… ], "background": true }
← { "ok": true, "runId": "run_3f2a91c0", "summary": "Started … in the background (run_3f2a91c0). It runs unattended; you can end your turn." }

→ workflow_status { "runId": "run_3f2a91c0" }
← "summary": "\"switch-account\" run_3f2a91c0: 7/20 finished (7 done, 0 need attention), running set 8, step 4/9; 52 s so far."

→ workflow_status { "runId": "run_3f2a91c0" }        (later)
← "runState": "finished_with_failures",
  "result": { "completed": 19, "needAttention": 1, "skippedSteps": 20, "report": "…-batch-…",
              "attention": [{ "set": 14, "step": 4, "tool": "element_click", "target": "\"{{account}}\"",
                              "code": "TARGET_NOT_FOUND", "cause": "not_on_page", "screenshot": "C:\\…\\screenshot-….jpg" }] },
  "nextAction": "workflow_run with name \"switch-account\" and rerunFailed: \"run_3f2a91c0\" repeats the 1 set(s) that did not complete."
```

Three calls for the whole batch; the real-browser test asserts ≤ 3 calls and ≤ 6 KB for 20 sets
(`tests/e2e/unattended.e2e.mjs`), and the compact result stays under 700 bytes per set. Everything else is in the
batch report (`workflow_reports { id }`, `npm run runs`).

- **One run at a time per session.** While it drives the tab, a second run and every acting tool answer `TAB_BUSY`;
  `page_inspect`, `screenshot_capture`, `browser_status` and the tab and profile lists still work.
- **Stopping it.** `workflow_status { runId, cancel: true }`, or the person presses **Stop** on the page (or takes
  control in the side panel): the step in flight is cancelled and the run ends as `cancelled`.
- **Re-run failed.** `workflow_run { name, rerunFailed: runId }` runs just the sets that did not complete, in the
  background, resuming at the step that failed only after a bounded check that the page is still there (§5a), and
  starting at the navigation anchor when it is not; each set keeps its name from the first run ("#14"). The values are
  kept in the MCP server's memory for this and never written; runs are remembered for the life of the MCP session (the
  last 10).
- **Lifetime.** A background run lives in the MCP server process of the session that started it. If the client
  closes the session (its stdin ends), the server finishes the run first and then exits; a batch is bounded to 60
  minutes. If the process is killed, the run stops where it was and the per-set run reports already written stay.
- **The person hears about it** once, with a desktop notification: "19 of 20 done, 1 need attention." Counts only.

### From a terminal, with no agent

```cmd
npx browserzap run switch-account --params accounts.csv
node bridge-server/index.js run switch-account --params accounts.json --stop-on-error
```

The CSV's first row names the parameters (quotes, a BOM, CRLF and blank lines are fine); JSON is an array of
`{ "param": "value" }` objects; at most 50 rows per run. The command starts the MCP server and
calls `workflow_run`, so it is exactly an agent's run: same bridge, same checks. Progress goes to stderr; the summary
(counts, failed steps, screenshot paths, the report id — never values) to stdout. Exit code 0 when every row
completed, 1 when any did not, 2 for bad input.

## 6. Files

```
<config dir>\workflows\<name>.json            current version (atomic write, 0600)
<config dir>\workflows\.history\<name>\vN.json every version
<config dir>\runs\<timestamp>-<id>.json       one report per run, last 500 kept
<config dir>\runs\<timestamp>-batch-<id>.json one report per batch (paramSets)
<config dir>\workflow-history\<name>.json     step durations of the last 20 successful runs, a profile (numbers, blocker
                                             ids and the last 10 runs' blocker ids) — never values, targets or text
```

`<config dir>` is `%LOCALAPPDATA%\BrowserZap` on Windows, `~/.config/BrowserZap` elsewhere, or `$BROWSERZAP_HOME`. The files are
plain JSON: you can keep them in git, copy them to another machine, or edit them by hand. A loaded file gets every
check a new one gets, and a broken file shows as `broken` in `workflow_list` instead of failing the list.

### File format (schema 1)

```json
{
  "schema": 1,
  "name": "registration",
  "description": "Fixture registration",
  "version": 1,
  "origins": ["http://127.0.0.1:8788"],
  "params": { "full_name": { "description": "Value for \"Full name\"" } },
  "pace": { "waitBeforeMs": 1500 },
  "steps": [
    { "tool": "browser_navigate", "args": { "url": "http://127.0.0.1:8788/form.html" } },
    { "tool": "field_fill", "args": { "target": { "label": "Full name" }, "value": "{{full_name}}" }, "waitBeforeMs": 3000 },
    { "tool": "element_click", "args": { "target": { "name": "Submit Registration" },
      "expect": { "urlContains": "/submit-result.html" } }, "expectChange": true,
      "retry": { "from": 0, "attempts": 2, "backoffMs": [2000, 5000] } }
  ],
  "createdAt": "2026-10-22T05:30:00.000Z",
  "updatedAt": "2026-10-22T05:30:00.000Z"
}
```

Rules: names `[a-z0-9][a-z0-9_-]{0,63}`; parameters `[a-z][a-z0-9_]{0,39}` used as `{{name}}` inside strings;
substitution is single-pass (a value that looks like `{{x}}` is not expanded again); ≤ 100 steps, ≤ 40 parameters,
≤ 10 origins, ≤ 512 KiB per file; `args` are validated against the tool's own schema. `waitBeforeMs` is 0–30 000;
`retry.from` is a step index at or before that step, `attempts` 1–3, `backoffMs` 1–3 waits of 0–30 000 ms, and
`before` at most 5 cleanup steps (same shape, no nested `retry`). A hand-edited file gets exactly the same checks.

## 7. Limits and known gaps

- A workflow runs only on the origins it was recorded on. Running the same steps on many sites (for example the same
  CMS on 20 sites) is designed in [design/RECORD_ONCE_REPLAY_MANY.md](design/RECORD_ONCE_REPLAY_MANY.md), not built.

- One recording per MCP session; recordings live in memory and are lost if the MCP server restarts.
- Steps that need a human (sensitive fields, CAPTCHA) are not skipped — the run stops there by design. A run started
  from the **side panel** stops in the panel ("Do step 2 yourself") and `Continue` carries on; a run started by an
  **agent** also starts the page hand-off (docs/RESPONSIBILITY.md §3a), so the person is asked in the tab itself.
- Workflows do not branch or loop. Bulk runs cover the common "same task, many rows" case; optional steps
  (§4.8) cover "dismiss it if it is there".
- "Re-run failed" resumes each failed set at the step that failed only after a probe that its target is on the page
  now; a page that moved starts at the navigation anchor, and a workflow with none fails the set instead of clicking
  on an unverified page. A `browser_press_key` step has no target to probe, so it is resumed unchecked; a page change
  caused by a click is not itself an anchor (the probe stands in for that).
- One batch is at most 50 sets; the CLI runs one batch per call.
- Recordings by an agent (`workflow_record`) live in memory until saved. Teach by demonstration and the side-panel library are covered in §1a.
