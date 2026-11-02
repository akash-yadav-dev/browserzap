# ADR-012 — A resolver engine: wait for what the step is blocked on, retry that step

**Status:** Accepted (0.6.0, 2026-10-30) · **Scope:** workflow replay only in 0.6.0 · **Design:**
[NEXT_RELEASE_SCOPE_0.6.md](../archive/NEXT_RELEASE_SCOPE_0.6.md), §3 of the 0.5 scope

## Context

0.4.0 made replay wait on a condition (settle, `SITE_ERROR`) and recover by repeating a **group** of steps from an
anchor. The real bulk run showed why that is not enough: retries used fixed 2 s / 5 s pauses that knew nothing about
what was pending, a click was never retried in place, and a step had no record of what it was supposed to produce. On
a React admin app the first set failed because the app's API was not ready, and recovery went back to an earlier step
instead of retrying the one that was blocked.

## Decision

1. **Classify, then wait, then retry the same step.** `bridge-server/resolvers.js` is a pure, ordered registry. Given
   the failed envelope and the step, it returns the blocker (`api_pending`, `still_rendering`, `target_not_ready`,
   `target_late`, `click_no_effect`, `expectation_unmet`) or a pass-through to the existing group recovery
   (`site_error`, `context_lost`). More specific answers come first.
2. **Every wait is the normal tool path.** A resolver's condition is executed as `wait_for_state` with `actionable`,
   `indicatorGone`, `networkQuiet` or `requestDone` (ADR-007 revision). Extension policy, the origin allowlist and the
   contract all apply; there is no replay-only wait.
3. **In-place retry is bounded and narrow.** At most `MAX_RESOLVER_ATTEMPTS` (2) per step, at most
   `MAX_STEP_RESOLVE_MS` (45 s) of resolving, all inside `RUN_DEADLINE_MS`. A consequential step is never retried. A
   click or key press is retried only when the action provably did not run (`TARGET_NOT_FOUND`,
   `TARGET_NOT_INTERACTABLE`, `STALE_SNAPSHOT`) or under `click_no_effect`: reversible, `noObservableChange`, **and no
   request started** (`requestsStarted` evidence). A click that started a request is never repeated.
4. **A person, a policy or ambiguity is never auto-resolved.** `USER_CONFIRMATION_REQUIRED`, `USER_ACTION_REQUIRED`,
   `POLICY_BLOCKED` and `TARGET_AMBIGUOUS` never classify; the run stops exactly as before.
5. **Report what happened, value-free.** The step record carries `resolved { by, attempt, waitedMs }` or `blocker { by,
   attempt }`; the summary says "Resolved N step(s) in place"; Pro reports and the batch carry `resolvedSteps`.
   Blocker ids, counts and milliseconds only — no targets, page text, values, headers or bodies.
6. **Live calls do not auto-recover in 0.6.0.** They keep reporting the blocker (`likelyCause`) and a `nextAction`.
   The same resolvers can run live once the hit and cleared rates are proven on replay (owner decision 2026-10-30).
7. **Step expectations use the same waits.** The recorder stores `expect { appears, request, settleMs }` (method plus
   a path with id-looking segments replaced by `*`; no values, query strings or page text). Replay checks it as an
   ordinary `wait_for_state` before the step is done; unmet means `POSTCONDITION_NOT_MET` with `expectationMet: false`,
   and a click is never repeated for it.

## Consequences

- A replay that used to go back to step 1 now waits for the specific condition and retries the failed step, which is
  both faster and less likely to repeat a side effect.
- The registry can grow one entry at a time. Each new resolver needs a fixture that fails without it and passes with
  it, a table-test row in `tests/resolvers.test.mjs`, and a declared safety class and budget.
- The side panel shows a resolver's wait as its own row (it is a real tool call); the final step record is the one
  that matters.
- Learned budgets, step expectations and resume-at-failed-step build on this registry: a step profile learns a
  budget and a blocker to pre-wait for (never a silent change to the saved workflow), the recorder stores what a step
  produced, and **Re-run failed** resumes at the failed step when the page has not navigated since its last verified
  step, otherwise at the nearest navigation anchor.

## Tests

`tests/resolvers.test.mjs` (the registry, the forbidden codes, AU-08, budgets), `tests/workflows.test.mjs` (in-place
retry, no retry for a request-starting or consequential click, a blocker that never clears), `tests/e2e/resolver.e2e.mjs`
(a late handler, a button disabled until a slow API, a click that started a request), and
`tests/e2e/wait-kinds.e2e.mjs` for the conditions themselves.
