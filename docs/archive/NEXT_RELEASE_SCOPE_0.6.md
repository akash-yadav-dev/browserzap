# Next release (0.6.0) — resolver engine (D-37)

**Written:** 2026-10-30, after 0.5.5 shipped (tag `v0.5.5`). **Locked scope:** 0.6.0 is the resolver engine and
the real-Chrome verification it needs, as promised in [ROADMAP_1.0.md](../ROADMAP_1.0.md). The full design — blockers,
resolvers, condition hierarchy, wait budgets, in-place retry safety, step profile, step expectations and resume — is
§3 of [NEXT_RELEASE_SCOPE_0.5.md](NEXT_RELEASE_SCOPE_0.5.md); it is carried forward here unchanged except for the three
decisions below.

## Decisions (owner, 2026-10-30)

| # | Decision |
|---|---|
| 1 | **Resolver engine only.** 0.6.0 ships D-37 and its real-Chrome verification. The parked real-Chrome items (K-1…K-6) and the 0.6.1 items (Playwright export, site lists, recordings survive restarts) stay out. |
| 2 | **Full §3 in 0.6.0:** registry, wait kinds, in-place retry, step profile, step expectations, resume at the failed step. |
| 3 | **Replay only.** Live agent calls keep reporting the matched blocker (`likelyCause`) and `nextAction`. No automatic retry on a live call in 0.6.0; that follows once the hit and cleared rates are proven. |

## What exists today (verified 2026-10-30)

- No resolver code: `bridge-server/resolvers.js` does not exist and no resolver/in-place-retry/step-profile identifier
  appears in `bridge-server/` or `src/`.
- `wait_for_state` has four kinds (`urlContains`, `text`, `target`, `targetGone`) and hard-calls `observe`; there is no
  switch to extend and no network, spinner or actionable kind (`src/actions/browser-actions.ts:484-540`).
- Retries between steps are fixed pauses — `RETRY_DELAYS_MS = [2000, 5000]`, `DEFAULT_GROUP_RETRY_DELAYS_MS = [2000, 5000]`
  (`bridge-server/workflows.js:83,56`). Clicks are excluded from `RETRY_TOOLS` (`:81`), so a failed click is only ever
  recovered by replaying a group from an anchor (`planRecovery`, `:796-823`).
- Network detail exists but is not queryable: `src/actions/network.ts` keeps a private pending map with `startedAt` and
  exposes aggregates only (`networkState`, `:74-93`); `src/actions/devlog.ts` has method/status/timing but lists finished
  requests only and returns in-flight as a count (`:48-53`, `:266`).
- Actionability is three of four: visible, enabled and not-covered are checked (`src/engine/snapshot.ts:170-172`,
  `:202-211`); stable-for-two-frames is not, and disabled/covered/invisible share one code.
- `busyState()` exists (`src/engine/changes.ts:198-216`) but is called once by `diagnose()` and never used as a wait.
- Resume data is computed and discarded: `stoppedAt` is stored per set (`pro/index.js:192`) but `failedSets` reads only
  `r.ok` (`bridge-server/background-runs.js:127-143`), so every re-run starts at step 0 (`mcp-server.js:956`,
  `panel.js:221`).

## Branches

Each branch starts from the latest `main`, gets its own PR and full verification (docs/DEVELOPMENT_WORKFLOW.md).
**Status 2026-10-30:** all six implemented on a stacked local branch; `npm run verify` 301/301, the E2E suites green
(143 cases in total), the headed demo 14/14. Audited the same day ([AUDIT_0.6.0.md](AUDIT_0.6.0.md)): one blocker
(recorded request paths with a `*` never matched), two high findings and the mediums it could fix were fixed, and
two E2E cases were added (`target_late`, a slow request that must not be abandoned). The owner then decided the four
open findings: promotion from the last ten runs, a probe before resuming at the failed step, the recorded settle as
the expectation wait's budget, and unit coverage for `still_rendering` (two more E2E cases, for the resume probe).
`docs/STATUS.md` §2a-1 has the detail. The owner's real-Chrome pass is the remaining gate before a tag.

| Order | Branch | Content | Status |
|---|---|---|---|
| 0 | `docs/0.6-scope` | This document; the §3 pointer in the 0.5 doc; corrected test counts; roadmap and status progress | **Done** |
| 1 | `feature/wait-kinds` | `wait_for_state` kinds `networkQuiet`, `requestDone { method?, pathContains }`, `indicatorGone`, `actionable` (visible + enabled + not covered + stable for 2 frames, with a machine-readable `notReady` reason); a devlog query over finished and in-flight requests; `networkState.startedTotal`; recurring-poll and analytics filtering; `STALL_MS` | **Done** — `wait-kinds.e2e.mjs` 8 |
| 2 | `feature/resolver-registry` | Pure `bridge-server/resolvers.js`: ordered resolvers, safety classes, the budget chain, forbidden-code guards; `MAX_STEP_RESOLVE_MS`, `MAX_RESOLVER_ATTEMPTS`, `MAX_INPLACE_CLICK_RETRIES`; table-driven unit tests | **Done** — `resolvers.test.mjs` 18 (16 + 2 from the audit: transient codes, no promotion of an effect) |
| 3 | `feature/in-place-retry` | Runner wiring between the existing retry loop and group recovery; resolver waits run as `wait_for_state` through the normal tool path; in-place click retry only for a reversible click with no observable effect and no request started; `resolved`/`blocker` on the step record and in reports, the panel and the session log | **Done** — runner +4, `resolver.e2e.mjs` (6: +1 `target_late` from the audit) |
| 4 | `feature/step-profile` | Run history becomes a value-free step profile; learned budgets (`p95 × 1.5`, ≥ 3 runs); promotion to a pre-wait and demotion of a useless resolver; per-step `patience` and `maxWaitMs`; report hints only | **Done** — runner +4, value-free test |
| 5 | `feature/step-expectations` | The recorder saves `expect { appears?, request?, settleMs? }` per step (ids templated, no values); replay verifies it before calling the step done and the resolver waits for exactly that | **Done** — runner +2 and the recorder test, `resolver.e2e.mjs` +2 |
| 6 | `feature/resume-failed-step` | A checkpoint per set; **Re-run failed** resumes at the failed step when the page still matches, otherwise at the nearest navigation anchor — never step 1 unless that is the anchor | **Done** — `resumeAtFor` unit test, background-run and side-panel cases |

## Guards (unchanged)

Exact targeting; approvals and hand-off for sensitive steps; Stop; loopback-only authenticated bridge; no `execute_js`;
no values, page text, headers or bodies in logs or in the step profile. Every resolver wait and every retry goes through
`executeTool`, so extension policy applies. No fixed sleeps: every wait is a bounded `poll()` (ADR-007), and the only
`pause()` calls left are group backoff and person-set pacing.

## Release criteria

- `npm run verify`, `npm run build`, `npm run test:e2e` and the headed `npm run demo` green on every branch.
- Every resolver has a fixture that fails without it and passes with it; `submit-once.html`, `late-hydration.html` and
  `disabled-until-api.html` prove a side-effecting click is never repeated and a blocked step is retried in place.
- `npm run release:check` passes; version 0.6.0 in `package.json` and `src/manifest.json`; protocol stays 4.
- `npm run check:chrome` extended with one replay case, then a real-Chrome pass on a fixture site (slow data, an error
  page, a closing dialog) and one real site.
