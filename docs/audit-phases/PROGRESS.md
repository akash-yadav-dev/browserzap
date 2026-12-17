# Audit work: progress and how to resume

Source: docs/reports/browserzap-architecture-and-optimization-audit.html. Branch: `feature/perf-wave2` (only this one; no push).
Checkpoint before the work: commit "chore: checkpoint before the audit work". Baseline there: lint and typecheck clean, 679/679 unit tests, 122 s.

## Process (owner's rule)
Per phase: one Sonnet implementer with rules.md + phaseN.md, then one Sonnet reviewer that questions the approach and tries to break it, then fixes, then one local commit after the green light. Never two subagents at once.

## To resume
1. `git status` and `git diff`: uncommitted changes belong to the phase marked "in progress" below.
2. Compare them with the item log, finish what is missing, run the gate in rules.md.
3. Review, commit, update this table, start the next phase.

| Phase | Scope | Claims verified | State |
|---|---|---|---|
| 1 | Critical approval bypasses, 30 s test hang, Re-run failed | yes | implementer in progress |
| 2 | Remaining security and reliability | yes (items marked "verify" are not) | not started |
| 3 | Performance and leaks | yes | not started |
| 4 | Test suite | partly | not started |
| 5 | Dead code, shared helpers | partly | not started |
| 6 | Split large files | no | not started |

## Phase 1 item log
(The implementer writes here after each item.)
