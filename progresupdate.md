# BrowserZap handoff · 21 December 2026

**Ready for owner review.** All six audit phases are complete. Nothing is running. No phase 6 push, PR, tag, publication or deployment was made. Continue in `D:\projects\browserzap` on `feature/perf-wave2`. The temporary detached checkout was removed after its changes were verified.

## Start here tomorrow

1. Run `git status -sb` and `git log --oneline origin/feature/perf-wave2..HEAD`. The last known remote tip was `7473889`. Reuse this branch. The latest code commit is `c7b1516`, followed by this handoff.
2. Review `git diff 7473889..c7b1516` for phase 6 and `git diff main...HEAD` for the whole release. The fresh independent review covered the final worker split and panel test. Earlier rounds had their own reviews. See [audit progress](docs/audit-phases/PROGRESS.md) and [worker state and startup](docs/audit-phases/phase6f-log.md).
3. Decide which follow-ups below belong in this release. Keep each behavior change separate, reproduce it first, add regression coverage and obtain a fresh review before committing.
4. After owner review and approval, push the existing branch and open a PR against main. Verify CI and follow the [development workflow](docs/DEVELOPMENT_WORKFLOW.md) and [release checklist](docs/RELEASE_CHECKLIST.md).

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

## Verification completed

- Release check passed at **0.9.2, protocol 4**. Lint, typecheck, 823/823 unit tests, production build and 4/4 package checks passed. The subsequent edit affected only the panel test and documentation.
- First combined browser run passed 367/368. Axe did not confirm Cancel contrast while the workflow list was scrolled past the run card. Two unchanged panel reruns passed. The test now brings the button into view and retains both assertions. Three updated panel runs passed 23/23 each. The full rerun passed **368/368 in 24m 55s**.
- Headed demo completed 14/14 steps. The password handoff used the side panel because the window was in the background. Review the local [demo record](artifacts/demo/demo.json) if needed.
- An independent reviewer with no prior conversation history found no blocking regression in the final two code changes. Static review covered startup order, state restoration, message sender checks, approval handling and panel assertions.

## Follow-ups to evaluate

- **Windows test isolation.** Legacy `--uninstall` can affect the actual Chrome and Edge registry entries even with a sandbox config directory. Both entries were restored during phase 6c. Honor `--no-registry` on that path and add isolated tests. Until fixed, use a sandbox config and a harmless `BROWSERZAP_REG_BIN` such as `node.exe` for test invocations. Never run setup or uninstall against the real installation for tests.
- **Batch completion.** Reproduce stdin closing during an unattended run. The session can end before the final notification is delivered. Test bounded notification delivery before shutdown.
- **Reliability.** Watch the intermittent F1 lazy-script timing check, background key presses and the active-run contrast check. Preserve the existing assertions. Consider extending lint INV-4 to the extracted bridge link.

## Before production

The changelog still labels 0.9.3 unreleased. The green 0.9.2 check does not certify a 0.9.3 package. Confirm the target version, align package, lockfile, extension and website metadata, finalize the changelog and complete [the store draft](docs/store/NEXT.md). Reconcile the [earlier release review](docs/releases/0.9.3-release-checklist.md) with the final diff.

Run the public release gate on the final candidate, the production-timer browser suite and the guided real-Chrome check per the checklist. Reserve about 25 minutes for a repeat of the standard browser suite on this machine. Production-timer and manual checks take additional time. Use the reviewed release commit for the store artifact. Follow the documented store publication, tag, npm and website sequence only after approval.
