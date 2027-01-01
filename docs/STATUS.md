# BrowserZap status

[Documentation](README.md) · [Release history](../CHANGELOG.md) · [Open issues](https://github.com/akash-yadav-dev/browserzap/issues)

## Current development

### 0.9.4 internal release · 1 January 2027

The owner approved merging 0.9.4 into main for local trials only. The public version remains 0.9.3.
Keep 0.9.5 internal too. Decide later between 0.9.6 and 1.0.0 for the next public release.
Do not dispatch Release, tag, deploy the website or submit a store build for either internal version.
The [decision log and trial plan](releases/0.9.4-plan.md#handover-for-workflow-trials) covers approval behavior and open risks.
The 26e evidence below predates the version bump and the routine dependency updates in #124.
TypeScript stays at 5.9.3. #125 broke the test transpiler's ESNext access on all three CI platforms.
#126 broke website alias resolution. Test those migrations separately before adopting TypeScript 7.
On the 0.9.4 build with #124, release:check passed with 921 tests and the fast browser lane passed
190 cases in 12 files. The first run exposed a wall-clock race in the queue test. Commit 5b7ba6b
uses an explicit completion gate. License checks and the production dependency audit passed.
The website audit on PR #127 flagged Miniflare’s pinned ws 8.23.1. A scoped override selects
8.23.4. Remove it when the Wrangler dependency tree resolves a patched version unaided.
A fresh website install, audit, production build and all 28 page checks passed locally.
Local evidence is in artifacts/approval-094/verify27.log. The complete browser runs with both
timer configurations, headed walkthrough and real workflow trials remain public-release work.
Checkpoint refs, machine-specific logs and recovery bundles below are local only. The branch
history is sufficient to recover the source on another machine. The work log below is chronological.
The release of 0.9.3 on 28 December supersedes older submission notes.

- Step 18 resumed. Checked the worktree and diff, reviewed the corrected benchmark,
  passed 901/901 tests and built production and E2E. BrowserZap passed all five timed
  tasks 10/10 each including the preview checkbox with consent left unchecked.
  Medians in ms were navigate 245, read 38, click 708, form 1131 and late field 1543.
  Submit asked and the password fill handed off separately. These benchmark numbers precede step 19.
  No matched baseline or claim of a speedup. Logs in the Windows Temp folder bz18.vXp4LN.
- Step 20a resolved the individual report privacy finding. Earlier files remain unchanged.
- Step 19a implemented locally. The financial match for “top up” reproduced on
  the original engine. English help questions now use native details, corroborated
  accordion markup or same-document heading links. Ambiguous controls still ask
  when their words suggest a commitment. No localhost or bypass exception.
  The two new press tests failed first. The submitter override case exposed a
  missed POST. Review also led to stricter panel-state checks, form ownership on
  Enter, handling fields named method or elements, and risk checks for a same-name
  target before pressing. No new round trips. Press-safety passed 16/16, then the
  focused rerun with masked fields, stale target and choice coverage passed 4/4.
- Production Chromium 156, same fixture, 10 warm-ups then 200 target resolutions
  per build. Before and after medians 0.1 and 0.2 ms, p95 0.3 and 0.4 ms. Six
  actual credits FAQ clicks alternated with six neutral controls. All toggled
  without prompting. Credits FAQ range 202–598 ms, neutral 184–352 ms. Small
  local samples only. Step 19b checked the public markup. No live signed-in interaction was tested.
- Final lint, typecheck, 901/901 tests, both builds and the 14-step headed demo passed after the change. Independent re-review found no remaining blocker.
- Steps 19b and 19c completed the markup and prompt checks. The full browser run
  passed 401 of 403 tests across 36 files. Both affected files passed after test
  corrections, 6/6 and 13/13. This is a full run with targeted reruns.
- Step 21 completed locally. The release check passed lint, typecheck, 905 tests,
  production build and four package checks. Webpack warned about background.js
  at 283 KiB against 244 KiB. No tag or publish. Version metadata remains 0.9.3.
- Previous checkpoint refs/checkpoints/0.9.4/23c. The verified recovery bundle at artifacts/approval-094/worker23c.bundle requires base 81bcbe5. Keep publication paused. Avoid restoring 22a or 22b for use. The compiled engine at those steps had a broken layout read.
- Step 22. Release work paused. The incomplete step 21 baseline in artifacts/approval-094/production.log was superseded by production23.log.
- 22a · Chip removal skips irrelevant DOM reads. Three tests passed and 3,456 decisions matched step 21. Saved as refs/checkpoints/0.9.4/22a.
- 22b · Reused filtered panel data and row formatting. Corrected approval card and workflow type indentation. All 230 comparisons matched. The Node microbenchmark took 0.073 ms before and 0.019 ms after per 80 labels, medians of 11 rounds of 500 batches on this machine. This measures formatting only. Saved as refs/checkpoints/0.9.4/22b.
- 22c · The first bundled run passed six of eight targeted cases. The minified engine used the submit flag as the layout receiver. Pass the element directly. Inspected both rebuilt bundles and passed all three engine cases on rerun. The five panel cases passed in the first run. Compared 13,824 chip decisions with step 21 including both ancestor levels and nearby fields. All matched.
  Lint, types and 908 unit tests passed before the correction. Repeated lint, types and the five affected unit tests after it. Both builds succeeded. Production background.js remains 283 KiB with a size warning. Engine decreased 146 bytes and panel increased 334 bytes.
  Local Chromium E2E timings after one warm-up each, six clicks per label, rotating order, same accordion inside POST. Neutral 292–366 ms, credits 272–387 ms, deletion help 262–352 ms. Every click toggled, none submitted or prompted. These are full call times on a fixture, not live site results. See artifacts/approval-094/{verify22,verify22c,browser22,fix22,timing22}.log. Keep publication paused. Saved as refs/checkpoints/0.9.4/22c.
- 23a · Worker probe recorded 9 initial storage reads before and 7 after, preserving 33 listener registrations in order. A red bridge test showed the worker was reading the new status as the previous one. Pass both explicitly to restore disconnect cleanup. Give the E2E build 8 s for the 2 s poll plus handshake. Production stays at 30 s. The first test run in browser23.log identified the missing profile binding fixed in 23b. Saved as refs/checkpoints/0.9.4/23a.
- 23b · The first recovery run lost an idle tab when the agent returned before its extension. Preserve the acted-on profile in MCP memory and reserve it on reconnect. Verified both reconnect orders, tab expiry, no repeated input and the rebind guard. The old production baseline stopped during the mode popup. The harness now releases commands on detach, socket close or timeout. Seven targeted browser tests passed in recovery23.log. Build and regression results follow. Saved as refs/checkpoints/0.9.4/23b.
- 23c · Worker optimization and regression pass complete. Lint, type checking and 914 unit tests passed. Both builds preserved all 33 synchronous listener registrations in order. The production worker is 290,176 bytes, up 7 bytes, still above the 244 KiB advisory. Of 86 worker modules the largest groups were actions and background. No loading or bundler change.
  Production ran 36 files in 2,899 s. Of 402 executed tests 400 passed initially. The approval fixture failed its first navigation before the assertion on approval and now reports the navigation error. Tab took 5,657 ms against a 2,500 ms bound. Both files passed separately, 25/25, Tab 286 ms, no timeout changes. Neither initial failure was reproduced. The one short-timer-only console test passed on its own build. This covers all 403 with reruns.
  Local production timings after one warm-up per label, six clicks each in rotating order in the same POST form. Neutral 262–363 ms, ElevenLabs credits FAQ 270–485 ms, deletion help 296–423 ms. Every click toggled without approval or submission. No signed-in site was exercised. Evidence in artifacts/approval-094/{verify23b,build23,production23,rerun23,last23}.log. No release work authorized. Saved as refs/checkpoints/0.9.4/23c.
- Baseline refs/checkpoints/0.9.4/21. The backup in the main checkout is
  artifacts/backups/browserzap-0.9.4-20261229.bundle. It requires base 81bcbe5.
  Run git bundle verify on it. To inspect a recovered copy without overwriting work,
  fetch its ref to an unused recovery ref and use git archive to write a fresh zip.
- 24a · Fast-forwarded only the feature branch to c1ae276 and integrated the saved development changes with the released 0.9.3 records and npm repository metadata. The main checkout is unchanged. Three regression tests failed first. Full-load waits now skip DOM probes, fallback reads respect the remaining deadline and lifecycle events during the probe are considered immediately. Ordinary keys schedule the next check against the measured quiet period. No changes to payment or submit policy. Check build24.log and the verification logs under artifacts/approval-094.
- **Resume at refs/checkpoints/0.9.4/24b.** Recovery bundle artifacts/approval-094/development24.bundle requires c1ae276. This checkpoint includes the local code and tests. The production build for local testing is extension/ with the matching bridge-server/index.js. The metadata remains 0.9.3.
  Lint, type checking and 919 unit tests passed. Both builds kept 33 worker listeners in order. The production worker is 290,357 bytes, still over the webpack advisory. All 13 targeted Chromium checks passed on production timers, including both intermittent cases, Enter holds, FAQ controls and guarded commitments. Tab took 590 ms in the no-request fixture. The two historical failures did not recur. The earlier runs do not identify a unique cause. See artifacts/approval-094/{unit24,build24,browser24}.log.
  This was the build before the live test below. A full browser sweep on 24b remains outstanding.
- 24c · 31 December, local Chrome. Backed up the work profile's existing unpacked folder in artifacts/approval-094/chrome-before-24b. Verified 27 files against extension/ after copying the production build into the existing unpacked extension folder. The owner reloaded it. Only the work dev connection changed. The private store build, shared bridge service and installed npm package were left in place. Version metadata remains 0.9.3.
  All 919 unit checks passed. The feature checkout's MCP client used the existing bridge on loopback port 9334. In the work profile the local POST fixture toggled 12/12 times in 266–483 ms. Typing, Tab, Escape, details and a heading link worked. Continue, Delete account and Pay now required confirmation. No form submission. Evidence in artifacts/approval-094/{unit-live,live-work}.log.
  On the public ElevenLabs pricing page four FAQs (credits, payment methods, subscription changes and a neutral plan question) opened and closed without approval. First eight calls took 1,575–2,141 ms including 836–1,133 ms in navigation follow. Fetch/XHR POSTs were present. Later closes took up to 3,236 ms. With an explicit expected answer, three verified credits FAQ opens took 248, 206 and 219 ms. No account changes or live payment actions. No private account pages tested.
  Follow-up: investigate using confirmed expanded state and the linked panel as a completion signal for disclosures, while preserving checks for real navigation and writes. Do not ignore POST traffic globally. No further reload required for this build.
- 25a · Verified disclosure transitions. Eight focused browser checks passed across engine25.log and extra25.log in artifacts/approval-094. Both builds preserved worker listener order. Next verify production timers, full regression and work Chrome.
- 25b · Lint, typecheck, 919 unit and 39 production browser cases passed (unit25.log and production25.log). Backed up the work build under artifacts/approval-094/chrome-before-25, replaced background.js and engine.js only and verified all 27 files. Full E2E run in full25.log. Confirm reload before live checks.
- 25c · Work dev reconnected at 10:56 UTC, private store connection unchanged. Work Chrome local fixture passed 12 toggles, field, keyboard, link, details and three guarded controls with zero submissions (live25.log). Four public ElevenLabs pricing FAQs opened and closed without a prompt. First open hit 5000 ms settle (5836 ms total). Subsequent spaced opens took 1339–1615 ms with follow still active, spaced closes 582–662 ms for the first four. Immediate next input can still wait for the previous deadline. See eleven25.json. No evidence to relax panel identity, visibility or network checks. Further work should distinguish the failed eligibility check on opens with value-free diagnostics.
- 25d · All 409 E2E cases passed across 36 files in 1619.2 seconds with test timers (full25.log), in addition to the 39 targeted production-timer cases. Both builds warn about background.js size (285 KiB). No release. Recovery bundle artifacts/approval-094/disclosure25.bundle requires c1ae276. Chrome has 25a runtime, later checkpoints only record verification.
- 26a · Ten focused browser cases passed. Both builds and worker listener order checked. Review unit26.log, prod26.log and full26.log in artifacts/approval-094. Keep the original guard before subsequent input and the full quiet requirement.
- 26b · 26a passed 920 unit and 41 production cases. Verified work Chrome reconnected alone at 12:23. Live results in eleven26.json include pending requests, panel-not-ready after toggles and one early press that left the state unchanged. 26b checks state again within the original budget, reports unchanged state explicitly and reduces panel polling. Recheck final production, short timer and Chrome builds.
- 26c · Final production passed lint, types, 43 targeted tests and 920 units on rerun (first single-worker bridge file exited without an assertion). Work profile reloaded at 12:36 after backup chrome-before-26b. All 27 files matched. Twelve fixture toggles 274–369 ms, three approvals, zero submissions. Four public FAQ opens and closes worked without prompts. Six direct work MCP toggles added 6–19 ms outside extension, one initial click 6634 ms. Two consecutive clicks waited 633/573 ms on previous navigation. Some tool calls incurred 20–30 s beyond extension while a 30 s shell wait was active, not reproduced through direct MCP. Keep subsecond performance target open. See direct26.log, live26b.log, eleven26b.json, final26.log and unit26b.log. Recheck earlier 13 files and press-unseen after full26.log.
- 26d · The 413-test run produced one failure in press-unseen round 3 beneath Stop, reproduced in isolation. Preserve the full live interval before aiming at that point. Guard and measure only after waiting. Reject cancellation before dispatch. Production rerun of 30 presses passed. Check stop26.log, units26d.log and full26d.log before staging.
- 26e · 1 January 2027. Final 26d runtime passed lint, types, 921 unit checks, production Stop regression (30 presses) and 413 browser cases with E2E timers. The interrupted run passed 334. Two setup hooks timed out launching Chromium and loading the extension. Both files passed individually in the sequential retry (9 responsive, 70 scenarios). See artifacts/approval-094/{units26d,stop26,full26d,retry26d,live26d}.log. Backed up chrome-before-26d, verified 27 work files and tested after owner reload. All 16 counter clicks beneath Stop registered once, with one 616 ms glide. All 12 disclosure toggles passed, and three guarded actions asked with no submissions. No publication or metadata change. Performance target remains open as in 26c. Recovery bundle disclosure26.bundle requires c1ae276.
- Before release, run both browser timer configurations on the final build and finish the
  release checklist. Keep the published version unchanged until release approval.

### Approval implementation checkpoints

For historical recovery on the original machine, the local Git refs under refs/checkpoints/0.9.4 include untracked code and tests. Compare saved steps with git diff refs/checkpoints/0.9.4/19a refs/checkpoints/0.9.4/19b. Use git status -uall for live changes. Git diff against the live index alone will misreport untracked files as deleted. To recover a snapshot without overwriting work, use git archive on its ref into a fresh zip. The branch and index stay unchanged.

- 19a · Saved baseline 27dbcae. Checked the public pricing markup against the fixture. The React Aria heading and hidden group passed. A conflicting panel label failed the guarded test. Resume with 19b in src/engine/disclosure.ts and the two FAQ tests in tests/e2e/press-safety.e2e.mjs. Logs are in artifacts/approval-094.

- 19b · Confirmed the public ElevenLabs pricing page uses a heading button with a hidden group and matching aria-labelledby. Recreated this structure locally. Reject a conflicting or ambiguous label even beneath a heading. Both Chromium tests passed after the fix, independent review passed. Snapshot refs/checkpoints/0.9.4/19b. Next, share approval explanations across the panel and the page.

- 19c · Shared possible effects on the card and panel. No change to approval identity or permissions. Unit checks passed 5/5 and Chromium checks 2/2, including repeated requests and one approved submit. Independent review passed. Snapshot refs/checkpoints/0.9.4/19c.
- 19d · Started npm run test:e2e:per-file with output in artifacts/approval-094/full.log. A partial log is not a pass. Check its final summary before restarting. Next run npm run release:check and verify the final diff.

- 20a · Reproduced private details in saved run reports with a synthetic marker. Removed target names, free-form errors and screenshot paths from new individual reports, kept the live result intact, and retained known cause codes in the CLI. Older files are unchanged. The workflow tests passed 69/69 and independent review passed. Snapshot refs/checkpoints/0.9.4/20a. Next verify recording consent across MCP sessions and the report limit.

- 20b · Tested two concurrent MCP processes with separate homes. Defaults require both process opt-in and an explicit save choice. The 500-report limit prunes old runs and batches on either write path while preserving non-JSON files. Both tests passed. Review led to adding the batch write case, which passed. Existing workflow_delete still retains versions for restore. Do not automatically erase history on upgrade. Snapshot refs/checkpoints/0.9.4/20b.

- 20c · The real worker restart test passed twice, including after review improvements. A restart drops an unsaved panel draft. A late save is rejected and a fresh draft stays active. Documented this limitation. Persistent drafts would change what page details are retained. Keep restoration and permanent history deletion as separate follow-ups. The Comment mode pilot depends on the M1 registry in docs/design/FEATURE_MODULES.md. Its existing five tests passed, and the module migration stays separate from the approval change. Snapshot refs/checkpoints/0.9.4/20c.

- 20d · Updated README, unreleased changelog, store draft, privacy and test guide. Full suite through look-and-mode showed no failures. Preserve artifacts/approval-094/full.log. After it exits, copy artifacts/e2e-timings.json to artifacts/approval-094/full-timings.json before npm run release:check because both runners share the timings file.

- 19d.1 · Full run found an obsolete automatic replay expectation in reliability.e2e.mjs. The first picker click reached a 500 page, so 4/5 rows completed and one required attention. The revised test verifies the exact failed action and status, no automatic replay, four completed rows and a successful explicit retry. Independent review passed. Reran the entire file 6/6 (artifacts/approval-094/reliability.log). No production safety rule changed. The original failure remains recorded in full.log. Snapshot refs/checkpoints/0.9.4/19d1.

- 19d.2 · The tab recovery stress test timed out after navigation. Replaced the test's attempt to attach to a closing tab with a check from the surviving panel. Only an absent tab counts as closed. The new tab and navigation assertions are unchanged. Independent review passed. The stress file passed 13/13, tab recovery in 1.2 seconds. See artifacts/approval-094/stress-rerun.log, full.log and full-timings.json. Snapshot refs/checkpoints/0.9.4/19d2.

- 21 · Preserved full-timings.json before the package check. Matched both original failures to the two complete reruns with no skips or cancellations. See artifacts/approval-094/verification.json and release-check.log. The prior 0.9.3 version string in the build is intentional. Never follow the release script's generic suggestion to tag that version again.

### 0.9.4 work log · feature/release-0.9.4

- Owner update 2026-12-27 supersedes the release snapshot below. 0.9.3 is submitted for Google review.
  Keep version metadata, store submission, website and publishing untouched. Use this one worktree.
- Base source inspected at 81bcbe57. Windows policy blocks shell execution. Changes are uncommitted.
  Run npm run verify, affected browser suites and full release checks on a shell-enabled host before shipping.
- Step 1 · Cancellation. All seven runner dispatch sites share a guard. Four simulated V8 regression
  cases failed before and passed after. Review passed with one reporting concern during verification.
- Step 2 · Shared outcome verification after retry. Review caught stale evidence masking a no-effect
  click. Preserved the change check and recorded cancelled verification. Recheck passed on the patch.
  Four outcome simulations passed, including stale request and dialog. No live integration run yet.
- Step 3 · A press that may have acted blocks group replay. Require explicit zero requests for the
  no-effect exception. Review found cleanup could repeat or ignore denial. Now cleanup failures stop
  recovery and completed presses block another attempt. Recheck passed. Seven recovery scenarios passed
  in isolated V8, excluding disk report assertions. Revalidate changed expectations in Chromium.
- Step 4 · One active or stopped draft. Concurrent starts rejected and late replies scoped to the
  saved snapshot. Review caught stale panel commands. Added per-draft ids and rejection before mutations.
  Recheck passed. Simulated concurrent start, failed save and late reply passed. Added panel E2E cases,
  still unrun. Drafts remain in memory for the worker lifetime.
- Step 5 · Default logs omit target context and URL paths. Batch files omit labels and free-form
  diagnostics. Simulated serialization passed, reviewer accepted after checking updated expectations.
  Existing reports are unchanged. Pending consent and retention settings need separate work.
- Step 6 · Indexed tap checks. Exhaustive differential fixtures passed. Median of five V8 samples after
  warmup, 2000 controls in 50 columns: dense 65 to 3 ms, spaced 154 to 2 ms, overlay 162 to 2 ms.
  At 16 controls 1000 passes went from 8 to 10 ms. Geometry only, browser timings pending. Review passed.
  Oversized boxes use a direct scan, so pathological layouts can still take quadratic time.
- Step 7 · Invalidate DOM caches on release and watched mutation. Cap estimated full-page capture
  at 16 Mi pixels. Review found an optional DPR timeout could abort capture. Bounded it to 500 ms.
  Simulated fallback, real capture timeout propagation and overlay restoration passed. Recheck passed.
  Chrome heap and screenshot verification remain pending.
- Step 8 · Invalid or empty bridge port blocks saving the full Settings draft. Reconnect identifies
  the saved port. Review passed, panel tests now cover correction and discard. Browser run pending.
- Step 9 · One guarded left press for selection and drag. Yield refusal simulation sent no moves or
  presses. Success sent move then press. Reviewed. Headed demo and trusted input suites required.
- Step 10 · Explicit dispatch owners for all 18 local tools. Startup rejects missing or duplicate
  entries. Module simulation and review passed. Full MCP contract suite pending.
- Step 11 · Chat and Log tabs with shared tool disclosures. Review caught forgotten clear cutoffs
  and expanding calls being folded away. Session cutoff, sent history reset and stable step keys
  passed recheck. Browser tests added. Check reopening, two groups and crossing 80 entries.
- Step 12 · Workflow library request ordering, error recovery, single or multiple runs, bounded
  step lists. Review caught stale forms after refresh. The bridge now checks the version and rejects
  mismatches. Failed-set replay is tied to profile, version and run. Recheck passed. Simulated version
  comparison passed. Browser tests remain pending.
- 13 · Reviewed. Recording and run controls remain above the scrolling workspace across
  tabs. Cancel checks the displayed run ID so a delayed command cannot stop a newer run.
  Added coverage for stale cancellation and cancelling from Log.
- 14 · Reviewed. Settings search uses static labels only and focuses the selected field.
  The save bar identifies edited sections. Added keyboard focus coverage.
- 15 · Reviewed. MCP recording drops ordinary fill and typed values from its value cache
  unless the process starts with BROWSERZAP_ALLOW_RECORDED_DEFAULTS=1. Saving them also
  requires keepValues on stop. A refused stop leaves the recording active for retry or
  discard. This is process-wide consent, not a per-save prompt. Manual workflow authoring
  and the panel are separate. Toggle evidence now identifies the field explicitly.
  Three isolated cases passed with schema validation and simulated URL parsing and
  persistence. Two recorder checks covered sensitive and ordinary fills, missing evidence,
  both toggle formats, and typed text. Disk and archive checks pending.
- 16 · Native Git Bash in the work reviewer environment reached this checkout despite
  the default shell's OS error 1260. Clean diff check, lint, typecheck and production
  build. Webpack flagged background.js at 282 KiB. Initial tests passed 888/892.
  Moved the stale cancellation guard out of socket delivery, fixed the archive fixture,
  aligned saved report assertions with redaction and omitted missing CLI retry hints.
  Recheck passed 892/892 unit tests and both builds. Real Chromium with E2E limits
  passed 158/159 with no skips. Panel, workflows, press safety and person waits passed.
  The late hydration resolver failed because the extension omitted zero request counts.
- 17 · Emit zero only across continuous tracking. A fresh tracking ID distinguishes a
  debugger reconnect from a quiet click. The strict resolver still declines a retry
  when an older extension omits the count. First recheck passed 47/47 browser tests,
  including late hydration, but 892/893 unit tests passed. Updated the waiting fixture
  with the missing tracking ID. Review also found silent reconnects and filtered
  outbound events could produce misleading zeros. Reset network tracking on reconnect
  and suppress zero when outbound traffic (including socket sends) was filtered.
  This covers only observed events during the click window. Added regression tests.
  Recheck passed 895/895 unit tests and both builds but 90/91 Chromium tests.
  Injected antivirus polls suppressed the late hydration retry. Excluded known injected
  sources, counted socket opens and compared the activity checkpoint after resolver
  waits to catch delayed requests. Tab tracking may miss workers and later activity.
  Next pass reached 897/897 unit and 90/91 Chromium. Late hydration passed, but the
  panel test clicked during refresh and vendor-site probes repeated submissions.
  Now require an enabled control at click time in tests. Count vendor-page writes and
  unknown documents conservatively. A two-second cancellable observation inside the
  no-effect retry budget covers the 1.9-second delayed POST case under investigation.
  Recheck passed 899/899 units, 91/91 Chromium and two panel repeats. Delayed POSTs
  at 1.9 and 3.5 seconds reached the server once each. Extra probes found cross-site
  vendor API writes could still repeat three times. Narrowed the exemption to the
  observed HTTPS injection host and added cross-site, sibling and port cases.
  Recheck reached 900/900 units, both builds and 46/47 targeted browser tests.
  The quiet control failed because HTTP pages also receive HTTP antivirus polling,
  so one hit on the vendor probes was inconclusive. Now require matching HTTP(S)
  schemes on the exact injection host with default port and unrelated document.
  Rerun probe3 with a working quiet control before accepting the safety results.
  Worker traffic remains a blind spot. Do not infer exactly-once delivery.
  Recheck passed 901/901 units, both builds, 91/91 browser tests and the quiet
  control with antivirus active. All five vendor and delayed-write probes hit once.
- 18 · Production Chrome 156.0.8078.4 benchmark, 10 runs. Navigate 145 ms, read
  14 ms, click and verify 664 ms, late field 1553 ms (all 10/10). Discard form timing
  because the benchmark tried to accept terms without approval (0/10). The password
  handoff also contaminated the submit probe. Changed the benchmark to use an
  independent preview preference for all adapters and check approval first. Retest pending.
  On a 3000-row fixture, summed Chromium working sets were 728 MB idle, 1063 MB
  after 5 inspections, 1049 MB after 65 and 899 MB eight seconds after release.
  Worker heap after forced GC was 1.25 to 1.39 MB from inspection 5 to 65. Shared
  pages are counted multiple times. One run cannot establish a leak or a saving.
  Stay on feature/release-0.9.4. No publication or version bump.
- Next · Require passing verification, workflow, panel and security browser tests before
  benchmarking. Check individual reports separately for retained diagnostic details.
  Recheck the assembled diff after local verification. Remaining audit items include
  cross-session consent tests, draft recovery after worker restart, explicit history
  retention and permanent deletion controls, and the Comment mode feature pilot.
  Measure browser memory and latency before claiming runtime improvements.

BrowserZap is open source since [PR #113](https://github.com/akash-yadav-dev/browserzap/pull/113), under one licence, [AGPL-3.0-only](../LICENSE), with no paid tier ([D-0.9-5](DECISIONS.md)). The bridge includes batch runs, version history, restore and local reports without activation. Deleting a workflow keeps its saved versions. See [workflow storage](WORKFLOWS.md).

Settings → Help links to public issues, private vulnerability reporting and the source repository. External changes need owner review. Dependabot covers npm dependencies in the root and website, plus GitHub Actions.

## Verification and release

**0.9.3 is released** (28 December 2026): Chrome Web Store, npm and browserzap.com. The launch film is on the home page. The Release run's first npm publish was refused (`E422`: `package.json` had no `repository`, which npm's provenance needs now that the repository is public), so the owner published the package built from `v0.9.3` by hand (the same checksum as the run's, without provenance), and re-running the run deployed the site. Left for the owner: post the film, and add the `www` redirect in Cloudflare. Excel Online typing is not checked on the live site. Evidence: [0.9.3 checklist](releases/0.9.3-release-checklist.md) and [store record](store/0.9.3/LISTING.md).

The release check for 0.9.3 passed 877 unit and integration tests and four package tests. Browser checks and hosted CI are separate. Merging source does not publish the npm package, extension or website.

## Historical records

- [Status, defect log and previous priorities](archive/status-2026-12-22.md)
- [Performance review and release handoff](archive/review-2026-12-22.md)
- [Original audit tracker](AUDIT.md)
