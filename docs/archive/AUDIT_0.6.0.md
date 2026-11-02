# Audit — BrowserZap 0.6.0 (resolver engine)

**Date:** 2026-10-30 · **Branch audited:** `release/0.6.0` at `156c55b` (`git log main..release/0.6.0`, 10 commits) ·
**Audited on:** `fix/0.6.0-audit` · **Scope:** resolver engine, wait kinds, in-place retry, step profile, step
expectations, resume at the failed step, and the docs/tests that go with them.

**Decisions:** the owner settled the four open findings on 2026-10-30 — A6-07 option (a), A6-09 option (a), A6-10
option (a), A6-19 unit coverage — and they are implemented on this branch (see "Owner decisions on the open findings").

**Method.** Read the full `git diff main...release/0.6.0` (43 files) against `docs/NEXT_RELEASE_SCOPE_0.6.md`,
`docs/ROADMAP_1.0.md` §0.6.0, §3 of `docs/NEXT_RELEASE_SCOPE_0.5.md` (the carried-forward design),
`docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md`, `docs/design/RECORD_ONCE_REPLAY_MANY.md`,
`docs/ADR/ADR-007-waiting-and-timeouts.md`, `docs/ADR/ADR-012-resolver-engine.md`, `docs/WORKFLOWS.md` and
`docs/TOOL_CONTRACT.md`, then ran the project's own checks (results in "Verification results").

Severity: **blocker** (must fix before shipping) · **high** (a promised behaviour is wrong or unreachable) ·
**medium** (wrong in a specific, reproducible case) · **low** (small, cosmetic, docs or hygiene) · **nit**.

## Findings

| ID | Sev | File:line | What is wrong | Concrete failure scenario | Proposed fix | Status |
|---|---|---|---|---|---|---|
| A6-01 | **blocker** | `src/actions/browser-actions.ts:223-232`, `src/actions/devlog.ts:310-317` | The recorder stores `expect.request.pathContains` with id segments replaced by `*` (`/api/customers/*`), but `findRequests` matches it with a plain `path.toLowerCase().includes(needle)`, so a `*` is compared literally and can never match. The recorder and the matcher disagree about the format. | Record a workflow on any API with an id in the path — `GET /api/customers/10172` — then replay. The step's expectation wait asks for `/api/customers/*`, never matches, and after `DEFAULT_EXPECT_TIMEOUT_MS` the step fails `POSTCONDITION_NOT_MET` although it worked. `api_pending` waits on the same impossible pattern. Every id-bearing API becomes un-replayable. | Treat `*` as a wildcard in the path matcher (one pure, unit-tested function used by `findRequests`), and say so in the docs. | **fixed** `6a2b2ed` |
| A6-02 | **high** | `src/actions/browser-actions.ts:550, 634-674` | The `STALL_MS` (3 s) early stop counts "a request is still in flight" as *no progress*: the progress key is `pending=N`, so a single long request keeps the key constant, and the wait ends with `TIMEOUT`/`stalled` after 3 s even though the page is demonstrably working. | A page whose data comes from a 6 s API. `wait_for_state { networkQuiet: true, timeoutMs: 15000 }` returns `TIMEOUT`, `stalled: true`, at ~3 s. The `api_pending` resolver (budget 15 s) ends the same way, so a step blocked on a slow API is retried *before* the API answers — the exact case the resolver exists for. The `actionable` wait is cut short the same way while a request is pending. | Only stall when nothing is happening: an in-flight tracked request, a visible busy indicator or a target that is present but not ready counts as live evidence and keeps the wait alive to its budget. | **fixed** `1cdc90a` |
| A6-03 | **high** | `bridge-server/workflows.js:747-762`, `:801`, `:846`, `:902` | When a recorded expectation is not met, the runner replaces `ok`/`state`/`error` but leaves `env.summary` as the step's *success* sentence. `record.summary`, `record.error.message`, the stop summary and the Pro report's `failedStep.message` are all built from it. | A click that worked but whose recorded request never answered: the run stops with `Step 2 of 2 (element_click) did not complete: Clicked "Load row"; the page changed.` and the batch report shows that same sentence as `message`. The person and the agent are told the step succeeded in an error. | Set the failure `summary` when building the `POSTCONDITION_NOT_MET` envelope from an unmet expectation. | **fixed** `ad61a63` |
| A6-04 | medium | `bridge-server/resolvers.js:97-109`, `:160-179` | Resolver matching is anchored to evidence, not to the failure: `api_pending` matches any failure — including `INVALID_ARGUMENT`, `FEATURE_REQUIRES_PRO` or `WORKFLOW_NOT_FOUND` — as long as the tab has a tracked request in flight or a `slowestRequest`. `classify` never checks that the code is one that can clear up. | A step with a bad argument fails on a page that is busy loading: the runner waits for the network to go quiet and re-runs the same deterministic failure twice, doubling the per-set time. ADR-007 ("only failures that can clear up are waited on") is broken. | Classify only transient codes (`TIMEOUT`, `TARGET_NOT_FOUND`, `TARGET_NOT_INTERACTABLE`, `STALE_SNAPSHOT`, `NAVIGATION_FAILED`, `BRIDGE_DISCONNECTED`, `POSTCONDITION_NOT_MET`, `SITE_ERROR`) and the no-code "click changed nothing" case. | **fixed** `ad61a63` |
| A6-05 | medium | `bridge-server/workflows.js:785-792`, `:810` | `resolved.waitedMs` is `resolver.spentMs`, which also accumulates the duration of the retried step (`spentMs += Date.now() - retryStarted`). The field is documented as the time the resolver waited. | A step that waited 60 ms and then ran for 4 s reports `resolved: { by: 'click_no_effect', attempt: 1, waitedMs: 4060 }`. Reports and the batch say "waited 4 s" for something that took 60 ms. | Keep two counters: one for the wait (reported) and one for the whole resolve (budget). | **fixed** `ad61a63` |
| A6-06 | medium | `src/actions/verify.ts:92`, `:101-104` | The recorder's `appears` evidence is sampled once, on the first observation (~40 ms after the action). A dialog opened after a request is therefore never seen, and `modal` probing stops for the rest of the observation window. | A click that opens "Select an account" after its API answers (300-1500 ms): the recorded step gets no `expect.appears`, so replay never waits for the dialog and the next step fails `TARGET_NOT_FOUND`. | Keep asking the engine for the current modal until one is seen; stop once it is. | **fixed** `7d2c5fe` |
| A6-07 | medium | `bridge-server/workflows.js:1148-1163` | Promotion uses lifetime counts: `blockers[id].seen / min(10, runs)`. `seen` is never trimmed, so a blocker that hit 6 of the first 10 runs stays promoted forever, however many runs miss it. The design says "≥ 60 % of the **last 10** runs", and "demote a useless resolver / report hints" assumes statistics that move with the site. | A site is fixed and a step stops being blocked by `api_pending`; every later run still pre-waits for it, paying the learned budget before acting, with a hint claiming it is "often blocked". | **Owner decision: option (a).** The profile keeps a bounded ring of the last 10 runs' blocker ids (ids and nulls, no values) and promotion counts only those; a blocker that drops out of the ring is no longer pre-waited. A profile written before the ring loads as empty ring history (durations still used, promotion restarts after three runs); the saved workflow is never touched. Docs updated; tests: promotion, demotion after the site is fixed, both old profile shapes. | **fixed** `2c0d3cd` |
| A6-08 | medium | `bridge-server/workflows.js:713-724`, `bridge-server/resolvers.js:58-65` | `expectation_unmet` is an "after the step produced nothing" blocker, but it is promoted like any other: a pre-wait for the step's recorded expectation runs **before** the step. Any blocker whose `cleared > 0` can be promoted. | A `field_fill` with an `expect` that sometimes resolves: after 10 runs it is promoted, so every later run first waits up to the learned budget for a dialog that can only appear *after* the fill — the run gets slower and the hint is misleading. | Mark resolvers that describe an *effect* as non-promotable and skip them in promotion. | **fixed** `ad61a63` |
| A6-09 | medium | `bridge-server/background-runs.js:34-44`, `pro/index.js:206-213` | Re-run failed resumes from a recorded checkpoint without checking that the page is still where that step expects; and the "navigation anchor" only counts `browser_navigate` steps, so a page change caused by a click is invisible to it. The design says the resume happens "when the page still matches the last checkpoint's expectation". | A set fails at step 6; the person (or a timeout) leaves the tab on another page with a look-alike button; **Re-run failed** starts at step 6 on the wrong page and the first thing it does is a real click. | **Owner decision: option (a).** A resume at the failed step is used only after a bounded `wait_for_state { actionable: <the step's target> }` through the normal `executeTool` path (values substituted per set, budget `RESUME_PROBE_MS` 3 s in `limits.ts`/`limits.js`, mirrored). A probe that does not hold starts the set at the navigation anchor; with no anchor the set fails `RESUME_UNVERIFIED` and nothing runs. The Pro bulk loop the agent path, the side panel and the CLI share does the probing, so all three are covered. Tests: probe passes → failed step, probe fails → anchor, no anchor → clear error and no click, plus two real-Chromium cases. | **fixed** `f01febc` |
| A6-10 | low | `bridge-server/workflows.js:389-394`, `:1358-1360`, `bridge-server/resolvers.js:137-143` | `expect.settleMs` is recorded, validated and documented, but nothing reads it at replay: `waitForRecordedExpectation` uses only `appears` and `request`. | A step recorded with only `settleMs` gets no expectation check at all (the recorder writes `expect` and replay silently ignores it), so the "learned pace" promised in the design never happens. | **Owner decision: option (a).** `expectBudgetMs` (in `resolvers.js`) makes the recorded settle the default budget of the expectation wait — `maxWaitMs` first, then `settleMs`, then the 5 s default — clamped to `SETTLE_QUIET_MS`/`MAX_WAIT_MS`. It is the budget of a bounded poll that ends when the evidence appears, never a pause. An expectation with only `settleMs` has no condition; that is documented in `docs/WORKFLOWS.md` §4.7 and pinned by a test. | **fixed** `2c0d3cd` |
| A6-11 | low | `src/actions/network.ts:27-31`, `:51-53`, `:183-190` | `tab.recent` (one entry per `type url`) and `tab.polling` grow for the lifetime of a document and are only cleared on a document change. A long-lived SPA that requests `/item/<id>` adds a key per id. | A tab left open for hours on an SPA accumulates keys and arrays without bound in the service worker. | Cap the map (e.g. 200 keys) and evict the oldest key, together with its `polling` entry. | **fixed** `7d2c5fe` |
| A6-12 | low | `docs/ADR/ADR-007-waiting-and-timeouts.md:155` | The 0.6.0 revision says "No engine version change: the page engine is untouched", but the same release changes `src/engine/changes.ts` and bumps `ENGINE_VERSION` from 14 to 15 (`src/engine/page-engine.ts:47`) for the recorder's modal. `docs/STATUS.md` §2a-1 states it correctly. | A reader auditing engine/pickle compatibility is told the wrong thing by the ADR that is supposed to be authoritative. | Correct the sentence: the wait kinds themselves are service-worker side; the engine changed once (version 15) to report an open modal to the recorder. | **fixed** `6787c63` |
| A6-13 | low | `docs/STATUS.md:163-193` | The defect log has D-20…D-46 but no D-37 row, although D-37 is this release's defect and §2a-1 describes its fix. Every other shipped defect (D-34, D-35, D-36, D-38…) has a row. | The living status document cannot answer "what was D-37 and is it fixed?" a release later. | Add a D-37 row: symptom, root cause, fix, fixtures/tests. | **fixed** `6787c63` |
| A6-14 | low | `docs/ROADMAP_1.0.md:40` | The "Status of things already promised" table still says the resolver engine, step profile, step expectations and resume at the failed step are **"Designed, not built"**, while line 30 of the same file says Implemented. | Two contradictory statuses for the release in the locked roadmap. | Update the row to Implemented, pointing at the audit and the scope doc. | **fixed** `6787c63` |
| A6-15 | low | `src/actions/devlog.ts:258-267`, `docs/TOOL_CONTRACT.md:23` | `readNetwork` now drops injected/streaming requests (`isInjectedOrStreaming`) for every caller, which changes the existing `page_network` tool's output; the contract row still says it lists the tab's requests. (The internal `findRequests` keeps them, so the two views differ.) | An agent debugging a websocket or a Kaspersky long-poll with `page_network` no longer sees it and cannot tell why. | Document the exclusion in the `page_network` contract row (debugging websockets is not what the table is for), or pass a flag. Documenting is the smaller change. | **fixed** `6787c63` (documented) |
| A6-16 | low | `src/actions/devlog.ts:319-323`, `src/actions/browser-actions.ts:317-322` | `findRequests` matches every logged request, including telemetry and injected/streaming ones that `networkState` deliberately ignores; and `doClick`'s `requestStarted` takes `slice(-limit)` = the *newest* matching request, not the first the click started. | A click that starts `GET /api/a` and then `POST /api/b` records `/api/b`; a `requestDone` wait can be satisfied by an injected long-poll whose path happens to contain the fragment. | No change proposed: it names a request the click really started, and a recorded fragment is a page path. Recorded here so the asymmetry is a decision, not an accident. | **won't fix** (documented) |
| A6-17 | nit | `bridge-server/workflows.js:777`, `bridge-server/limits.js:66-70` | `MAX_INPLACE_CLICK_RETRIES` is unreachable as a distinct cap: the loop already stops at `MAX_RESOLVER_ATTEMPTS` (2) and the click check is `resolver.attempts >= 2`. Both are 2 today, so nothing breaks. | Raising `MAX_RESOLVER_ATTEMPTS` later would silently cap clicks at 2 and other steps higher — which is the intent — but the constant reads as if it were enforced independently. | Leave as is; it is the documented bound and the test that pins it would be clearer as "attempts". | **won't fix** (nit) |
| A6-18 | low | `src/actions/network.ts:183-190` | `started` (the counter behind `requestsStarted`, and so behind the in-place click rule) is not incremented for a request that is classified as polling. | A "Refresh" control whose only request is the same URL the page already polls: `requestsStarted === 0` and `noObservableChange` can both hold, so the reversible click is repeated once under `click_no_effect` although it started a request. | No change proposed: attributing an individual request to a click that duplicates a background poll is not separable from the page's own traffic, and the repeated request is one the page already sends continuously. | **won't fix** (documented) |
| A6-19 | medium | `tests/e2e/`, `docs/NEXT_RELEASE_SCOPE_0.5.md:342` | The design's validation rule is "Each resolver ships with an E2E fixture that fails without it and passes with it. No fixture, no merge." `click_no_effect`, `target_not_ready`, `api_pending` and `requestDone` have one; `target_late` and `still_rendering` have none, and `spinner-overlay.html` / `slow-row.html` from the design's test list do not exist. | A regression in `target_late` (e.g. its `pendingRequests` evidence) or in `still_rendering` is invisible to the suite; only the table test in `tests/resolvers.test.mjs` covers the classification. | **Owner decision: unit coverage for `still_rendering`; no E2E case.** `tests/resolvers.test.mjs` now pins its classification and why it is unreachable in practice: the only failure a click can have here is `TIMEOUT`, and `mayRetryInPlace` refuses to repeat such a click by design (AU-08) — a wait step or a plain fill with the same evidence *is* repeated, so the resolver is not dead code. An E2E fixture could only assert the same classification through a browser, at the cost of a spinner page. `target_late` keeps its fixture and case (`fceb642`). | **fixed** `2c0d3cd` |
| A6-20 | nit | `scripts/lint.mjs` | The design asks to "extend lint INV for `bridge-server/resolvers.js`" (no `setTimeout` used as a sleep). Not done. `resolvers.js` has no timers at all, so the property holds; it is just not enforced. | A future resolver entry could add a sleep and no check would notice. | Add the invariant when lint next changes. | **won't fix** (nit, property holds today) |

## Plan vs implementation

Item by item against `docs/NEXT_RELEASE_SCOPE_0.6.md` (branches 0-6), §3 of the 0.5 scope and ADR-012.

| Planned | Implemented as specified? | Notes |
|---|---|---|
| 1 `feature/wait-kinds`: `networkQuiet`, `requestDone { method?, pathContains }`, `indicatorGone`, `actionable` (visible + enabled + not covered + stable, with `notReady`), devlog query over finished and in-flight, `networkState.startedTotal`, recurring-poll and analytics filtering, `STALL_MS` | **Yes**, with two deviations | All four kinds exist, AND-combined, bounded, with `notReady`; `findRequests` covers finished + in-flight; polling is learned per tab after 3 starts; telemetry hosts are pinned in `request-filter.ts`. Deviation 1 (fixed, A6-02): `STALL_MS` also fired while a request was in flight. Deviation 2: `networkState.startedTotal` was implemented as `started` (name only; docs say `started`). |
| 2 `feature/resolver-registry`: ordered pure registry, safety classes, budget chain, forbidden-code guards, `MAX_STEP_RESOLVE_MS`/`MAX_RESOLVER_ATTEMPTS`/`MAX_INPLACE_CLICK_RETRIES`, table tests | **Yes** (20 tests) | Order, budget chain (default → learned p95 × 1.5 → patience → cap → floor/ceiling), forbidden codes, `mayRetryInPlace` and `expectBudgetMs` are all pinned. Code-class anchoring was missing (fixed, A6-04); the lint invariant is still not enforced (A6-20). |
| 3 `feature/in-place-retry`: runner between the existing retry loop and group recovery, waits as real `wait_for_state`, click retry only for reversible/no-effect/no-request, `resolved`/`blocker` in records, reports, panel, session log | **Yes** | The resolver loop runs after the existing retry loop and before `planRecovery`, exactly as the scope says. `resolved`/`blocker` are on the step record, the summary, Pro reports and the batch (`resolvedSteps`). A consequential step, an approval-needed step and a sensitive fill are never retried (two independent guards: `unsafe` in the runner and `CONSEQUENTIAL_RISKS` in the registry). `waitedMs` was measured wrongly (fixed, A6-05). |
| 4 `feature/step-profile`: value-free profile, learned budgets (p95 × 1.5, ≥ 3 runs), promotion to a pre-wait, demotion, `patience`/`maxWaitMs`, report hints only | **Yes**, after the owner's decision | Budgets, validation, hints and demotion match. Promotion now counts the last 10 runs from a bounded ring of their blocker ids, so a fixed site is not pre-waited (A6-07, fixed); an effect-resolver is never promoted (A6-08, fixed). "Report hints, never silent changes" holds: the saved workflow is untouched. |
| 5 `feature/step-expectations`: recorder saves `expect { appears?, request?, settleMs? }` (ids templated, no values); replay verifies it and the resolver waits for exactly that | **Yes**, after the owner's decision | Saving, validation (no refs, no values, bounded), the replay check and the `POSTCONDITION_NOT_MET`/`expectationMet: false` outcome all work. Fixed by this audit: the templated path could not be matched back (A6-01) and the dialog capture was under-sampled (A6-06). The recorded settle now budgets the expectation wait (A6-10, fixed). |
| 6 `feature/resume-failed-step`: checkpoint per set; resume at the failed step when the page still matches, else at the nearest navigation anchor, never step 1 unless it is the anchor | **Yes**, after the owner's decision | The checkpoint is computed in the Pro set record; `resumePlan` implements "failed step, else anchor, else 0" with the probe's target, used by `rerunFailed`, the side panel and the CLI through the shared bulk loop. The "page still matches" check is the `wait_for_state { actionable }` probe, and with no anchor the set fails `RESUME_UNVERIFIED` (A6-09, fixed). Click-caused navigation is still not an anchor of its own (option (b) not taken), which the probe stands in for. |
| Guards: exact targeting, approvals and hand-off, Stop, loopback-only authenticated bridge, no `execute_js`, no values/page text/headers/bodies in logs or the profile, every wait and retry through `executeTool`, no fixed sleeps except group backoff and person-set pacing | **Yes** | Every resolver wait and the resume probe are `execute()` calls (`wait_for_state`); the profile holds numbers and blocker ids (`tests/workflows.test.mjs` asserts it); no new logging of values. The old fixed-pause loop still runs first, which the 0.6 scope explicitly allows ("between the existing retry loop and group recovery"). |
| Release criteria: `verify`, `build`, `test:e2e`, headed `demo` green; each resolver has a fixture; `release:check` passes; 0.6.0 in `package.json` and `src/manifest.json`; protocol 4; `check:chrome` extended with a replay case | **Mostly** | `verify`, `release:check` (incl. build and package check) and the E2E suite pass; versions and protocol agree; four of six resolvers have an E2E fixture (`target_late` was added by this audit), and `still_rendering` is covered by table tests only, by the owner's decision (A6-19). Not met: `npm run check:chrome` has **no** added replay case and the headed `npm run demo` was not run in this audit — both need the owner's real Chrome. |
| "Live calls do not auto-recover" (decision 3) | **Yes** | No live-call path calls the registry; `executeTool` for a live call is unchanged. |

## Parked, confirmed

Everything below is explicitly out of 0.6.0 in the scope documents and was **not** implemented. Confirmed, not
findings:

- **K-1…K-6** real-Chrome items from 0.5.5 (upload approval visibility, a file the person picks, a download re-test,
  wider Comment screenshots, a calmer side panel) — still parked in `docs/STATUS.md` §2b and the roadmap.
- **0.6.1 items**: `workflow_export` to a Playwright test, the allowed/blocked sites list, recordings that survive an
  extension reload. Not present, as decided.
- **Live-call auto-recovery** (running the resolvers inside `element_click` / `field_fill`) — decision 3 keeps it out
  until the hit/cleared rates are proven. Confirmed absent.
- **Visual / AI fallback** for a failed step — §3 says it needs its own ADR; absent.
- **Step profiles per site** (origin + path template) and the engine-wide metrics counters — §3 marks them later;
  absent.
- `SITE_ERROR` / lost-context **group** recovery — unchanged from 0.4.0 and reused through the registry as designed.

## Fixes, in commit order

| Commit | What |
|---|---|
| `e415a95` | This report |
| `6a2b2ed` | `requestPathMatches`: the recorder's `*` is a wildcard again (A6-01) |
| `1cdc90a` | A wait keeps running while the page is still working (A6-02) |
| `ad61a63` | Runner + registry: failure summary, `waitedMs`, transient codes, no effect pre-wait (A6-03/04/05/08) |
| `7d2c5fe` | Dialog recorded when it opens after the action; polling memory capped (A6-06, A6-11) |
| `fceb642` | `slow-row.html` + the `target_late` E2E case (A6-19) |
| `a7996f1` | E2E follow-ups: a response the page reads, and poll for the page's handler after `requestDone` |
| `6787c63` | Docs: D-37 row, ADR correction, contract wording, roadmap/status/counts (A6-12…15) |
| `f2af8b9` | Statuses, fix log and verification results |

## Owner decisions on the open findings (2026-10-30)

| Commit | What |
|---|---|
| `2c0d3cd` | Step profile: promotion from a ring of the last ten runs; the recorded settle budgets the expectation wait; `still_rendering` pinned in the table tests (A6-07, A6-10, A6-19) |
| `f01febc` | Resume: probe the failed step's target before starting there, else the navigation anchor, else `RESUME_UNVERIFIED` (A6-09) |
| (the docs commit — the last commit that touched this file) | Docs: `docs/WORKFLOWS.md` (§1a, §4.7, §5a, §5b, §6, §7), `docs/TOOL_CONTRACT.md` (`RESUME_UNVERIFIED`, `workflow_run`), `docs/STATUS.md`, `CHANGELOG.md`, `docs/ROADMAP_1.0.md`, `docs/TESTING.md`, `docs/NEXT_RELEASE_SCOPE_0.6.md`, `AGENTS.md`, `docs/SECURITY.md`, and this report |

**A6-07 (option a).** `bridge-server/workflows.js` keeps a bounded ring `blockerRuns` (last 10 runs, blocker id or
`null`, no values) beside the lifetime counts. `profile()` computes promotion as `recent / ring.length >= 0.6` with
`ring.length >= 3`, so a blocker that stops happening is demoted by construction; the lifetime counts remain for the
"never cleared" demotion and the hints. `profileOf()` reads a profile without the ring (0.6.0 before this change, or
the 0.5.x array-only shape) as empty ring history — no error, no loss of the workflow, durations still used.
`writeProfile()` bounds the ring at 10. Tests: promotion, demotion after the site is fixed (hint and pre-wait gone),
old-format and oldest-format profiles, and the file shape (ids only, bounded).

**A6-09 (option a).** `bridge-server/background-runs.js` gains `navigationAnchor`, `resumePlan(wf, run)` (the failed
step, its own target, the anchor) and `probeResume({ wf, plan, params, execute, allowedOrigins })`: a real
`wait_for_state { actionable }` with the set's values substituted, through `execute` (so `executeTool` and its
policy), budget `LIMITS.RESUME_PROBE_MS`. `pro/index.js`'s `runBulk` — the loop the agent path, the side panel and
the CLI share — awaits a new `resumeStart` callback per set before calling `runOnce(params, startAt)`; both callers
(`bridge-server/mcp-server.js`, `bridge-server/panel.js`) pass `probeResume`. A failed probe with an anchor starts the
set there; without one the set fails `RESUME_UNVERIFIED` (new taxonomy row) and nothing is sent. Resume plans replace
the bare numbers in `failedSets` and the panel's `resumeByIndex`; a refused set is a normal per-set failure, so the
batch continues. Tests: plan shape, probe passes → failed step (with the substituted target and the limit), probe
fails → anchor, no anchor → clear error and only a check sent, plus two real-Chromium cases (page moved → anchor;
no anchor → nothing clicked).

**A6-10 (option a).** `expectBudgetMs(expect, maxWaitMs)` in `bridge-server/resolvers.js`: `maxWaitMs`, else
`expect.settleMs`, else `LIMITS.DEFAULT_EXPECT_TIMEOUT_MS`, clamped to `SETTLE_QUIET_MS…MAX_WAIT_MS`. The runner uses
it for the recorded-expectation wait. A settle-only expectation has no condition to wait for; that is documented in
`docs/WORKFLOWS.md` §4.7 and pinned by a test. Tests: default, recorded settle, `maxWaitMs` wins, the floor, the
ceiling, and the settle-only case (no wait, no pause).

**A6-19 (unit coverage).** `tests/resolvers.test.mjs` pins that `still_rendering` classifies `TIMEOUT` with a busy
indicator, that `mayRetryInPlace` refuses a click for it (AU-08 — a click that timed out may already have run), and
that a wait step or a plain fill with the same evidence is retried, so the resolver is reachable. No E2E case, by the
owner's decision: the only reachable click failure is `TIMEOUT`, and the rule that refuses to repeat it is exactly
what an E2E case would prove, at the cost of a spinner page.

## Verification results

Run on `fix/0.6.0-audit`, Windows, Node 24.14.1, npm 11.11.0. "Before" is `156c55b` (the release commit); "after the
fixes" is `f2af8b9`; "after the decisions" is `2c0d3cd` + `f01febc` plus the docs commit, with A6-07/09/10/19
implemented.

| Command | Before the fixes | After the fixes | After the owner's decisions |
|---|---|---|---|
| `npm ci` | exit 0 | — (same install) | — (same install) |
| `npm run verify` (lint + typecheck + unit) | **PASS** — `[lint] syntax-checked 44 file(s)` · `[lint] PASS` · `tsc --noEmit` clean · **288 tests, 288 pass, 0 fail** (32.6 s) | **PASS** — lint PASS · typecheck clean · **292 tests, 292 pass, 0 fail, 0 skipped** (32.9 s) | **PASS** — `[lint] syntax-checked 44 file(s)` · `[lint] PASS` · `tsc --noEmit` clean · **301 tests, 301 pass, 0 fail, 0 cancelled, 0 skipped** |
| `npm run release:check` | **PASS** — `version 0.6.0 (package.json, src/manifest.json)`, `bridge protocol 4`, package tests 3/3, `PASS — 0.6.0 (protocol 4) is ready to tag` | **PASS** — same, on 292/292 and 3/3 | **PASS** — `version 0.6.0`, `bridge protocol 4`, 301/301 unit, package tests **3/3**, `build (webpack + side-panel CSS + extension/)` compiled, `PASS — 0.6.0 (protocol 4) is ready to tag` |
| `npm run build` | **PASS** — webpack compiled (background 93.1 KiB, engine 65.2, sidepanel 25.5), CSS built, `extension/ ready — BrowserZap v0.6.0` | **PASS** | **PASS** — run standalone and again inside `release:check`: webpack compiled, CSS built, `extension/ ready — BrowserZap v0.6.0` |
| `npm run test:e2e` | **PASS** — the suite exited 0 (15.5 min); 139 cases by count. The shell capture of that run came back empty | **PASS** — **141 tests, 141 pass, 0 fail** (948 s, 20 files) | **PASS** — `npm run test:e2e` exited 0; the background shell again captured nothing, so the same 20 files were run with the script's own flags (`node --test --test-concurrency=1`) in five groups, each green: **15 + 20 + 54 + 34 + 20 = 143 tests, 143 pass, 0 fail** (~920 s in total) |

The +4 unit tests were the wildcard matcher (`A6-01`), the transient-code table and the no-promotion rule (`A6-04`,
`A6-08`), plus one new runner case and one assertion set (`A6-03`, `A6-05`, `A6-08`). The +2 E2E cases were
`target_late` (`slow-row.html`) and `networkQuiet` over one slow request.

The decisions add +9 unit tests (**301** in total): the last-ten-runs promotion, demotion after the site is fixed, a
profile with no ring and the 0.5.x array-only profile (`A6-07`, 2 tests); the expectation budget helper and the
runner's use of it, including `maxWaitMs`, the floor and a settle-only expectation (`A6-10`, 2 tests); `still_rendering`'s
classification and the click refusal (`A6-19`, 1 test); and the resume plan, the probe's three outcomes, the agent path
falling back to the anchor and the no-anchor refusal (`A6-09`, 4 tests). The +2 E2E cases (**143** in total) are the two
resume-probe cases in `unattended.e2e.mjs` (the page moved → the navigation anchor runs; no anchor → nothing clicked).

Claimed counts were accurate: the roadmap said 288 unit / 139 E2E and the run gave exactly that (`tests/*.test.mjs`
totalled 288; `tests/e2e/` held 139 cases in 20 files), `tests/resolvers.test.mjs` had 16, and the `+4`/`+4`/`+2`
runner claims matched the cases present. The counts have been moved to 292 / 141 and then to **301 / 143** here and in
`docs/TESTING.md`, `docs/ROADMAP_1.0.md` and `docs/NEXT_RELEASE_SCOPE_0.6.md`; `tests/resolvers.test.mjs` is 20 and
`tests/e2e/unattended.e2e.mjs` is 4.

No fixed sleeps were added by the release in production code; the only `setTimeout` waits are the deliberate
pre-existing ones (`pause()` for group backoff and person-set pacing) and test helpers. No `TODO`/`FIXME` was left in
the 0.6.0 code and no debug logging was added (`console.log` in `service-worker.ts` is the pre-existing startup line).
The resume probe is a `wait_for_state` poll bounded by `RESUME_PROBE_MS`, not a pause, and it is the only new wait.

**Notes from fixing** (things the suite taught us, recorded so they are not rediscovered):

- `disabled-until-api.html` never reads its response body, so Chrome never reports that request as finished and
  `networkQuiet` can never see it go quiet. The slow-request case therefore uses `slow-row.html`, whose JSON fetch the
  page reads. The fixture behaviour is correct (the page only needs the answer); it just cannot prove a *finished*
  request.
- After a `requestDone` wait, the page's own handler runs a moment later (`Network.responseReceived` is the answer, the
  body and the page's `.then()` follow). Two E2E cases read the page once and raced; they now poll it (bounded, no
  sleep).
- `slow-row.html` originally wrote its status twice (`loading` → `ready` → `picked N`), and the change tracker treats a
  node that keeps writing itself as self-updating (AU-10), so the click reported `noObservableChange`. The fixture now
  writes only on the click.
- The resume probe must use the target with the set's values substituted (`{{account}}` is not a page string). It does,
  through the same `substitute` the runner uses, which is why the unit test asserts on `{ actionable: { text: 'AA-1' } }`.
- A probe failure costs its budget (3 s) per set on a page that moved; that is the price of not clicking blind, and it
  is visible in the two new E2E cases (~9 s and ~6 s for a single-set re-run).
- `npm run test:e2e` run from a background shell captures no output on this machine (both the tool log and the
  redirected file come back empty although the exit code is 0). The five-group run above is how the counts were taken;
  run it in the foreground, or per file, when the numbers matter.

**Not run here (needs the owner's machine):** `npm run demo` (the headed 14-step walkthrough) and `npm run check:chrome`
(the owner's real Chrome). 0.6.0's release criteria require a headed pass and a real-Chrome replay case; the
`check:chrome` script has still not been extended with one (see the plan table above). A headed look at the resume probe
on a real site (a batch stopped half-way, then **Re-run failed** after navigating away) is the natural first item for
that pass: in a real Chrome a probe that cannot find its target waits its full 3 s before the anchor runs.

## Review follow-up (2026-10-30)

| ID | Severity | File | What was wrong | Status |
|---|---|---|---|---|
| A6-21 | medium | `bridge-server/background-runs.js` (`probeResume`) | The A6-09 probe ran only when the failed step had a `target`. `browser_press_key` takes an optional target, so a failed bare key press (Enter) was resumed in place with no check of the page. | **Fixed**: a step with no target to probe goes to the navigation anchor, or fails `RESUME_UNVERIFIED`; read-only steps (`wait_for_state`, `page_inspect`, `screenshot_capture`, `page_console`, `page_network`) still resume where they failed. Unit test in `tests/background-runs.test.mjs` (302 unit tests). |
