# BrowserZap handoff · 22 December 2026

**Owner review pending.** Continue in `D:/projects/browserzap` on `feature/perf-wave2`. The temporary checkout is gone. No phase 6 or follow-up push, pull request, tag, publication or deployment has been made.

## Review the changes

1. Check `git status -sb` and `git log --oneline origin/feature/perf-wave2..HEAD`. The last known remote tip was `7473889`.
2. Review `git diff d747d31..HEAD` for the December 22 follow-ups, `git diff 7473889..c7b1516` for the splits and `git diff main...HEAD` for the whole release. See [audit progress](docs/audit-phases/PROGRESS.md) and [worker state and startup](docs/audit-phases/phase6f-log.md).
3. After owner approval, push the existing branch and open a PR against main. Follow the [development workflow](docs/DEVELOPMENT_WORKFLOW.md) and [release checklist](docs/RELEASE_CHECKLIST.md).

## Phase 6 commits

| Commit | Review focus |
|---|---|
| 069671b | Bridge profile routing |
| 4327f33 | Workflow schema, storage, runner, history and recording |
| 630da6d | Setup, CLI and host installation |
| 2e93d34 | MCP transport, bridge connection and tool handlers |
| e530f8f | Browser actions and policy checks |
| 8bf1e28 | Tool contract reference |
| 0247b31 | Worker state, message handling, handoffs and tab ownership |
| c7b1516 | Scroll Cancel run into view at the audit width before axe checks contrast |

## Verification on 21 December, before the follow-ups

- Release check passed at **0.9.2, protocol 4**. Lint, typecheck, 823/823 unit tests, production build and 4/4 package checks passed. The subsequent edit affected only the panel test and documentation.
- First combined browser run passed 367/368. Axe did not confirm Cancel contrast while the workflow list was scrolled past the run card. Two unchanged panel reruns passed. The test now brings the button into view and retains both assertions. Three updated panel runs passed 23/23 each. The full rerun passed **368/368 in 24m 55s**.
- Headed demo completed 14/14 steps. The password handoff used the side panel because the window was in the background. Review the local [demo record](artifacts/demo/demo.json) if needed.
- An independent reviewer with no prior conversation history found no blocking regression in the final two code changes. Static review covered startup order, state restoration, message sender checks, approval handling and panel assertions.

## Follow-ups on 22 December

- `95855f8` · Both uninstall spellings respect `--no-registry`. Setup and install test environments also stub the registry executable. Use a sandbox config and harmless registry runner for future testing.
- `3c11afe` · Closing stdin during a batch now waits for its bounded completion notice before ending the session.
- `9bfecb0` · Stop and handoff records stay until cleared or the session ends. A worker restart test uses 22 sessions.
- `5c05797` · Retain failed conditions for retry, report incomplete cleanup and keep a failed zoom reset available after debugger detach or a condition-only reset.
- Independent static review identified the control-state and reset defects. A second review of the fixes found the detach case and cleared all four changes after recheck. Each regression was reproduced before the corresponding fix.
- Verification at 0.9.2 metadata passed the release check (827 unit tests and four package checks), final typecheck, dependency audit and license scan.

- 72/72 targeted browser tests passed in 204 seconds across session tabs, debugging, unattended runs, the panel and responsive views. The runner reported 1.8 GB free. The 368-test run above predates these fixes.

## Before production

The changelog still labels 0.9.3 unreleased. The green 0.9.2 check does not certify a 0.9.3 package. Confirm the target version, align package, lockfile, extension and website metadata, finalize the changelog and review [the prepared store draft](docs/store/NEXT.md). Reconcile the [earlier release review](docs/releases/0.9.3-release-checklist.md) with the final diff.

Run the public release gate on the final candidate, the full browser suite with at least 3 GB free, the production-timer suite, the headed demo and the guided real-Chrome check per the checklist. Reserve about 25 minutes for a repeat of the standard browser suite on this machine. Production-timer and manual checks take additional time. Use the reviewed release commit for the store artifact. Follow the documented store publication, tag, npm and website sequence only after approval.
