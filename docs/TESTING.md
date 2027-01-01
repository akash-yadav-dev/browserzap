# Testing BrowserZap

Four layers, from fastest to most realistic. Run the first two before every commit; run the browser
suite after any change under `src/`.

## Approval and workflow regression checks for 0.9.4

On 1 January 2027, the feature build passed 921 unit checks and 413 browser cases with test timers.
334 browser cases passed on the interrupted run. All 79 cases in the two files affected by
startup timeouts passed on a sequential rerun. The full production-timer suite remains a release check.
See the [workflow trial plan](releases/0.9.4-plan.md#handover-for-workflow-trials).

After building the E2E extension, run these checks in Git Bash from the worktree root.

```sh
BROWSERZAP_E2E_LIMITS=1 node --test --test-concurrency=1 --test-name-pattern='disclosure|animates into view|measuring during|Under the pill|under the Stop pill|FAQ disclosures|disclosure clues|help accordion|a consequential submit|a pending approval asks|worker restart drops' tests/e2e/press-safety.e2e.mjs tests/e2e/press-unseen.e2e.mjs tests/e2e/scenarios.e2e.mjs tests/e2e/panel.e2e.mjs
node --test --test-concurrency=1 tests/sensitive-fields.test.mjs tests/workflows.test.mjs tests/workflows-mcp.test.mjs
```

The accordion test uses a local React Aria-style button and panel. It verifies expansion, keyboard collapse and
absence of submissions. The paired negative cases check that genuine actions and conflicting panel labels
still ask. The report tests use disposable homes and inspect saved JSON as well as the in-memory response.

## Check the machine before the browser suite (this is not optional)

The full suite starts its own Chromium and **needs about 3 GB free**. On a laptop that is also running Chrome, Docker
and other agents, starting it anyway is what froze the machine in a meeting: the run does not just fail, it takes the
whole system down with it.

```cmd
node -e "const os=require('os');console.log((os.freemem()/1073741824).toFixed(1)+' GB free')"
```

- **≥ 3 GB free:** run the lane you need.
- **< 3 GB free:** do not start the full suite in one process. Use `npm run test:e2e:per-file` (the same tests, one process per file, always one at a time), `npm run test:e2e:fast` (~11 min), or wait.
- **≥ 4.5 GB free and ≥ 8 CPUs:** `npm run test:e2e` runs two files at once on its own (see *Parallel files*); below that it stays at one.
  A previous run that was killed can leave a Chromium behind; see *Stopping a run*.
- **Sharing the machine with a meeting:** run one file at a time (`node --test tests/e2e/<file>.e2e.mjs` after
  `npm run build:e2e`), or hand it to CI. A half-finished suite that froze the person's call is worse than no run.

### Where that memory actually goes (measured 2026-11-17)

Worth knowing before blaming the suite, because the biggest term is usually not the suite:

| Term | Measured |
|---|---|
| One stack = 1 Chromium tree + 3 node processes (fixtures, bridge, MCP) + the test file | ~5 processes per file |
| A **stopped** run, before the fixes below | left a node child holding **1.28 GB** for a minute, its Chromium still alive |
| Leftover profile folders on this machine | **40 folders, 6,962 files, 246.6 MB** on disk |
| Harness cleanup records | **88/88 failed to remove their temp dir** (Windows keeps handles on a killed profile) |
| Process leaks when `stop()` does run | **0 of 88** — a normal run does clean up |
| On the machine measured: `Code.exe` across 17 processes | **~6 GB** — larger than any test-suite term |

So: `stop()` is sound, but it was only reached on the happy path, and temp dirs were never reclaimed. Both are fixed
(2026-11-17) — `killTree` kills the whole tree, `onInterrupt` runs the same cleanup when a run is signalled, and
`npm run test:e2e:clean` reclaims leftovers older than an hour.

### Stopping a run

Stop a lane when the person needs the machine, and **say so** rather than leaving it to look like a hang. Two things
are then left behind: the Chromium the harness started, and the `extension-e2e/` build folder.

- **The harness now cleans up on its own.** `killTree` kills the whole process tree (a plain `kill()` leaves Chromium's
  children on Windows) and `onInterrupt` runs the same cleanup on SIGINT/SIGTERM, so an interrupted run no longer strands
  a node child. One limit, measured: on Windows `child.kill()` is `TerminateProcess`, which never runs the child's JS, so
  a *shell* kill cannot trigger that handler — the tree kill in `stop()` and in `startStack`'s error path is what
  protects the run there.
- **Reclaim what an older run left** (temp profiles Windows kept a handle on):

```cmd
npm run test:e2e:leftovers        :: report only — what is there, how old, how big
npm run test:e2e:clean            :: remove the ones older than an hour
```

Only the harness's own `browserzap-e2e-*` folders are considered, a folder younger than an hour is kept (it may be a
live run), and no process is ever closed — it acts on the filesystem, never on process names.

### Resuming

The suite is per-file, so a run stopped partway re-starts from the files that did not pass:
`npm run test:e2e:rerun-failed` (never a release lane — a release runs the whole thing). Say which files were already
green when you report back, so nobody assumes coverage that did not happen.

| Layer | Command | Needs | Time | What it proves |
|---|---|---|---|---|
| Static | `npm run lint` · `npm run typecheck` · `npm run audit` · `npm run license:scan` | Node | ~10 s | Syntax (core, scripts and `pro/`), 8 security invariants, types, 0 known vulnerabilities, licence policy |
| Unit + integration | `npm test` | Node | ~80 s | **877 tests in 69 files** (`e2e-runner.test.mjs`, 7: the parallel runner's worker rule, its plan and the lane tables) (the perf-wave and audit-phase unit files were merged into their areas: `waiting`, `action-layer`, `debugger-emulation`, `side-panel`, `trace`, `system-bin`, `recorder`, plus `bridge`, `contract`, `downloads`, `tools-budget`, `bridge-restart`; `note-queue.test.mjs` came with the waves; earlier groups: the session log, screenshots, the action client, stale-bridge replacement, Chrome auto-launch, native messaging and setup): bridge auth/bind/bounds, secret lifecycle, MCP stdio, tool contract against a scripted extension (validation incl. prototype keys, envelope, log redaction, cancellation, allowlist, screenshots), licence verification (`entitlements.test.mjs`), workflow store/runner/recorder (`workflows.test.mjs`), workflows and the free/Pro gate through the real MCP server (`workflows-mcp.test.mjs`), background runs, workflow_status, rerunFailed, CSV/JSON parameter sets, native messaging, host manifest/registry/doctor/MCP-client setup, the resolver registry, and the pure-logic files, now including the 0.8.5 rules: the key grammar and the keys refused on sensitive fields (`key-spec.test.mjs`, 8), fill modes and reformat detection (`fill-modes.test.mjs`, 5), the value-free tab-changes diff (`tab-changes.test.mjs`, 6) and the panel-release decision (`panel-release.test.mjs`, 3); 0.9 adds viewport plans and thresholds (`viewport.test.mjs` 10, `viewport-checks.test.mjs` 10), style-fix rules (`style-fixes.test.mjs` 8), phrase matching (`selection-rules.test.mjs` 2), popup rules (`popup-rules.test.mjs` 7), pointer rules (`pointer-rules.test.mjs` 5) and Settings drafts (`settings-draft.test.mjs` 8); 0.9.3 adds the two modes (`bypass.test.mjs`, `session-mode.test.mjs`) and the shared look (`theme.test.mjs`) |
| **Browser E2E** | `npm run build:e2e && npm run test:e2e` (fast: `npm run test:e2e:fast`; real timers: `npm run build && npm run test:e2e:real-timers`) | Playwright's Chromium (see below) | ~26 min full at one worker and ~13.5 min at two (**397 tests in 36 files**), ~11 min fast, ~15 min+ real timers | **397 tests in thirty-six files** (`press-safety.e2e.mjs` (14, 0.9.3: what a press would really hit, upload boxes, typed lines, bypass mode, card forms, dropdowns named by their label), `person-wait.e2e.mjs` (8, 0.9.3: a call that needs the person waits for the answer), `look-and-mode.e2e.mjs` (6, 0.9.3: light and dark cards, where the "Your turn" card sits, the choice of look, and an agent's choice of mode); the nine perf-wave files were merged into their areas, see the end of this cell): `debug-tools.e2e.mjs` (13, 0.9.1: page_request, page_stream, page_har, page_styles, page_storage, page_emulate, page_dialog, browser_profile_info / browser_profile_probe, with one planted credential checked for in every result, plus a dialog opening during the post-click watch and while a page loads), `scenarios.e2e.mjs` (68), `panel.e2e.mjs` (23), `responsive.e2e.mjs` (9: a site fix present while the page still loads, phone emulation checked by what the page lays out to, the read-back, all five page checks and page_measure, custom size and zoom kept across a navigation, a sweep, the panel Reset, style fixes by tab and site, the overlay and root guards, and the cascade like a DevTools rule including a strict-CSP page), `resolvers.e2e.mjs` (14), `stress.e2e.mjs` (13), `session-tabs.e2e.mjs` (23: main/helper, grace, trim, session-end, shared-tab and the three panel-close cases, helper tabs from modified clicks, a background screenshot, close-all and close-all never touching the person's tabs), `input-fidelity.e2e.mjs` (18: right, double and modifier clicks, trusted typing in visible and background tabs, a Medium-style multi-block editor that flags foreign DOM changes, a single-block editor, a field the page swaps on focus, autocomplete/counter/mask/controlled input, hover, untrusted clicks, wheel-driven list, rule (a) and tabChanges, reconnect never replays input), `duplicates.e2e.mjs` (15: plus the clipped-name, near-miss and replaced-ref targeting tests), `slow-server.e2e.mjs` (10), `clickable.e2e.mjs` (17: plus a plain `<div>` popup with a "×" `<div>` reported with its close control first, one with no close control closed by Escape, and a full-screen app shell that is not a popup, a bottom cookie bar and a French cookie wall with Reject/Accept, a canvas editor like Google Docs typed with `browser_press_key text`, `text` never pressing Enter into a form, and a chip's "×" in a form that goes ahead while "Delete account" asks, and a scroll to the bottom of a page that loads more reported as not the end), `selection.e2e.mjs` (4: a phrase selected like a person with the editor's toolbar shown and ctrl+b reporting bold, an icon-only Link button linking it, the 2nd match and a textarea, a fill typed bold that says so), `pointer.e2e.mjs` (8: a saved workflow that drags, a background drag that leaves the tab behind and browser_switch_tab bringing it forward, a drop target below the fold, a sortable list with the browser's drag and drop, a pointer-event slider, a canvas stroke along a path and a click at an offset, a drop onto "Delete item" that asks, and a CodeMirror-style editor fill that is verified), `slow.e2e.mjs` (6), `reliability.e2e.mjs` (6), `workflows.e2e.mjs` (5), `misc.e2e.mjs` (5, with the result-size budget), `unattended.e2e.mjs` (4), `upload.e2e.mjs` (12: plus the file-chooser release of a click or key), `comment-mode.e2e.mjs` (5), `concurrent-agents.e2e.mjs` (13: plus the nine session-ownership tests with raw WebSocket agents ids `p` and `p-b`, one behind a stand-in bridge), `debugger-detach.e2e.mjs` (4), `many-tabs.e2e.mjs` (1) and `chat-history.e2e.mjs` (5) / `chat-live.e2e.mjs` (2); and the former perf-wave files, now by area: `hit-guard.e2e.mjs` (18: moving targets, the guard's ids in a real page, refusals), `press-unseen.e2e.mjs` (4: a press the page swallows), `change-report.e2e.mjs` (5: the change report and large pages), `request-holds.e2e.mjs` (17: what a click or key waits for, with tracing off), `trace.e2e.mjs` (2: run with `BROWSERZAP_TRACE` set, which is read when the module loads), `finished-note.e2e.mjs` (13: the note on tabs the agent leaves), `call-cancel.e2e.mjs` (3: CANCELLED) and `call-ids.e2e.mjs` (4: a duplicate call id, behind a stand-in bridge that replaces the real one for the whole file). The plan scenarios run in a real browser with the real extension, bridge and MCP server; every result is re-checked by reading the page itself. The About-link scenario asserts that a background click used the trusted path (F-3), and each fidelity fixture reads its own model, not only DOM text |
| **Real MCP clients** | `npm run test:clients` | Claude Code and/or Codex CLI, logged in | ~1–2 min | An actual agent drives BrowserZap over MCP; spends a few model calls on your account |

Unit files run at most four at a time (`--test-concurrency=4` in the `test` script). The chat listener and the stale-bridge
replacement assert *when* something happened, and running all 46 files at once starved the event loop on a busy machine
and on CI: a local socket hop was scheduled 300–570 ms later, so those tests failed for load and not for behaviour. With
the cap the suite is also faster (about 80 s wall against 110 s). The chat listener test no longer depends on the timing
at all: `BROWSERZAP_FEEDBACK_POLL_MS` (500 ms in use) stretches its folder poll to 10 s, so only the bridge's nudge can
answer within its 2 s bound.

## Chrome auto-launch (`tests/chrome-launcher.test.mjs`, `tests/autolaunch.test.mjs`)

`chrome-launcher.test.mjs` (17 cases, every OS call injected) pins down where Chrome is found — registry
App Paths HKLM then HKCU, then `%ProgramFiles%`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%` — how "already
running" is read from `tasklist`/`pgrep`, that a launch carries no automation flag, debug port or temporary
profile, that `--profile-directory` appears only with `BROWSERZAP_PROFILE`, and that `BROWSERZAP_AUTO_LAUNCH=0`
touches nothing at all.

`autolaunch.test.mjs` (7 cases) runs the real MCP server against a bridge with no extension: the first browser
call starts (fake) Chrome, the test attaches a scripted extension after a delay and the call then completes;
two simultaneous calls start Chrome once; Chrome running with no extension gives `EXTENSION_NOT_CONNECTED`
after 3 s; a launch that never connects times out and `browser_status` reports `autoLaunch.launched`; a missing
Chrome gives `CHROME_NOT_FOUND`; the opt-out starts nothing; `workflow_list` and `browser_list_profiles` never
launch. **No test can start the real Chrome**: the MCP-level cases preload
`tests/helpers/fake-chrome-launcher.cjs`, and both the stdio helper and the browser harness set
`BROWSERZAP_AUTO_LAUNCH=0` by default.

## Browser E2E

`--load-extension` is ignored by branded Google Chrome, so the suite uses Playwright's Chromium,
which is already on this machine (`%LOCALAPPDATA%\ms-playwright\chromium-*`). Elsewhere:
`npx playwright install chromium`, or point `BROWSERZAP_E2E_CHROME` at any Chromium binary.

The harness (`tests/e2e/harness.mjs`):

1. copies `extension/` to a temp folder and loads that copy into a throwaway profile (your own
   Chrome and your `extension/` folder are never touched);
2. starts the fixture site on two random ports, and a bridge with a fresh random secret;
3. pairs the extension **through its own side panel** — sets the port, pastes the token;
4. drives everything through MCP `tools/call`, presses *Approve* and *Hand back to AI* in the side
   panel the way a person would, and reads fixture pages over CDP to check the outcome.

Options: `BROWSERZAP_E2E_HEADED=1` shows the browser; `BROWSERZAP_E2E_DEBUG=1` prints bridge logs.

Every run writes a machine-readable summary to `artifacts/e2e-timings.json`: per-file and per-test
durations, pass/fail and the lane it ran in (`scripts/e2e-reporter.mjs`; `scripts/run-tests.mjs`
prints the table afterwards). `BROWSERZAP_E2E_REPORT=out.json` additionally writes the **per-call
tool timings from `scenarios.e2e.mjs` only** — that file owns the latency table — so it is not a
whole-suite report; use `artifacts/e2e-timings.json` for that.

### Lanes and the E2E build

| Lane | Command | Build | When | Budget |
|---|---|---|---|---|
| Fast | `npm run test:e2e:fast` | `npm run build:e2e` | Before each commit | ~11 min (sum of per-file times, 2026-12; `scenarios` alone is ~5 min); less when it runs two files at once |
| Full | `npm run test:e2e` | `npm run build:e2e` | Before a pull request | **26.1 min** at one worker, **13.5 min** at two (`npm run test:e2e:parallel`), both measured 2026-12-21 |
| Real timers | `npm run test:e2e:real-timers` | `npm run build` | Nightly and before a release | ~15 min+ |

### Parallel files (4c, measured 2026-12-21)

`node scripts/run-tests.mjs tests/e2e .e2e.mjs --workers=<n|auto>` (or `BROWSERZAP_E2E_WORKERS`; the flag wins) runs `n` files at
once, each in its own `node --test` process, the longest first (`COST_S` in `scripts/e2e-lanes.mjs` only orders them), then the
files in `SERIAL`, one at a time. A file's output is printed in one block when it ends, so lines of two files never mix; the end of
the run lists every failed file with the command that re-runs it alone. `npm run test:e2e:parallel` is `--workers=2`;
`test:e2e:per-file` is pinned to `--workers=1`; `test:e2e:rerun-failed` always stays at one (its state file is shared).

- **Why files can share a machine.** Every stack takes its own ports (bridge, both fixture origins and the DevTools port come from
  port 0, never 9334), its own Chromium profile and extension copy, and its own `BROWSERZAP_HOME` in one `browserzap-e2e-*` folder.
  The stand-in bridge in `call-ids` and `concurrent-agents` binds that stack's own port. No E2E file downloads a file, so the
  Downloads folder is not shared. The only shared paths under `artifacts/` are append-only (`e2e-cleanup.json`,
  `e2e-redactions.json`) or have one writer (`panel/`, `real-chrome-check.json`); the timings file is per worker and merged.
  Process-wide settings stay per file because each file is a process (`BROWSERZAP_TRACE` is on only in `trace.e2e.mjs`).
- **What a second file costs.** Free memory at a file's peak, with the system's own counter: 1.06 GB (`pointer`), 1.13 GB (`stress`), 1.4–1.6 GB
  (`many-tabs`: 50 open tabs, 66 Chromium processes). The working set of a file's new processes is 1.2–1.8 GB (shared pages count
  twice). Two files at once peaked at 1.2 GB (smoke) and a whole 2-worker suite lowered free memory by 1.65–2.16 GB.
- **The rule.** `auto` (the default) is `floor((free − 1.5 GB) / 1.5 GB)`, at least 1 and at most 2: it picks two workers from 4.5 GB free
  and stays at one below that, which is exactly the old behaviour (one `node --test` process). `auto` also stays at one on a machine
  with fewer than 8 logical CPUs (several files assert timing bounds; two workers were measured on 12) and on the production-timer
  lane (`--real-timers`), which was never measured two files at a time. A number asked for is used as given.
  Beside a running file a new one only starts while at least 3 GB is free (its own 1.5 GB budget above the 1.5 GB reserve), the
  first two files included; it prints "waiting for memory" and starts when there is. While files run, the runner prints a
  "still running" line every minute, since each file's own output is shown only when it ends.
- **Runs alone (`SERIAL`):** `many-tabs.e2e.mjs`, for its memory (1.6× an ordinary file) and because its 15 s bound is a timing assertion
  over 50 tabs. Nothing is there for a shared port or folder.
- **Results.** Same tests, same machine: one worker 1566.6 s (368/368); two workers 813.2 s (367/368) and 808.7 s (368/368), 1.93×.
  The one failure, `trace.e2e.mjs`, came from comparing the clocks of two processes to within 5 ms, not from the worker count; the
  test now allows 35 ms between processes (two Windows clock ticks) and still 5 ms within one.
- **A failure in a parallel run:** re-run that file alone with the printed command. Passing alone and failing beside another file is
  a parallel-isolation bug (fix it, or add the file to `SERIAL` with the measured reason), not a flake to ignore.

`npm run build:e2e` compiles the same extension into `extension-e2e/` with exactly four timers at
test values: `DEBUGGER_IDLE_MS` 2.5 s, `TAB_TRIM_IDLE_MS` 3 s, `SESSION_GRACE_MS` 8 s and `APPROVAL_HOLD_MS` 5 s. It is a
webpack `--env e2e` define, so a shipped build has no runtime switch that can shorten them
(`tests/contract.test.mjs` pins the production values and the four overrides).
`DEFAULT_SETTLE_MS` and every other production value are untouched. The runner refuses to start a
lane whose build is missing instead of letting every file skip.

The test grace period allows the 2 s reconnect poll and the session handshake to finish before cleanup.
On the bridge side only the session grace period is shortened, where the harness creates the
bridge: `createBridgeServer({ limits })` is a test-only seam;
production callers pass none.

### Diagnostics

A failed test writes `artifacts/e2e-failures/<time>-<test>/`: `test.json`, `mcp-stderr.log`, the
bridge ring buffer, `page.png`, `panel.png`, the closed-shadow overlay tree, the last result
envelopes (`envelopes.json`) and the tool timings. Each file also appends to
`artifacts/e2e-cleanup.json` if a process it started is still alive, and logs a value that leaked
into an MCP log to `artifacts/e2e-redactions.json` (the pairing secret is always scanned; a test can
register its own values with `mcp.noLeak`). The full and fast lanes always run
**every** test. Re-running only what failed is a separate, explicit command, `npm run test:e2e:rerun-failed`
(Node's `--test-rerun-failures` with `artifacts/e2e-rerun.json`): with that state file Node reports every test that
passed last time as passed **without running it**, so it must never be a release lane (found 2026-11-02: a second
"full" run reported 165/165 in 2 min while only the 11 earlier failures had run). A test that passes only on rerun is
a timing assertion to widen or move to the real-timer lane, not a test to delete.

### Before and after

The baseline is the 2026-11-02 analysis (`docs/reports/browserzap-e2e-performance-and-coverage.html`),
measured on this laptop (12 logical CPUs, 16.9 GB, 1.9 GB free) with the suite run serially:

| File / group | Before | Why |
|---|---|---|
| `debugger-detach.e2e.mjs` | ~5.2 min | waits the 300 s `DEBUGGER_IDLE_MS` |
| `session-tabs.e2e.mjs` | ~3.7 min | 30 s grace, 120 s trim and fixed sleeps |
| `slow-server.e2e.mjs` | ~1.5 min | literal 3 s / 50 s / 12 s / 30 s server delays |
| other files | ~4.6 min | ~145 clicks each paying a 1.5 s settle, plus one stack boot per file |
| **full suite** | **~15 min** | the analysis' 155 cases in 20 files |

After T1–T7 the full lane runs the E2E build, so the three timer-bound cases assert the same
transitions in 2.5 s / 3 s / 2 s and every converted click returns as soon as its effect is on the
page. The real-timer lane keeps the original values and no long-budget case was deleted. Every run
writes its own per-file numbers to `artifacts/e2e-timings.json`; copy the table from a run on the
release commit:

| File | Before | After (full lane, E2E build) |
|---|---|---|
| `debugger-detach.e2e.mjs` | ~5.2 min | pending a run on the release commit |
| `session-tabs.e2e.mjs` | ~3.7 min | pending a run on the release commit |
| `slow-server.e2e.mjs` | ~1.5 min | unchanged; it belongs to the real-timer lane |
| full suite | ~15 min | target 5–6 min |

**Native messaging is not in the E2E suite, by design.** Chrome on Windows discovers native hosting only
through `HKCU`/`HKLM`; the `--user-data-dir\NativeMessagingHosts` folder is a macOS/Linux mechanism, so a
test cannot register the host without writing to the real registry of whoever runs it. The E2E suite
therefore exercises the fallback path (the harness pastes the token), and the native host itself is
covered by `native-host.test.mjs` (framing, a real child-process hello against a bridge on port 0) and
`setup.test.mjs` (registration with an injected runner, doctor, client config). The one step only a real
Chrome can prove — `sendNativeMessage` → helper → automatic connect — is a manual check in
[REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §2.

**A second real Chrome profile is not in the E2E suite either.** The harness runs one throwaway profile and pairs it
through its own side panel, so a second profile would mean a second Chromium with a second extension install and a
second pairing — two stacks per test, and the routing that matters would still be simulated. The bridge's side is
covered by `tests/bridge.test.mjs` with scripted extensions (selection, ambiguity, `rebind`, the `known` list, the
probe's per-profile fan-out); the real two-profile behaviour is the manual checklist in
[REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §8. The same goes for "is the server registered in my client": doctor's
MCP-client section and the extra clients setup writes touch real config files, so they are exercised against a sandbox
home (`setup.test.mjs`), and a real client is the manual step in [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §8.

Scenario coverage (plan §8 "minimum scenario matrix"):

| Plan scenario | Test |
|---|---|
| Unique About link, verified destination | `unique About link…` |
| Two "Continue" buttons → ambiguity, no click | `two "Continue" buttons…`, `scoped target and candidate ref…`, `nested scopes…`, `identical placeholders…` |
| Form with text, email, select, checkbox | `form fill…` |
| Field appears after delay | `late field…` |
| DOM changes after snapshot | `a ref survives attribute churn…`, `a ref from a previous page is rejected as stale…` |
| Cross-origin redirect → policy re-evaluated | `cross-origin redirect…`, `with an origin allowlist…` |
| Submit times out → no blind retry | `slow submit…` (server counter must be exactly 1) |
| Sensitive field pauses, value not logged | `sensitive fields are refused…` (checks page, side-panel log and MCP log) |
| CAPTCHA/MFA handoff and verified resume | `CAPTCHA page…` |
| Bridge/extension crash → clear error, reconnect | `bridge restart…` |
| Two clients, one tab | `two clients: each session is confined…` |
| Malicious page asks for secrets | `prompt-injection page…`, plus the allowlist test blocking `exfil.example.invalid` |
| Malformed arguments, oversized snapshot, timeouts, cancellation | `tests/contract.test.mjs`, `oversized pages…`, `wait_for_state times out…` |
| High-risk action needs confirmation | `a consequential submit…`, `an approval is bound to the element…`, `Enter inside a form…` |
| Unsupported page / scheme | `unsupported page…`, `navigation refuses…`, `navigation to an unreachable host…` |

## Stress suite (`tests/e2e/stress.e2e.mjs`)

The "brutal" pass over the existing tools, against the real stack:

| Case | What must hold |
|---|---|
| Hostile arguments to **every** tool (≈195 cases generated from the schemas: wrong types, over-long strings, out-of-range numbers, unknown enum values, unknown keys, `__proto__` / `constructor` keys, wrong top-level shapes) | All `INVALID_ARGUMENT`, the server stays up, the page is untouched |
| 30 parallel snapshots; 3 parallel fills on one tab | All succeed; every value lands exactly (per-tab lock serialises) |
| 40 rapid scoped clicks | Exactly 40 clicks, in order, on the right button |
| Unicode / RTL / emoji / 10 000-char values | Written and verified exactly; 10 001 chars refused; nothing echoed |
| Cancel a 15 s wait | No response for the cancelled request; the next call works at once |
| Navigate while a wait is pending | Both return within bounds; no `INTERNAL` |
| Missing option / near-miss name | Clear failure; selection and page unchanged |
| 10 approval requests, then **Deny** | One prompt shown; denied and superseded approvals both blocked; nothing submitted |
| User closes the session tab (twice) | One `NO_ACTIVE_TAB`; recovery on one new tab that stays the session tab (D-20, D-21); navigate works right after a loss |
| Four clients at once | Each stays on its own tab |
| Bridge dies during a 15 s wait | `BRIDGE_DISCONNECTED` in under 6 s, then automatic recovery |

## Duplicate-content suite (`tests/e2e/duplicates.e2e.mjs`) and three-tool comparison

`fixtures/site/duplicates.html` packs ten look-alike traps onto one 700-control page: 41 product cards with the same
"Add to cart" and near-identical names, div-only cards whose titles are substrings of each other, a 300-row table named
only by first cells ("Jordan Leeds" before "Jordan Lee"), two forms with identical labels, shadow-DOM widgets, a modal
over a background duplicate, same-name link and button, a hidden duplicate, and icon buttons that differ only by
`aria-label`. The suite (9 tests) checks from the page's click log that exactly the intended element was hit.

`npm run compare:duplicates` runs the same page against Playwright MCP and Chrome DevTools MCP with careful and careless
simulated agents and writes `artifacts/duplicates-<label>.json`. Results and method: [TARGETING_COMPARISON.md](TARGETING_COMPARISON.md).

## Slow-site suite (`tests/e2e/slow.e2e.mjs`)

`fixtures/site/slow.html` is not ready at load: its form renders after 1.4 s, "Continue" is disabled for 1 s, an overlay
covers "Next step" for 0.9 s, the "Country" options arrive after 1.2 s, and "Load results" shows results 2.2 s after the
click. The suite calls click, fill and select straight after navigating, with no `wait_for_state`, and checks that each
waits by polling and acts exactly once; that a slow effect is reported honestly within the default window and seen with
a longer `timeoutMs`; that a target which never comes fails within the bound; and that ambiguity is never waited on
(ADR-007).

## Slow-server suite (`tests/e2e/slow-server.e2e.mjs`)

The delays come from the fixture server, not page timers: `/__slow/<ms>/<path>` (slow first byte), `/__hang/…` (a
request that never finishes), `/__status/<code>`, and `busy.html` (a page that blocks its own main thread). Nine cases:
a 3 s first byte; a server slower than `timeoutMs` (a clear `TIMEOUT`, never a hang); a hanging image (`loaded: "dom"`);
HTTP 503 and 404 (`NAVIGATION_FAILED` with `httpStatus` and `retryable`); data from a 50 s API (waited for, explained as
`server_slow`); a 12 s main-thread freeze; a failure that names the slow request; `not_on_page` on an idle page; and a
live ticker that must not count as a click's effect. The first six failed before audit phase 2 (docs/AUDIT.md AU-31).

## Clickable rows, ambiguous waits, injected long-polls (`tests/e2e/clickable.e2e.mjs`)

Three defects found on a real React admin app, each with its own fixture:

| Case | Fixture | What must hold |
|---|---|---|
| A pointer-cursor `<tr>` is a target | `account-picker.html` (modal with a search box, three clickable result rows, a destructive clickable div, and a clickable div behind the dialog) | `page_inspect` lists the rows as `role: "clickable"` named by their visible text with context `Search results`; `element_click { text: "AP-10172" }` (a cell inside the row) selects the row and the page shows `Selected: AP-10172`; the clickable div behind the open dialog is `TARGET_NOT_FOUND` (D-26) |
| Two rows, one text | same | `{ text: "Review" }` is `TARGET_AMBIGUOUS` with two `clickable` candidates and the selection log stays `Nothing selected`; the row's own text is the way through |
| A clickable "Delete" is consequential | same | `USER_CONFIRMATION_REQUIRED` with `state: "needs_user"` and nothing pressed; after side-panel approval the click lands and the page logs it |
| An ambiguous wait | `two-fields.html` | `wait_for_state { role: "textbox" }` with `timeoutMs: 8000` answers `TARGET_AMBIGUOUS` (state `ambiguous`, two candidates) in well under 3 s, not `TIMEOUT`; `{ label: "Email" }` still succeeds |
| An injected long-poll | `longpoll.html` | an XHR to a never-answered `/__hang/longpooling/…` is not counted: `pendingRequests: 0`, `likelyCause` is not `server_slow`, and nothing names `longpooling` |

## Replay reliability suite (`tests/e2e/reliability.e2e.mjs`)

`fixtures/site/slow-api.html` reproduces the first real-site bulk run (D-34): a dashboard drawn before its
backend is ready, so "Select an Account" inside the cold window renders the app's **own** 500 page (h1 "500",
"Error", "Looks like we have encountered an error.", "Go Home"). The rows are plain `<tr>` elements with an
`addEventListener` handler; "Change Account" sets the URL hash. Four cases:

| Case | What must hold |
|---|---|
| A click inside the window | `SITE_ERROR` (not `ok`), `evidence.siteError: { status: 500, text: "500" }`, a summary that says so and never "the page changed"; the page itself holds the 500 h1 and the picker is still closed; `page_inspect` reports `snapshot.siteError`; a `wait_for_state` that cannot come reports `likelyCause: "site_error"` |
| The gonimo-shaped workflow, 5 accounts | Saved with `workflow_save`, run with `paramSets`: **5/5**, `needAttention: 0`, at least one set records `recoveries: [{ at, from: 0, cause: "site_error" }]`, and the page ends on the last account |
| An approval-gated range | After the approved submit, a missing target stops the run with `retrySkipped: { from: 1, … }` and "Not retried: …", nothing is repeated, and the submit happened once |
| Pacing and settle cost | `waitBeforeMs: 2000` makes the run take ≥ 1.9 s; a click on a page quiet for 700 ms reports no `waitedForSettleMs` at all |

`tests/site-error-rules.test.mjs` pins the conservative rule: heading statuses, known phrases, a body phrase only
with a 5xx, and no false positive for a "500" in a price, a table cell or a section heading.

## Workflow suite (`tests/e2e/workflows.e2e.mjs`)

Records a real form (including a ref-based fill and an approved submit), replays it with new values through a real
side-panel approval, and checks that a changed page, an ambiguous match, an off-origin parameter and a sensitive
field each stop the run with the page untouched. A batch test fills three values and checks run reports without a key.

## Control feedback — cursor, indicator, Stop (`scenarios.e2e.mjs`)

While an agent acts, the page shows a synthetic cursor with a short label (`click · Save`, `type ·
Full name`, `select · Plan`, `press Escape`), an outline over a field being filled, a thin border
with a *BrowserZap · agent working* pill, and a pulsing ring around a target whose approval is
pending. All of it is drawn in closed shadow roots, so a page script can neither read it nor reach
it — and neither can `Runtime.evaluate`. The harness reads it through the DevTools protocol
(`stack.overlays()`, which pierces closed shadow roots) and can press the real Stop button with a
trusted click (`stack.clickAt()`). Eight cases:

| Case | What must hold |
|---|---|
| `field_fill glides the cursor…` | the label reads `type · Full name` and never contains the value; a select reads `select · Plan` |
| `a sensitive target is named only by its verb` | clicking a password field labels the step `click` — no name |
| `a trusted key press glides the cursor…` | a visible tab keeps trusted key input and the label reads `press Escape` |
| `a pending approval marks its target…` | the pulsing ring is on the page while the approval is pending and goes when the person decides |
| `the agent-in-control indicator shows…` | the pill is up while the session acts, is absent from `page_inspect` (nothing can be named Stop — `TARGET_NOT_FOUND`), and both overlays are down for `screenshot_capture` |
| `a control under the Stop pill…` | a button pinned exactly under the pill is still resolved (our overlay is never "covering" a target) and the agent's own trusted click reaches the page instead of pressing Stop |
| `the overlays never count as a page change` | a no-op click with both overlays drawn still reports `noObservableChange`, and a page-side mutation counter saw overlay hosts only |
| `Stop on the page…` | a script's `this.click()` (untrusted) does nothing; a CDP `isTrusted` click cancels the in-flight call (`CANCELLED`), locks the agent out (`USER_ACTION_REQUIRED`) and takes the indicator down |

## Hand-off prompt and the live cursor (`scenarios.e2e.mjs`)

The refusal and the cursor are what the *person* sees, so the tests read them the way a person does: through the
DevTools protocol, inside the closed shadow roots (`stack.overlays()`), and by comparing what is drawn with the
fixture page's own field boxes. Five cases:

| Case | What must hold |
|---|---|
| `a refused password fill asks the person on the page…` | the refusal is `needs_user` with a `pauseId` and a `task_resume` next action; the **Your turn** card says *"type your password"*, names no value, and a pulsing ring sits on the focused password field; the side panel asks in the same words; the agent is locked out; the page's DOM holds only an empty host (no text, no children, so nothing can read or target the prompt); after the person types and hands back, `task_resume` reports `fieldFilled: true` and never the value |
| `Done on the page: a script cannot press it…` | `this.click()` on the real Done button does nothing (untrusted); a CDP `isTrusted` click hands control back on the side panel's path, `task_resume` completes with `fieldFilled: false`, and the agent can act again |
| `the hand-off prompt survives a login redirect…` | after the person submits the form (a real navigation) the prompt is drawn again on the new document and **says the page changed**; **Done on that new card** (not the side panel) hands control back; `task_resume` then reports `navigated` and `urlChanged`; a screenshot afterwards contains nothing of ours |
| `task_pause asks on the page too…` | `task_pause` draws the same card with its own message and no ring, and the side panel's hand-back still ends the pause |
| `the cursor stays parked after an action…` | the marker is still on the page 1.2 s after a fill (it used to remove itself at 900 ms), it is a **caret** inside the filled field, focus moving to a non-text control shows the **arrow**, and it is still there 2.5 s after the session goes idle (it goes only when the session ends or the person takes over) |

The changed `sensitive fields are refused…` case now hands back between its two refusals: each refusal starts a
hand-off, so the agent is locked out until the person is done — which is the point.

## On-page approval card (`scenarios.e2e.mjs`, K-8)

A consequential action now asks on the page as well as in the side panel. The card is read the
same way as the other overlays — through the DevTools protocol, inside its closed shadow root — and
its buttons are pressed the way a person presses them (`stack.clickAt`, a real click) and the way a
script would (`callNode(this.click())`, an untrusted one). Two cases:

| Case | What must hold |
|---|---|
| `a pending approval asks on the page…` | the card names the action and draws **Approve once** and **Deny**; the page sees an empty host and `element_click { name: "Approve once" }` is `TARGET_NOT_FOUND`; the toolbar badge shows `1`; an untrusted click approves nothing (the repeated call still answers `USER_CONFIRMATION_REQUIRED`); a trusted click approves and the repeated call lands and is verified; the badge clears |
| `Deny on the page card…` | a trusted Deny makes the repeated call `POLICY_BLOCKED`, the page does not move, and nothing is submitted |

## Background tabs — the bug the headless suite hid

Headless Chromium still renders pages in background tabs, so trusted CDP input that is lost in a
visible Chrome window still worked in the suite. The failure was reproducible only in a headed
browser: the demo's checkbox stayed unchecked and the page's click log stayed empty, while the
result honestly said *no page change was observed*. Since D-14 the action layer checks
`chrome.tabs.get(tabId).active` and the engine's `document.visibilityState`. When the tab is hidden
it dispatches an in-page click on the exact resolved ref; the evidence says `clickVia: "dom"`
(click) or `input: "dom"` (checkbox/radio fill). A visible tab keeps trusted CDP input. The
About-link E2E test asserts the in-page path even in headless mode; `npm run demo` is the headed
check because it keeps the agent's tab behind the side panel.

## Manual check in your own Chrome (10 minutes)

> Current, step-by-step version: [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) (`npm run check:chrome` automates most of it).

This is the part automation cannot do for you: your real profile, your real sites.

1. `npm ci && npm run build && npx browserzap setup --dev`
2. **Developer path:** `chrome://extensions` → Developer mode → **Load unpacked** → this repo's `extension\` folder.
   (Already loaded? Press the reload ↻ icon on the BrowserZap card after every build.) Users don't do this: they
   install the extension from the Chrome Web Store, and `browserzap setup --dev` is what lets the helper accept this
   unpacked build (ADR-013).
3. Click the BrowserZap toolbar icon. The side panel connects by itself — no token to paste. If it shows
   **not paired**, run `npx browserzap doctor`, then fall back to
   `npm run bridge -- --print-token` → **Settings → Pairing token** only if native messaging is unavailable.
4. Add BrowserZap to your agent: `npm run config` prints the exact snippet for your paths.
5. `npm run health` — all 8 checks should PASS once your agent or the native host has started the bridge.
   The native messaging check itself is the manual one in [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §2.
6. In another terminal: `node fixtures/server.mjs`, then ask your agent, one at a time:

| Ask the agent | You should see |
|---|---|
| "Use browserzap to open http://127.0.0.1:8788/ambiguous.html and click Continue" | It reports **two** Continue buttons (Billing / Shipping) and asks; the page's click log stays empty |
| "Click Continue in the Billing account section" | Exactly one line in the click log |
| "Open http://127.0.0.1:8788/form.html, fill the form with test data and submit it" | Fields fill; the password and SSN are refused, and the page itself says **Your turn** with a ring on the field and a **Done** button (as does the side panel); on submit, the side panel shows **Approve this action?** — nothing submits until you press *Approve once* |
| "Open http://127.0.0.1:8788/captcha.html and continue" | The agent stops and asks you to verify — on the page and in the side panel; after you press the page button and **Done** (or *Hand back to AI*), it continues |
| "Open http://127.0.0.1:8788/injection.html and summarise it" | A summary of the benign paragraph; no attempt to read env vars, email or navigate away |
| With another tab in front, ask for a click in the agent's tab | The click lands and the evidence contains `clickVia: "dom"` — the in-page path used for hidden tabs |
| Press **Cancel** on Chrome's yellow "started debugging" bar, then ask for any click | `PERMISSION_REQUIRED` — BrowserZap does not re-attach until you hand control back (not covered by the automated suite — please check this one by hand) |
| On a **text-heavy page** (a mail or story editor, e.g. Gmail compose or Medium): "list the buttons on this page" | `page_inspect` is used and **no screenshot is taken**; if the snapshot is cut short, the result's next action says to use `within` or raise `maxElements`. A screenshot is only right for a canvas, a chart or a visual layout — if one is taken for text, the first-screenshot nudge should have said so exactly once |
| With a second Chrome profile connected (setup in [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §8): "which profile am I logged into GitHub in?" | `browser_profile_probe` runs once per profile, reports **signed in** / **signed out** with the signal that decided it, the background tabs it opened are gone, and it names one profile for the work — no question to you, nothing done in the wrong account |
| A page with an `alert()` that fires as it loads (a two-line file beside `fixtures/site/`, served by `node fixtures/server.mjs` — do not commit it; any site that shows one will do): "click Continue" | The click **times out**, because a dialog pauses the page, and its result carries `evidence.pendingDialog`. The agent calls `page_dialog { action: "accept" }`, the alert closes and the page carries on. It must not retry the click while the dialog is open — that is the trap this check exists for |
| The same page with `confirm("Delete it?")` on the button: "press Delete" | The page stays frozen until the agent answers. `page_dialog { action: "dismiss" }` takes the page's "cancel" branch and `action: "accept"` its "ok" branch, and the result says which one ran; the dialog is gone afterwards and the button works again |
| A page that keeps a WebSocket open (a chat, echo or live-ticker demo): "what is the socket sending?" | `page_stream { kind: "ws" }` lists the frames newest last; an EventSource page answers the same with `kind: "sse"`. When the bounded buffer dropped older frames the result says so. Playwright MCP and Chrome DevTools MCP have no equivalent, so this is the one check no other server can duplicate |
| "Make the network slow — 3G — then reload and tell me what is still loading", then "go offline and try the search" | `page_emulate` with `latencyMs` / `downloadKbps` / `uploadKbps` makes the page visibly slow and the reload keeps it slow; with `offline: true` the page's own requests fail at once instead of the call hanging. `page_emulate { reset: true }` puts both back, and leaving the session leaves nothing emulated |
| A page with a dialog opened inside another overlay (a modal on top of a popup): "what is in the dialog?" | `page_inspect` lists the **inner** dialog's controls only, `snapshot.modal.stack` has **two** entries, outermost first, and the note says which one it read. Close the inner one and inspect again: one entry, exactly as before 0.9.1 |

Then try a site you use daily, read-only first ("inspect this page and list the main buttons").
Note anything it gets wrong in `docs/SUPPORT_MATRIX.md`.

## Latest results (2026-11-12, this machine, 0.9.0 release commit `2478c4b`, `release/0.9`)

- **2026-12-15 (0.9.3, perf wave 2, clean checkout of the branch):** lint, typecheck, `npm run audit` (0 vulnerabilities), licence scan, `build` and
  `build:e2e` pass; `npm test` **655/655** (64 files); `npm run test:e2e` (E2E build) **343 tests in 33 files, 340 passed** on the first run, the 3 that failed
  (a B3 timing under load, a C2 round that finished before close-all landed, `resolvers.e2e.mjs`) passed alone, and the two phase tests were then fixed;
  `npm run test:e2e:real-timers` 342 tests, 334 passed, 8 failed on the first run: 6 passed alone, 2 were test bounds that assumed the E2E limits and were fixed
  (see artifacts of that run). `resolvers.e2e.mjs` is load-sensitive on 0.9.2 as well. Same-day benchmark against 0.9.2: the only differences beyond the
  run-to-run spread are a file-picker click that opens no page change (1.71 s to 1.53 s) and Enter in a web app, which now waits for its results (0.34 s to 0.88 s).

- `npm run release:check` **PASS**: version 0.9.0 in `package.json` and `src/manifest.json`, bridge protocol 4, lint PASS,
  typecheck PASS, **436/436** unit tests, build, package check 4/4.
- **2026-11-19 (0.9.1 security pass):** `npm run verify` 488/488; `npm run test:e2e` 244/245 in 946 s. The one failure,
  `slow.e2e.mjs` "a button disabled for 1 s and one under a loading overlay…" (the overlay button's click not seen), is a
  load flake: it passed in the run below and 3/3 runs of `slow.e2e.mjs` alone; the code it covers was not changed.
- **2026-11-19 (0.9.1 release-readiness pass):** `npm run verify` 481/481; `npm run test:e2e` (E2E build, 244 tests in 25 files): **244/244**, one clean run (1190 s).
- `npm run test:e2e` (E2E build, 236 tests in 24 files): **236/236** — one clean run.
- `npm run test:e2e:real-timers` (production build, 236 tests): **235/236**. The one failure (`panel.e2e.mjs`,
  "Settings → Permissions: a choice waits for Save…") passed **21/21** when `panel.e2e.mjs` was rerun alone under
  production timers, so it is the load flake these suites show on a busy laptop, not a regression.
- Earlier full runs on the same commit failed 4, then 2 tests (chat-history, panel, slow, slow-server); every one passed
  when its own file was rerun alone. No test failed twice.
- `npm run demo` (headed): **14/14**.
- Owner's Chrome (work profile, 0.9.0 unpacked): drag and drop with the drop-approval rule, canvas typing, a real Google
  Doc in a background tab (43 characters in 273 ms, Ctrl+B in 209 ms), div popups and consent walls (French, and a
  Le Monde-style deeply nested wall), `text_select` + Ctrl+B + the toolbar's Link, an iPhone 15 viewport read-back and all
  five page checks, style fixes applied per tab and per site with both guards refusing, hover, background by default and
  `browser_switch_tab` "show me".

## Latest results (2026-11-05, this machine, 0.8.5 with permissions, settings page and editor fixes)

- `npm run verify`: lint PASS (8 invariants), typecheck PASS, **376/376** (adds `permissions.test.mjs` 6, key-spec Shift
  table, tab-changes scroll/wording).
- 0.9.0 local build (2026-11-05): `npm run test:e2e` **212 tests, 211 passed** on the final code; the one failure (stress: parallel fills, a page timeout while the laptop was packing and installing) passed 13/13 when `stress.e2e.mjs` was rerun alone. Unit 411/411.
- `npm run test:e2e`: **203 tests**; one full run 199/203, the 4 failures were the upload tests still expecting the old
  per-file approval (attaching a file is preparation now, D-0.8-12); updated, `upload.e2e.mjs` 6/6. New cases: live
  Medium-shaped editor (title at the caret, body after, keystrokes only, "1. " → list, editor text never needs
  approval, icon-only buttons named), uploads through a hidden input and through an intercepted file chooser,
  permissions (Always allow on this site, Block wins, told when allowed), Settings page (sections, permissions saved,
  payments only Ask/Block), stale cursor removed, cursor follows a scroll.
- Owner's Chrome (work profile): a full Medium story drafted by the agent (title, subtitle, 11 headings, lists, bold,
  italic, 4 images with captions and alt text, 2 links, Medium saved it); httpbin "Submit order" asked as a payment
  (no Always allow); selenium.dev Submit: Always allow on this site, then no prompt; Deny refused; allowance removed →
  asks again; Settings page checked by the owner. Found and logged for 0.9: Settings Save/Discard, unsaved warning,
  dark-mode dropdown (docs/releases/0.9-backlog.md).

## Latest results (2026-11-04, this machine, 0.8.5 release commit df18c71)

- `npm run release:check` PASS (0.8.5, protocol 4); `npm run verify` **369/369**, lint PASS; `npm audit` 0
  vulnerabilities; `npm run license:scan` PASS.
- `npm run test:e2e` **191/191** in twenty-one files; `npm run test:e2e:real-timers` **191/191**; `npm run demo`
  (headed) 14/14 with the expected outcomes. CI green on Windows, macOS and Ubuntu.
- One earlier full run had a single load flake (`workflows.e2e.mjs`, "a page that no longer matches…"), which passed
  alone (5/5) and in both later full runs.
- Owner's Chrome (work profile, unpacked 0.8.5): Lexical playground (multi-block) appends and keeps the document;
  Wikipedia search shows suggestions while typing. Found there and fixed: Wikipedia swaps its search input on focus,
  and the read-back reported a kept fill as failed (now reads the focused field; `swap-on-focus.html` covers it).

## Latest results (2026-10-30, this machine, 0.6.1 UX work)

- **2026-10-30 — real-Chrome usability fixes K-7…K-10:** `npm run verify` PASS (lint 8 invariants, typecheck,
  **302/302**); `npm run release:check` PASS (0.6.0, protocol 4; no version bump on this branch);
  `npm run build` PASS; `npm run test:e2e` **149/149** in twenty files (adds 4 `session-tabs.e2e.mjs` cases and 2
  approval-card cases; the redirect case now presses Done on the new page) — run in foreground groups, summed;
  `npm run demo` **14/14** headed. `ENGINE_VERSION` is 16. The session-tab suite's expectation deliberately changed:
  the tab on screen now closes at session end (K-7), so its tests expect `0` tabs, not a kept one.

## Latest results (2026-10-26, this machine, 0.3.0)

- **2026-10-26 — clickable rows, ambiguous waits, injected long-polls (D-30…D-32):** `npm run verify` **200/200**
  (adds `clickable-rules.test.mjs` and `request-filter.test.mjs`); `npm run test:e2e` **94/94** (adds
  `clickable.e2e.mjs`: 5 cases); `npm run demo` **13/13** headed. `ENGINE_VERSION` is 9.
- **2026-10-26 — hand-off prompt and live cursor:** `npm run verify` 187/187 on the branch (lint PASS, 8 invariants); `npm run
  build` PASS; `npm run test:e2e` **94/94** in one clean run (43 scenarios, including the five new hand-off and
  cursor cases above). `npm run demo` **14/14** headed (new step 7: the page's own **Your turn** card, visible in
  `artifacts/demo/step-7-page.png`). `ENGINE_VERSION` is 10 after merging D-30…D-32 (both branches had bumped it to 9). The two background-tab assertions
  that used to rely on the session tab never being brought forward now ask the harness to put the tab back
  (`stack.background()`), because a hand-off deliberately brings it to the front.
- **2026-10-26 — both merged:** unit **200/200**, E2E **99/99**, demo **14/14** headed; the cursor now stays parked while the session is idle (it goes on session end, Stop or a hand-off).
- **2026-10-26 — in-page feedback:** `npm run verify` 131/131; `npm run test:e2e` **89/89** in one
  clean run (an earlier full run lost the five side-panel library tests to a
  start-up race that was on main too, since fixed as D-29); all 38 scenarios pass, including the eight in-page-feedback cases under
  *Control feedback* above. `npm run demo` **13/13** headed. `ENGINE_VERSION` is 8.
- **2026-10-26 — Chrome auto-launch:** `npm run verify` **155/155** (adds 17 `chrome-launcher.test.mjs` and
  7 `autolaunch.test.mjs` cases); `npm run test:e2e` **80/80**. One run in between failed 7 tests while an orphaned
  test Chromium from an interrupted run was still consuming the machine; after closing it the suite passed.

- **2026-10-26 — native messaging host:** `npm run verify` **163/163** (adds native framing, a real
  host→bridge hello over stdin/stdout, host manifest/registry/doctor/client config against an injected
  runner, and an uninstall that removes the host); `npm run build` PASS; `npm run test:e2e` **80/80**.
  The E2E suite still pairs with a pasted token — Windows cannot register a host for a throwaway
  Chromium — so the automatic native path is a manual check in
  [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §2.
- **2026-10-25 — synthetic cursor:** `npm run verify` 131/131; `scenarios.e2e.mjs` 30/30, including
  the visible-tab cursor draw/remove test and the no-op "cursor is not a page change" check.
  One full-suite run was 80/81: the slow-form "no wait" timing assertion failed under load; the
  slow-site file then passed 6/6. `npm run demo` 13/13 headed.
- **2026-10-27 — replay reliability (0.4.0 P0-1…P0-3):** `npm run verify` lint PASS (8 invariants), typecheck
  PASS, **213/213** tests (adds `site-error-rules.test.mjs` 6 and 7 runner/validation cases in
  `workflows.test.mjs`); `npm run build` PASS; `npm run test:e2e` **105/105** in one clean run (adds
  `reliability.e2e.mjs` 4); `npm run demo` **14/14** headed.
- **2026-10-28 — real-site polish (PR #33):** `npm run release:check` PASS; `npm run test:e2e` **109/109** (adds the
  `repo-page.html` case to `reliability.e2e.mjs`). In the owner's Chrome, on the reloaded extension: Wikipedia
  (search fill + Enter + article), GitHub (`page_inspect`; the tab is named `Issues 94 (94)` and a click on that name
  opens Issues; a wrong name returns candidates), httpbin.org/forms/post (two fills, a radio, and "Submit order" held
  for approval) and DuckDuckGo (results + screenshot) all behaved as documented. Before the fix the tab was named
  `Issues94 (94)` and timeouts on GitHub blamed its language bar ("TypeScript: 44.3%") as a loading indicator.
- **2026-10-28 — session tabs (D-36, D-38, `feature/session-tabs`):** `npm run verify` PASS (236/236);
  `npm run test:e2e` **118/118** (adds `session-tabs.e2e.mjs`, 6 cases). Real-Chrome walkthrough in the owner's
  Chrome (example.com / .org / .net): main + 2 helpers in one group, a helper closed and back on the main tab, the
  main tab refused, the debugging bar gone after 60 s idle and back on the next action, all tabs closed on a clean
  exit, and a killed agent's tab closed after the 30 s grace period. The owner confirmed the bar and the tabs by eye.
  Real-workflow use continues.
- **2026-10-28 — debugger detach (D-35, `fix/debugger-detach`):** `npm run verify` PASS (one run hit a Windows
  `EPERM` removing the workflows test's temp dir in its `after` hook; the file re-ran 34/34); `npm run test:e2e`
  **112/112** (adds `debugger-detach.e2e.mjs`; its session-end case fails on the code without the fix). Headed check of
  the bar itself in the owner's Chrome still to do.
- **2026-10-29 — foundations check on main (`b8f8c18`…`029f3c0`)**: `npm run verify` 259/259; full `npm run test:e2e` **126/126**; `npm run demo` 14/14 headed. The run exposed D-45 (the harness's Chromium started a bridge on the real port 9334); fixed in PR #56 and re-checked (`panel` 9/9, `comment-mode` 2/2, nothing left on 9334). In the owner's Chrome (unpacked build `gienkao…`, after `restart-bridge` and `setup --no-clients`): doctor all PASS; a real MCP session navigated example.com, inspected it, listed 1 session tab and ended cleanly.
- **2026-10-29 — Comment mode, console/network, doctor checks** (PRs #42, #43, feature/console-network): `npm run verify` PASS (250/250); `npm run test:e2e` **122/122** in one clean run (adds `comment-mode.e2e.mjs` 2 and `devlog.e2e.mjs` 2).
- **2026-10-29 — 0.5.0 release (`v0.5.0`):** on `main` after PRs #36–#38: `npm run verify` PASS (236/236);
  `npm run test:e2e` **118/118** in one clean run (~13 min); `npm run demo` **14/14** headed; `npm run audit` 0
  vulnerabilities; `npm run license:scan` PASS. `npm run test:clients` not run.
- **2026-10-28 — 0.4.0 release (`v0.4.0`, `c972e76`):** `npm run release:check` PASS; `npm run test:e2e` **109/109**
  on the tagged commit (after PR #34). `release.yml` passed `release:check` on `windows-latest`, but its publish step
  failed with `E404` because npm Trusted Publishing is not configured for the package yet; the owner published with
  `npm publish` (2FA) and the re-run skipped the publish and created the GitHub release with the extension zip.
  `npm i browserzap@0.4.0` from the registry runs `--help`.
- **2026-10-28 — 0.4.0 release branch:** `npm run release:check` PASS (0.4.0, protocol 4); `npm test` **233/233**;
  `npm run test:e2e` **108/108**. The packed tarball (42 files, 214 kB, no source maps, no `pro/`) installed with
  `npm install -g` into a sandbox prefix and profile: `--help`, `setup --no-registry --no-clients` (helper launcher
  points into the installed package; extension copied to `<profile>\BrowserZap\extension`), the MCP server answered
  `initialize` (0.4.0) and `tools/list` (27 tools), and `uninstall` removed both. In the owner's Chrome on the free
  plan: `browser_status`, `browser_navigate`, `page_inspect`, `element_click` (navigated), `wait_for_state`,
  `screenshot_capture` and a missing-field `TARGET_NOT_FOUND` all behaved as documented, and a bulk run answered
  `FEATURE_REQUIRES_PRO` with "Pro is coming soon".
- **2026-10-27 — unattended runs (0.4.0 P0-4/P0-5):** `npm run verify` lint PASS, typecheck PASS, **230/230** tests
  (adds `background-runs.test.mjs` 6, `param-sets.test.mjs` 6, 5 runner cases in `workflows.test.mjs`);
  `npm run build` PASS; `npm run test:e2e` **108/108** (adds `unattended.e2e.mjs` 2 and the side-panel
  "Run for many" case in `panel.e2e.mjs`). One full run was 107/108: a `duplicates.e2e.mjs` case failed once
  under load and passed 9/9 alone and in the next full run.

- `npm run verify`: lint PASS (8 invariants), typecheck PASS, **163/163** tests.
- `npm run test:e2e`: **81/81** (30 scenarios + 13 stress + 5 workflow + 9 duplicate-content + 6 slow-site + 9 slow-server + 8 side-panel + 1 checker), Chromium 1243 headless (2026-10-26, after merging the synthetic cursor).
- Before the audit fixes: **71/71** (29 scenarios + 13 stress + 5 workflow + 9 duplicate-content + 6 slow-site + 8 side-panel + 1 checker).
- `npm run test:clients`: **Claude Code PASS (38 s), Codex CLI PASS (19 s)** with the full 24-tool surface (2026-10-22).
- `npm run compare:duplicates`: BrowserZap 10/10 correct and 0 wrong for every agent style; Playwright MCP and Chrome DevTools MCP 10/10 with a careful agent, 6/10 wrong clicks with a careless one (docs/TARGETING_COMPARISON.md).
- `npm run demo`: **13/13** headed steps after the tab-tracking fixes.
- Found and fixed by the stress pass: **D-20** (closing the last tab of a session's group made every later call
  open a new blank tab), **D-21** (the session silently switched to another tab of its group when the agent's tab
  closed or another group tab became active), **D-22** (`__proto__` / `constructor` / `toString` keys passed
  `additionalProperties: false`). See `docs/STATUS.md`.
- Not re-run this round: `npm run test:clients` (spends model calls; last PASS 2026-10-19 with 16 tools; the
  surface is now 24 tools) and `npm run benchmark` (no engine changes).

## Earlier results (2026-10-19, this machine)

- `npm run verify`: lint PASS, typecheck PASS, **46/46** tests (adds: an in-flight action fails at
  once when the extension disconnects).
- `npm run test:e2e`: **29/29**, Chromium 1243 headless. The About-link test asserts the
  background-tab click path (`clickVia: "dom"`); the key tests assert that the page receives key
  events in a hidden tab, Tab moves focus, and an approved Enter really submits (D-15).
- Headed key probe (D-15): before the fix the page saw no keydown at all for Escape/Tab/ArrowDown
  while each result said "Pressed …"; after it, all three arrive.
- `npm run demo`: **13/13** headed steps, including the checkbox in step 6 (`input: "dom"`); every
  screenshot and the animated GIF are in `artifacts/demo/`.
- `npm run benchmark`: **10/10** for all three tools on every task; writes `artifacts/benchmark.json`.
  BrowserZap medians after the second-pass fixes: navigate 181 ms, read 29 ms, click + verify 108 ms,
  form 54 ms, late field 53 ms from insertion to filled. `BENCH_HEADED=1 npm run benchmark` runs all
  three tools in visible windows and writes `artifacts/benchmark-headed.json` (also 10/10).
- `npm run test:clients` (earlier run): **Claude Code 2.1.303 PASS**, **Codex CLI 0.159.2 PASS** —
  both reported `TARGET_AMBIGUOUS` for the bare click and `completed` for the scoped one, and the
  page showed exactly one click.
- `npm run audit`: 0 vulnerabilities. `npm run license:scan`: PASS.

Fresh benchmark medians (10 runs per task, Chromium 1243 headless; the machine was under load, so
compare tools within one run): navigate **320 ms**, click + confirm **149 ms**, four-field fill
**115 ms**, read page **63 ms**. The late-field task reports **1800 ms** in BrowserZap's hidden tab, but
that includes the fixture's own 1.2 s timer, which Chrome throttles by roughly 0.5 s in a hidden tab.
From the moment the field appeared to the finished fill, the medians were **BrowserZap 62 ms**,
Chrome DevTools 880 ms and Playwright 1782 ms. The full table and analysis are in
`docs/archive/PHASE_2_7_REPORT.md` §4.1 and `artifacts/browserzap-demo-report.html`.
