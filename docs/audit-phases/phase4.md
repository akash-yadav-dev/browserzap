# Phase 4: test suite speed and consolidation
NOT yet verified in detail by the coordinator. Checked so far: line counts match the report (23,849 test lines), E2E runs with --test-concurrency=1, 9 perf-wave E2E files and 10 perf-wave/phase unit files exist. Claimed savings (43% lines, 80% time) are estimates, not targets.
1. First record the list of test names and the timing (artifacts/e2e-timings.json) as the baseline.
2. Cheapest wins first: shared harness sleeps, shared stacks per file, mock timers, trimming repeated loops.
3. Merge perf-wave and phase files into their domain suites, one domain at a time. Keep an old-name -> new-name table; every dropped assertion needs a named surviving equivalent. Never drop D-20..D-46, AU, SEC or INV regressions.
4. RAM-aware parallelism only after the suite is shown stable at 2 workers; keep 1 on small machines (a past run was stopped for low memory).
Gate: full `npm run test:e2e` plus the mapping table in PROGRESS.md.

## Split (smaller rounds, each: implementer, reviewer, local commit)
- **4a, baseline and cheap wins:** record test names and timings (unit and E2E per file) as the baseline in PROGRESS.md; then shared harness sleeps, mock timers in unit tests, repeated loops, stacks started more often than needed. No file merges.
- **4b, merge perf-wave and phase files into domain suites,** one domain at a time, with the old-name -> new-name table. Never drop D-20..D-46, AU, SEC or INV regressions.
- **4c, parallelism:** only after the suite is shown stable at 2 workers; keep 1 on small machines. Gate: full `npm run test:e2e`.
