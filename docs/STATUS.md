## Unreleased changes

BrowserZap is moving to AGPL-3.0-only. The bridge includes workflow history, batch runs and reports. The plan, licence checks and device identifier are removed. Outside changes require owner review. See [Contributing](../CONTRIBUTING.md).

## Previous release snapshot

# BrowserZap — status

**22 December 2026 · 0.9.3 in review.** The audit and module splits are complete on `feature/perf-wave2`.
Follow-up fixes cover control persistence beyond 20 sessions, incomplete emulation resets, completion notices
on stdin close and Windows uninstall isolation. See [review handoff](../progresupdate.md) for checks and pending release steps.
The published version remains 0.9.2.

**0.8.6 (2026-11-06, npm only):** the companion drops `"os": ["win32"]` so it installs on macOS and Linux; Windows, Linux (2026-11-06) and macOS (2026-11-07) are tested on real machines. The store extension stays 0.8.5. The site says Windows, macOS and Linux everywhere and has setup by AI prompt (PR #85, #88).

**Repository housekeeping (2026-11-26):** one working folder, `D:\projects\browserzap` (renamed from `D:\projects\Browsio`), and one branch, `main`, locally and on GitHub. Every other branch had merged and was deleted; the `Browsio-0.9` worktrees and the `browserzap-wt`, `browserzap-builds`, `browserzap-backups` and `bz-wt` folders were removed. A bundle of every branch and tag from before the cleanup is in `artifacts/backups/` (ignored), next to the 2026-11-02 one. The submitted 0.9.1 store zip (`browserzap-extension-0.9.1.zip`) and its `.sha256` are in the repo root (ignored), with the earlier store zips.

**Living document.** Last updated **2026-12-14** · **0.9.2 released (2026-12-14)**: perf wave 1 (faster navigation, clicks that return with their result, the in-page hit guard, `form_fill`, click variants, ending a task with `browser_close_tab`; 55 tools, protocol 4, no new permission) merged to `main` in #103, the Chrome Web Store published the extension on 2026-12-12 (submitted 2026-12-11; store package sha256 `38e404d8…4b3462`), the manual Release run tagged `v0.9.2`, created the GitHub release with the same zip and published npm `latest` 0.9.2 through Trusted Publishing, and browserzap.com was deployed on 0.9.2 (CHANGELOG 0.9.2). Record [store/0.9.2/LISTING.md](store/0.9.2/LISTING.md). **0.9.1 released (2026-11-27)**: merged to `main` in #96 (`3c61023`), the Chrome Web Store published the extension (store package sha256 `43490c7c…4b2580`), the manual Release run (D-0.8-13) tagged `v0.9.1`, created the GitHub release with the same zip and published npm `latest` 0.9.1 through Trusted Publishing, and browserzap.com was deployed on 0.9.1. Record [store/0.9.1/LISTING.md](store/0.9.1/LISTING.md). **0.9.0 released (2026-11-13)**: the Chrome Web Store published it
(record docs/store/0.9.0/LISTING.md, package sha256 `14b0a482…79205`), the manual Release run (D-0.8-13) tagged `v0.9.0`,
created the GitHub release with the same zip and published npm `latest` 0.9.0 through Trusted Publishing, and
browserzap.com was deployed on 0.9.0. Protocol 4 · free (early access). **Next:** perf wave 2 (plan written 2026-12-14, waiting for the owner's go; scope: the time lost before the extension starts a call, busy-page clicks, `press_key` early return, close-all and note-order tidy-ups; local working records in `artifacts/perf-wave2/`), then 0.10 and the Pro groundwork
([ROADMAP_1.0.md](ROADMAP_1.0.md)). Update this file whenever a phase, gate or decision changes. Earlier detail:
[archive/PHASE_2_7_REPORT.md](archive/PHASE_2_7_REPORT.md) (2026-10-19).

---

> **0.7.0 public launch (owner decision 2026-11-02).** The store ships the extension (**Public, 0.7.0 published 2026-11-02**); npm ships the
> bridge only; the release pipeline goes store first and npm behind an approval. Brief, findings F1–F14 and the
> launch-day order: [reports/browserzap-extension-npm-split-plan.html](reports/browserzap-extension-npm-split-plan.html).
> What is in it: §2c. The roadmap's unstarted items move after the launch ([ROADMAP_1.0.md](ROADMAP_1.0.md) §0.7.0).

> **0.8.0 (internal) built 2026-11-02** on `integration/0.8`, installed on the owner's machine from a locally packed
> tarball, never published: workspaces and several agents, no duplicate tabs after a restart, chat (internal, Pro),
> approval card placement, gold Lucide cursor, faster/sharper browser tests, cleanup. Notes:
> [releases/0.8.0-internal.md](releases/0.8.0-internal.md); user-facing draft for the next public release: CHANGELOG.md.

## 1. Where the plan stands

| Phase (plan §5) | Status | Evidence |
|---|---|---|
| 0 Audit & baseline | Done, except the upstream benchmark (M18) | archive/PHASE_0_REPORT.md |
| 1 Fork, setup, health | Done | archive/PHASE_1_REPORT.md; `npm run health` (8 checks) |
| 2 Stable tool contract | Done | TOOL_CONTRACT.md: 26 tools, 22 error codes (protocol 4 added Chrome profiles) |
| 3 Deterministic engine | Done | `src/engine/page-engine.ts`; 30 scenario + 13 stress + 9 duplicate-content E2E tests |
| 4 AI fallback / Stagehand | **Not started** (decision §5.1) | ADR-004 |
| 5 Handoff, policy, workflows | **Done** (workflows added 0.3.0) | WORKFLOWS.md, ADR-005, `workflows*.test.mjs`, `workflows.e2e.mjs` |
| 6 Clients, packaging | **Done for install and packaging** (M17): clean install, upgrade from a pre-rename install, uninstall/`--purge` and the release package are tested; two clients verified (16-tool surface) | `tests/install.test.mjs`, `tests/release-package.test.mjs`, RELEASE.md |
| 7 Security & release readiness | **Partial:** threat model updated, release + rollback procedure written; **0.4.0 published to npm and tagged** (2026-10-28), **0.5.0** (2026-10-29, the first release published by `release.yml` through npm Trusted Publishing), 0.5.5–0.6.1 since; **store item approved** and the 0.7.0 store-first pipeline built (§2c) | SECURITY.md, RELEASE.md |
| 8 Pro monetisation | **Seam built** (licences, gate, Pro package with 4 features); payments and pilot not started | PRO.md, ADR-006 |

Milestones (plan §14): M1–M9, M12–M17 met; **M13 (workflow save/replay) met in 0.3.0**; **M17 (install, reconnect,
upgrade, uninstall tested) and M19 (release/rollback docs) met 2026-10-23**; M10, M11, M18, M20 open.

## 2a. Released in 0.5.5 (2026-10-30; ROADMAP_1.0.md)

> **Released 2026-10-30 as 0.5.5** after the owner's real-Chrome check (14/14 checks and Comment mode passed; uploads
> and downloads parked as K-1…K-3, docs/archive/REVIEW_LATER.md). The Chrome Web Store build (`bbnmhaonicbmljhbahimpgfafbjoijpe`)
> is still in review; no new package was uploaded during review. History of the lock that held this work back:
>
> **(Was) Locked: built, not tested by the owner. Not released.** Owner decision 2026-10-29: the Chrome Web Store account is
> still being verified, so there is no store extension id and no end-to-end test in production yet. Everything in
> this section is merged to `main` with CI and the real-Chromium E2E suite green (122/122), but has **not** been
> checked in the owner's Chrome or from the store. **No `v*` tag and no version bump until the owner has tested it**
> — publishing to npm was a tag push then; since 2026-11-05 it is the manual Release run (`release.yml`, Trusted Publishing). npm `latest` stays 0.5.0.
>
> To test later (owner): reload the extension; Comment mode end to end with a real agent (`feedback_get`);
> `page_console` / `page_network` on a real app; `browserzap doctor` and `restart-bridge`; the store build once the
> item id is known (set `STORE_EXTENSION_ID`, docs/RELEASE.md §3b; the id is shown on a draft item, in the dashboard
> URL `…/devconsole/<publisher>/<item-id>/edit`).

| Area | Change |
|---|---|
| Comment mode | Side panel → **Comment on this page**: click elements, write notes, add images, send the batch; the agent reads it with `feedback_get` (element, component + source file on dev builds, screenshot with sensitive fields covered). docs/COMMENT_MODE.md, PR #42 |
| Debugging tools | `page_console` (console calls, exceptions, browser messages; Runtime domain only on request) and `page_network` (requests with status, timing, size, failures; no headers or bodies) |
| Doctor | Moved Node, Chrome enterprise policy, a bridge with another secret; `browserzap restart-bridge` (PR #43) |
| Store package | Release zip without the manifest `key`; room for the store build's id (PR #40) |
| Edge | Setup registers the helper for Microsoft Edge too (HKCU key; Edge folders on macOS/Linux); doctor checks it. Not tried in a real Edge yet; auto-launch opens Chrome only |
| File upload | `file_upload`: one local file to a file input, approval naming the file every time, path checked by the MCP server, verified on the input |
| Website | browserzap.com refreshed 2026-10-29: no more "coming soon"; 0.5 on npm; 12-page docs (getting started, how it works, tools, Comment mode, workflows, console/network, uploads, profiles, platforms, configuration, troubleshooting, changelog) with next-release features marked; new pricing model; sitemap.xml; llms.txt. Deployed with `npm run deploy:site` |
| Downloads | `browser_downloads` and a note on the click that started one; the MCP server watches the Downloads folder (registry known folder, `BROWSERZAP_DOWNLOAD_DIR`), so no `downloads` permission and no new store review |
| Tools | 34 (adds `browser_downloads`, `file_upload`, `feedback_list`, `feedback_get`, `page_console`, `page_network`) |

## 2a-1. 0.6.0 in progress (2026-10-30)

| Area | Change |
|---|---|
| Wait kinds | `wait_for_state` gains the resolver vocabulary: `actionable` (visible, enabled, uncovered and stable — the same click point on two consecutive checks), `indicatorGone` (no visible spinner or "Loading…"), `networkQuiet` (no tracked request in flight, 500 ms quiet) and `requestDone { method?, pathContains }` (path only, `*` is the recorder's id wildcard; a 4xx/5xx or a failed request stops the wait at once with `POSTCONDITION_NOT_MET`). A page that repeats one request at a regular interval is learned as **polling** per tab and never counts as busy; analytics/telemetry hosts are ignored the same way. The new kinds report `notReady` and stop early with `stalled: true` only when the condition has not moved for `STALL_MS` (3 s) **and** nothing is in flight (a pending request, a spinner or a present-but-unusable target keeps the wait alive to its budget); the original kinds keep their full budget. The page engine is untouched by the wait kinds themselves. Shared limit `STALL_MS` is contract-tested. `tests/e2e/wait-kinds.e2e.mjs` (8), plus a `request-filter` case |
| Resolver registry | `bridge-server/resolvers.js`: an ordered, pure registry for `expectation_unmet`, `click_no_effect`, `target_not_ready`, `target_late`, `api_pending`, `still_rendering`, plus `SITE_ERROR` and lost-context pass-throughs. Each declares its safety class, wait and budget; the budget chain applies the learned p95, patience, a cap and the ceilings. Forbidden codes, non-transient codes (a bad argument cannot clear up) and consequential steps are never auto-resolved; a click is repeated only when it provably did not run or under `click_no_effect`'s narrow rule. Bridge bounds: `MAX_STEP_RESOLVE_MS` 45 s, `MAX_RESOLVER_ATTEMPTS` 2, `MAX_INPLACE_CLICK_RETRIES` 2. `tests/resolvers.test.mjs` (20) |
| In-place retry | The runner asks the registry after a failed step or a click that changed nothing, waits through the normal `wait_for_state` path, and retries **the same step** — at most twice, never a group. Step records carry `resolved { by, attempt, waitedMs }` (the wait only, not the retried step) or `blocker { by, attempt }`; the summary says "Resolved N step(s) in place"; Pro reports and the batch carry `resolvedSteps`; a consequential click and a click that started a request are never repeated. `tests/workflows.test.mjs` (+4), `tests/e2e/resolver.e2e.mjs` (6: late handler, a row that arrives with a slow request, disabled until a slow API, click that started a request, a recorded expectation met and unmet) |
| Step profile | Run history becomes a value-free step profile: durations, settle time, blocker ids and whether they cleared (numbers and known ids only). Learned budget p95 × 1.5 after 3 runs; a blocker that appears in ≥ 60 % of the **last 10 runs** — a bounded ring of those runs' blocker ids — is waited for **before** acting (never one about what the step produces), and one that drops out of the ring stops being waited for, so a fixed site is no longer pre-waited (audit A6-07); a profile written before the ring loads unchanged as empty ring history. A resolver that matched ≥ 3 times and never cleared is skipped for that step; per-step `patience` (`fast`/`normal`/`patient`) and `maxWaitMs`, validated and in the `workflow_save` schema. Hints in `evidence.hints`; the saved workflow is never changed automatically. `tests/workflows.test.mjs` (+7, with promotion, demotion-after-a-fix and both old profile shapes, plus a value-free assertion) |
| Step expectations | The recorder saves what a step produced — a dialog that appeared (`appears`), the request it started (`request`: method + a path with id-looking segments replaced by `*`), and the settle time — and replay waits for it before calling the step done, using the recorded settle as that wait's budget (else the step's `maxWaitMs`, else 5 s; clamped to the shared limits — a bounded check, never a pause; audit A6-10). An unmet expectation is `POSTCONDITION_NOT_MET` with `expectationMet: false` and a summary that says what was missing; a click is never repeated for it. `expect` is validated (no refs, no values, bounded) and in the `workflow_save` schema. The page engine reports the open modal while an action is observed, so a dialog that opens after a request is still recorded (`ENGINE_VERSION` 15); the click evidence names the request it started (`requestStarted`, method + templated path). Tests: three runner cases plus the recorder, two more `resolver.e2e.mjs` cases |
| Resume at the failed step | A failed set records its last verified step (`checkpoint`). **Re-run failed** (side panel, `rerunFailed`, the CLI's report hint) starts each set at the step that failed when the page has not navigated since that checkpoint, otherwise at the nearest earlier `browser_navigate` — never step 1 unless that is the anchor. A resume at the failed step is only used after a bounded probe that its target is actionable on the page as it is now (a real `wait_for_state`, `RESUME_PROBE_MS` 3 s, values substituted); a probe that does not hold starts at the navigation anchor, and with no anchor the set fails `RESUME_UNVERIFIED` without acting (audit A6-09). The batch summary says how many resumed, and a resumed set records `startAt`; `resumeAtFor`/`resumePlan`/`probeResume` are unit-tested and the background-run, side-panel and two real-Chromium cases prove it |

## 2. What changed in 0.3.0

### The page asks you for the password, and the cursor stays (2026-10-26)

| Area | Change |
|---|---|
| Hand-off prompt | When an agent is refused a sensitive field (password, card, one-time code) or calls `task_pause`, the session pauses, the tab comes to the front and the page shows a **Your turn** card (closed shadow root, `alertdialog`) with the request ("Please type your password in the highlighted field, then press Done"), a pulsing ring on the field and focus in it. **Done** accepts only a trusted click and is out of the tab order, so the agent cannot press it; the side panel button does the same. The card is redrawn after a navigation or a tab switch and goes on hand-back. `task_resume` reports `fieldFilled` (never the value). The built-in `panel` workflow session keeps its own "Do step N yourself" flow |
| Live cursor | The marker no longer removes itself 900 ms after an action: it stays parked where the agent last acted, idle or not, and goes only on session end, Stop, a hand-off or a screenshot. In a text field it is a blinking caret at the end of the text; anywhere else an arrow |
| Tests | 5 new scenarios (password hand-off, Done ignores an untrusted click, prompt survives navigation, pause prompt without a field, parked cursor and caret). Demo is 14 steps (new step 7). `ENGINE_VERSION` 10 |

### In-page feedback: what the agent does, and a Stop button (2026-10-26)

| Area | Change |
|---|---|
| Cursor | Now also for fills (field outline, label `type`), selects (`select`) and keys (`press Enter`). Labels name the target (`click · Save`, max 24 characters); a sensitive field gets no name. Never shows a typed value. Skipped for hidden tabs and DOM-dispatch paths, respects reduced motion |
| Agent in control | Thin animated border and a `BrowserZap · agent working` pill with **Stop** while a session acts on the tab. Stop accepts only a trusted click (`isTrusted`), only from the tab that session is acting on, and takes control exactly like the side panel (agent gets `CANCELLED`, then `USER_ACTION_REQUIRED`). A pulsing ring marks the element waiting for approval |
| Safety of the overlays | One shared closed-shadow-root layer (`src/engine/overlay.ts`, `indicator.ts`); ignored by change tracking, by the cover hit test and by snapshots, hidden before `screenshot_capture`. Two defects found and fixed in testing: the pill made a control beneath it look covered, and the agent's own click landing on the pill pressed Stop. `ENGINE_VERSION` 8 |
| Tests | 8 new scenarios incl. a button pinned under the pill and an untrusted `el.click()` on Stop that does nothing |

### Chrome opens itself on the first call (2026-10-26, docs/AUTO_LAUNCH.md)

| Area | Change |
|---|---|
| MCP server | A browser tool with no connected Chrome profile opens the user's own Google Chrome once (normal profile, no debug port or automation flags, `--profile-directory` only when `BROWSERZAP_PROFILE` is set), sends an MCP progress message and polls (one 20 s budget, `CHROME_LAUNCH_WAIT_MS`) until the extension connects, then runs the call. Chrome running but no extension: 3 s, then `EXTENSION_NOT_CONNECTED`. No Chrome installed: `CHROME_NOT_FOUND`. Local tools and `browser_status` never launch. Opt-out `BROWSERZAP_AUTO_LAUNCH=0` |
| `bridge-server/chrome-launcher.js` | Finds Chrome (App Paths registry, then Program Files and LocalAppData), detects a running Chrome, launches detached and visible. Every OS call injectable |
| Status | `browser_status` reports `evidence.autoLaunch { enabled, launched, launchedAt }`. The connected-profile check is shared for 1 s across parallel calls (30 at once otherwise tripped the bridge rate limit) |
| Tests | `chrome-launcher.test.mjs` (17), `autolaunch.test.mjs` (7, fake launcher). Every test stack opts out, so no test can open the real Chrome |

### Native messaging host and one-command setup (2026-10-26, ADR-010)

| Area | Change |
|---|---|
| Pairing | Setup registers a Chrome native messaging host `com.browserzap.bridge` (HKCU, no admin). On a fresh install the extension asks it for the bridge port and token, so nothing is pasted and the ADR-009 first-run window is not needed. The host only starts the bridge and hands over the key; the authenticated loopback WebSocket stays the only data channel. Without the host, the old polling + auto-pair path still works |
| Stable extension id | Public key in `src/manifest.json` gives id `gienkaoaimdjmcjdejjanmbkpfakmkno` for unpacked and store builds. The private key is at `%USERPROFILE%.browserzap-extensionkey.pem`, outside the repository: **back it up**; losing it changes the id |
| CLI | `browserzap setup` (host + opt-in MCP entries for Claude Code, Codex CLI, Cursor, only after y or `--yes`), `browserzap doctor`, `browserzap uninstall` (also removes the host) |
| Side panel | Shows `Run: npx browserzap setup` when the host is missing; token paste moved to Settings as a fallback |
| Tests | `tests/native-host.test.mjs`, `tests/setup.test.mjs`, `tests/install.test.mjs`; all sandboxed (never the real registry or client configs). The native path in real Chrome is a manual check (REAL_CHROME_TESTING.md §2) |

### Synthetic cursor (2026-10-25)

| Area | Change |
|---|---|
| `src/engine/cursor.ts` | **New.** Visual-only overlay in a closed shadow root: a small arrow glides 90–240 ms to the resolved point, presses, and leaves a 420 ms ripple and a compact "click" label. It removes itself 900 ms after the last action, respects `prefers-reduced-motion`, and is skipped for hidden tabs |
| Click path | `src/actions/input.ts` draws it only on the trusted path (visible tab), after the debugger is attached and before `Input.dispatchMouseEvent`. `screenshot_capture` hides it before capturing |
| Change tracking | `src/engine/changes.ts` ignores the overlay host, and the click baseline is taken after the glide, so the cursor can never be mistaken for a page change. `ENGINE_VERSION` is 7 |
| Tests | `scenarios.e2e.mjs`: a visible-tab click draws and removes the host; a button with no listener still reports `noObservableChange`. 81 E2E tests total (30 plan scenarios) |

### Install, upgrade, uninstall and release (2026-10-23, M17/M19)

| Area | Change |
|---|---|
| `--uninstall [--purge]` | **New.** Removes the installed extension copy; `--purge` also removes the config folder. Non-interactive, prints every path it removed, and refuses a drive root, a folder containing the home or working directory, or a folder holding no BrowserZap data — a wrong `BROWSERZAP_HOME` cannot delete anything else |
| `--extension` | Syncs instead of copying: files an older version left in the install folder are removed, so an upgrade mirrors the build. A missing pre-built extension now exits 1 instead of looking like success |
| `npm run release:check` | **New gate:** version + protocol agreement across `package.json`, `src/manifest.json`, the built manifests and both protocol constants, then `verify`, `build` and the package check |
| Release package | `npm pack` ships `bridge-server/`, `extension/`, README, `LICENSE` (**added** — `files` promised it but no file existed), `LICENSE-UPSTREAM` and THIRD_PARTY_NOTICES. `tests/release-package.test.mjs` fails if Pro, tests, docs, source, secrets, keys, workflows or logs appear |
| Tests | `tests/install.test.mjs` (9) and `tests/release-package.test.mjs` (3), all in a sandbox home and config. The legacy `Browsio` folder migration is exercised end to end with a genuinely signed licence |
| Docs | New [`RELEASE.md`](RELEASE.md) — version bump, build, pack, tag, upgrade, uninstall, rollback including `npm run bridge:restart`; README § *Upgrading and uninstalling*; TROUBLESHOOTING §20 |

### Several Chrome profiles (2026-10-23, protocol 4)

Each Chrome profile's BrowserZap can connect at once; an agent session is bound to one profile (`browser_list_profiles`,
`browser_select_profile`, `BROWSERZAP_PROFILE`), and with several connected and none chosen, actions fail with
`PROFILE_REQUIRED` instead of guessing. Side-panel runs act in their own profile. docs/MULTI_PROFILE.md.

### Unattended batches (2026-10-23, AU-19)

Batch runs (`paramSets`) no longer stop at the first failure; each set that needs attention is reported with its
failed step, target, error, likely cause and how to rerun it (`npm run runs`). WORKFLOWS.md §5a.

### Audit 2026-10-22: security, bugs, performance, slow servers

31 findings (AU-01…AU-32), tracked one by one in **[AUDIT.md](AUDIT.md)**, with the visual report in
`reports/browserzap-audit.html`. Fixed so far:

| Phase | What changed |
|---|---|
| 1 Cleanup, no behaviour change | One `poll()` for every wait; browser-actions split into modules; one action client for agent and side panel; shared limits with a contract test; one bridge probe |
| 4 Security and hygiene | Screenshots kept on the device with 7-day / 200-file retention; an updated MCP server replaces an outdated bridge itself and background bridges log to a file; one sensitive-word list; higher extension rate limit; faster session log; cached workflow list; versions from package.json; legacy storage keys migrated; approvals moved out of the service worker |
| 3 Slowness diagnostics | Every slow or failed wait says `likelyCause` (server_slow names the request it waits for); MCP progress notifications; safe retries and learned timeouts in workflows; live tickers no longer fake a click's effect; cheaper polling; a click's `timeoutMs` is one budget |
| 2 Slow-server reliability | Waits up to 120 s; per-call deadlines; navigation bounded and usable at DOMContentLoaded; HTTP 4xx/5xx reported with `httpStatus`; busy pages retried; approval time excluded from the run limit; cancel during reconnect honoured. New `slow-server.e2e.mjs` (6 tests that all failed before) |

30 of 32 fixed. Open: AU-19 (your decision on names in the session log) and the rest of AU-30 (split page-engine.ts). See AUDIT.md → *Pending*.

### Features

- **Saved workflows (free core):** `workflow_record`, `workflow_save`, `workflow_list`, `workflow_get`,
  `workflow_run`, `workflow_delete`. Replays go through the live tool path, are confined to the recorded origins,
  verify recorded postconditions, and stop at the first unverified step with a concrete way to continue.
- **BrowserZap Pro seam:** offline Ed25519 licences with a 14-day grace period (`bridge-server/entitlements.js`); one
  gate (`FEATURE_REQUIRES_PRO`) in the MCP server; licence CLI (`--license`, `--license-status`,
  `--license-remove`); plan in `browser_status` and `npm run health`; seller-side issuer
  (`pro/scripts/issue-license.mjs`).
- **`@browserzap/pro` (proprietary, `pro/`):** workflow version history and restore, bulk runs (≤ 50 parameter sets),
  local run reports, unlimited workflows (free: 10).
- **Lint INV-7** (no network or licence code in the extension) and **INV-8** (Pro never ships in the core package).

### Defects found by the stress pass, all fixed

| # | Defect | Impact | Fix |
|---|---|---|---|
| D-20 | When the last tab of a session's tab group closed, Chrome deleted the group; `adoptTab` then failed to group new tabs into the dead group id, silently | **Every following call opened another blank tab** and failed with `UNSUPPORTED_PAGE`; navigation succeeded on one tab and the next call ran on another | Grouping into a dead group starts a fresh group (`service-worker.ts` `adoptTab`) |
| D-21 | When the agent's tab closed, or another tab of its group became active (user click, or Chrome's auto-activation after a close), the session moved to that tab without telling the agent | A name-based click could land on a **page the agent never chose** | The next page action fails once with `NO_ACTIVE_TAB` and does nothing; navigate, new tab and switch tab remain allowed (`tabNotice`) |
| D-22 | The argument validator looked parameter names up through the prototype chain | `__proto__`, `constructor`, `toString`… passed `additionalProperties: false` and were forwarded to the extension (no pollution, but a contract hole) | Own-property lookup (`Object.hasOwn`) in `tools.js`; regression assertions in `contract.test.mjs` |

### Fix: found in the first real-site test (2026-10-26)

| # | Defect | Fix |
|---|---|---|
| D-30 | An account picker whose rows are plain `div`s with `cursor: pointer` and a click handler could not be targeted: the row has no role, so `element_click` by its text gave TARGET_NOT_FOUND | `clickable.ts` / `clickable-rules.ts`: visible, enabled, non-semantic elements that look clickable (pointer cursor, `onclick`, `tabindex>=0`) and hold text are listed as `role: "clickable"`, outermost region wins; text inside such a region resolves to the region. Ambiguity, modal scoping, risk and verification unchanged. `clickable.e2e.mjs` (5 tests) |
| D-31 | `wait_for_state` on an ambiguous target polled until TIMEOUT | The wait stops on the first ambiguous observation and returns TARGET_AMBIGUOUS with the candidates |
| D-32 | The slow-page diagnosis blamed an antivirus long-poll injected into every page (`…/longpooling`) | `request-filter.ts`: security-suite hosts, extension schemes, EventSource/WebSocket and long-poll paths are not tracked as page requests |
| D-33 | On the real site the account rows give no hint at all (no pointer cursor, no `onclick`, no tab stop: the handler is React-only), so D-30 did not see them and the click by text was TARGET_NOT_FOUND | Last-resort `text` tier (`plainTextMatches`): the visible element whose own text is exactly the target, outside any control and header cell; a table row or list item holding no control is the target, otherwise the element itself and the click bubbles. Inside the open modal and `within`, unique or TARGET_AMBIGUOUS, effect verified. `ENGINE_VERSION` 11. `plain-rows.html` + 2 E2E cases; verified live: AP-10172 row 231 ms, Change Account switched the account |

### Fix: replay faster than the site — D-34 (2026-10-27, 0.4.0 P0-1…P0-3)

| # | Defect | Fix |
|---|---|---|
| D-34 | A saved workflow on a React admin app clicked "Select an Account" ~1–2 s before the app's API was ready; the app rendered **its own 500 page**, the click reported "the page changed" (it had), and no retry could help because the error page is terminal. Bulk run of 5 accounts: **0/5**. The same steps by hand, or with a 3 s pause, worked (selector opened in 9 ms) | **`SITE_ERROR`**: the engine flags a site error page conservatively (`site-error-rules.ts`: h1 status 404/500/502/503/504, a known phrase in an h1/h2, or a body phrase plus a 5xx from the page's own XHR/fetch). A click, key press or navigation that lands on one returns `ok: false, code: SITE_ERROR` (+ `likelyCause: site_error`, `evidence.siteError`) instead of a success; `page_inspect` reports `snapshot.siteError`; a failed wait on one says `likelyCause: site_error`. `ENGINE_VERSION` 12. **Settle** before every acting call: no tracked request in flight for 500 ms, at most 5 s, a bounded poll — a quiet page pays one in-memory check (`settle.ts`). **Step-group recovery** in the workflow runner: on `SITE_ERROR`, or a missing/timed-out target right after a page-changing click, repeat from an anchor (the last navigation for a site error) after 2 s then 5 s, at most twice per run; never a range holding an approval-gated, non-reversible or sensitive step (`retrySkipped` + "Not retried: …"). Explicit per-step `waitBeforeMs` (0–30 s) / `pace` / `retry { from, attempts, backoffMs, before }`, validated and bounded; ADR-007 amended for that one deliberate exception. Fixture `slow-api.html`; `tests/e2e/reliability.e2e.mjs` (4 cases, incl. 5/5 bulk with recorded recoveries) + `tests/site-error-rules.test.mjs` (6) + runner/validation tests |
| D-35 | Chrome's "BrowserZap started debugging this browser" bar never went away: nothing ever called `chrome.debugger.detach`, so every tab the agent had clicked in stayed attached after the session ended, after the bridge went down and while the person typed a password in a hand-off | `detachDebugger` (`src/actions/debugger.ts`): `cleanupSession` detaches every tab of the session (session end and bridge disconnect); taking control and every hand-off detach the tab; a tab with no agent action for `DEBUGGER_IDLE_MS` (300 s) is detached, never in the middle of an action (`holdDebugger` / `releaseDebugger` around each call). The next action attaches again. `tests/e2e/debugger-detach.e2e.mjs` (3 cases; the session-end case fails without the fix) |
| D-36 | Every conversation left its tabs behind: `cleanupSession` ungrouped them and left them open, on session end and on bridge disconnect, so tabs piled up | A session's tabs **close** when it ends; a tab the person is looking at or typing in (open hand-off) is ungrouped and left open instead. A clean MCP exit says goodbye (`session_end`) and ends at once; a dropped connection is kept `SESSION_GRACE_MS` (30 s) by the bridge and the extension in case the same session reconnects (`tests/e2e/session-tabs.e2e.mjs`) |
| D-39 | Owner's side panel stayed grey on 2026-10-29: a bridge with a different pairing secret held port 9334 and the native host only logged `bridge_not_verified` (4003); `doctor` said "listening, but unauthorized" with advice that did not help | `doctor` names a bridge with another secret and offers the new `browserzap restart-bridge`; also checks the launcher's Node path (fnm/Volta/nvm switches) and Chrome enterprise policy (PR #43) |
| D-40 | `tests/native-host.test.mjs` wrote port-9555 entries into the owner's real `%LOCALAPPDATA%\BrowserZap\logs` (in-process `handleRequest`) | The test sets a sandbox `BROWSERZAP_HOME` (PR #43) |
| D-41 | `slow-server.e2e.mjs` held a 50 s API wait to ≥ 45 000 ms, which is 50 s minus the ≤ 5 s settle by design: it passed on main by a hair and missed by 36 ms with Comment mode | Asserts what it means: the wait outlived the old 20 s cap, the call the old 45 s cap (PR #42) |
| D-42 | On Linux the stale-bridge replacement (and `restart-bridge`) never found the old bridge: `ps -o comm=` names Node's main thread "MainThread", not "node". Found by the new macOS/Linux CI | `probe.js` checks the process command line (`ps -o args=`); CI runs verify on macOS and Linux (PR #47) |
| D-43 | `BROWSERZAP_PROFILE` is a profile name ("Work") for the MCP server, but auto-launch passed it as `--profile-directory`, so Chrome created a new empty profile without logins or the extension | `resolveProfileDirectory` maps the name to its folder via Chrome's Local State; unknown names launch without the flag |
| D-45 | **Root cause of D-39.** The E2E harness set a sandbox `BROWSERZAP_HOME` and launched its Chromium without the test bridge port. That Chromium loads the real extension id, finds the native helper registered on the machine, and started it on the sandbox secret and the real port 9334 — a bridge that outlived the run and blocked the owner's own Chrome from pairing (seen 2026-10-29, twice, both during test runs) | The harness passes `BROWSERZAP_BRIDGE_PORT` (and `BROWSERZAP_HOME`) to its Chromium, so the helper finds the test bridge |
| D-44 | User-facing messages (side panel, extension errors, agent next steps) pointed npm users to source-only commands: `npm run health`, `npm run bridge`, `npm run bridge:restart`, `npm run build` | All point to the CLI (`browserzap doctor`, `restart-bridge`, `--print-token`, update steps); the native host reports `bridge_foreign` and the side panel shows the fix |
| D-46 | In the owner's Chrome a native dialog stalled the session: a click on a "Choose file" control opens the OS file picker, and Chrome's "Ask where to save" setting opens "Save as" for downloads; nothing can answer either | File picker: intercepted during agent clicks and key presses (`Page.setInterceptFileChooserDialog`), reported as `evidence.fileChooser` with `file_upload` as next step. Downloads: an extension may not set the download behaviour (browser-level command), so doctor and `browser_downloads` detect `prompt_for_download` in Chrome's Preferences and say how to turn it off |
| D-38 | A side trip's tab was never closed (there was no tool to close one), tabs the site opened were not tracked, and nothing distinguished the task's tab from the rest | Main and helper tabs: `browser_close_tab` (helpers only, back to the main tab), tabs the site opens from a session tab adopted as helpers, `MAX_SESSION_TABS` 5 (the least recently used helper makes room), `MAX_IDLE_TABS` 3 after `TAB_TRIM_IDLE_MS` (2 min) idle, one-line notes in the agent's next result, MCP instructions: navigate the main tab for a new task |
| D-37 | A recorded step that does not work was not waited on and retried in place: retries between steps were the fixed pauses 2 s / 5 s, a click was never retried in place (so recovery replayed a group from an earlier anchor — the "goes back to step 1" the owner saw), waits were one-size-fits-all, a step had no record of what it was supposed to produce, and **Re-run failed** started every set at step 1 | **Resolver engine (0.6.0, free, replay only).** `bridge-server/resolvers.js` classifies a failed step or a click that changed nothing (`expectation_unmet`, `click_no_effect`, `target_not_ready`, `target_late`, `api_pending`, `still_rendering`; `SITE_ERROR`/lost-context pass through to the 0.4.0 group recovery), the runner waits for the blocker as a real `wait_for_state` (new kinds `actionable`, `indicatorGone`, `networkQuiet`, `requestDone`), then retries **the same step** — at most twice and 45 s per step, never a group. AU-08 holds: only a reversible click with no observable change **and no request started** is repeated, and a consequential or approval-gated step or a sensitive fill is never repeated. Recorded expectations (`expect { appears, request, settleMs }`, ids templated) make replay wait for what a step produced. The run history becomes a value-free step profile (learned budgets, promotion, demotion, `patience`/`maxWaitMs`); **Re-run failed** resumes at the failed step. ADR-012; `tests/resolvers.test.mjs` (20), `tests/workflows.test.mjs` (+9), `tests/background-runs.test.mjs` (+5), `tests/e2e/{wait-kinds,resolver}.e2e.mjs` (8 + 6) and two `unattended.e2e.mjs` resume cases. Owner's real-Chrome pass still to do |

Evidence: the fixture reproduces the shape (dashboard first, in-app 500 inside the window) and the 5-set run
completes 5/5 with the first set's recovery recorded (`cause: "site_error"`, `from: 0`). Live calls pay nothing on a
quiet page (asserted). **Not yet re-run against the owner's real site** — that is the next real-Chrome check.

### Unattended runs: never stuck, a report, almost no agent (2026-10-27, 0.4.0 P0-4/P0-5)

| What | How |
|---|---|
| Optional steps | `onFail: "skip"` on a click, key, scroll or wait: missing / unusable / late → recorded as skipped, the run goes on. Never for a fill, select or navigation; an approval, a person's step, a policy refusal, ambiguity or a site error still stops it (WORKFLOWS.md §4.8) |
| Failure evidence | A step that finally fails leaves a screenshot (the normal `screenshot_capture` action, kept locally), its code, likely cause and site-error status. A safe step is retried after a dropped bridge connection, as after a timeout (§4.9) |
| Report | Each set in the batch report lists skipped steps, and for a failed step the screenshot path and site-error status. `workflow_reports { id }` returns one report |
| Background runs | `workflow_run { background: true }` → `runId` at once; `workflow_status` → one line, then a compact result (≤ 700 B per set); `cancel: true` or Stop on the page ends it; acting tools answer `TAB_BUSY` meanwhile. 27 tools (§5b) |
| Re-run failed | `workflow_run { rerunFailed: runId }`, side panel **Re-run failed**: only the sets that did not complete, from the start; values kept in memory only |
| No agent | Side panel **Run for many** (paste a CSV or a list) and `npx browserzap run <workflow> --params <csv/json>` |
| Notification | "19 of 20 done, 1 need attention" when a batch ends (internal `notify` action; counts only) |

Evidence: in real Chromium, 20 sets in the background took ~34 s and **3 agent calls** (start, one look, the result),
well under 6 KB; the set whose account did not exist was reported at step 4 with `TARGET_NOT_FOUND` and a real
screenshot on disk; after the account was created, `rerunFailed` completed it. The optional "Accept cookies" step was
skipped in all 20 sets without failing one (`tests/e2e/unattended.e2e.mjs`). The side panel ran a pasted 3-row list,
showed the failed row with its step and screenshot, and **Re-run failed** finished it (`panel.e2e.mjs`). Unit:
`background-runs.test.mjs` (6), `param-sets.test.mjs` (6), 5 runner cases.

**Live, owner's Chrome, dev.gonimo.app (2026-10-27), `browserzap run gonimo-switch-account --params` (5 accounts, no
agent):**

| Run | Workflow | Result | Notes |
|---|---|---|---|
| 1 | v2 as recorded | 2/5 completed, 3 need attention (~3 min) | Never stuck: every failed row was reported with step and screenshot and the next row ran. Cause seen on the screenshots: the row click landed while the search results were still redrawing, so **Change Account** switched nothing. Recovery went back to steps 8 and 7 inside the closed modal and the row was reported at step 7 |
| 2 | v3: `waitBeforeMs: 2000` on the row click | 4/5 completed (~2.7 min) | Row 1 stopped at step 4: the modal opened, but "Records per page" did not appear within the wait (site-side, first load) |
| 3 | v3, row 1 alone | 1/1 completed | |

Found and fixed in the same pass: a failed step's message in the run report repeated the parameter value
(`No element matches text="AA-…"`). Step messages and summaries now keep the `{{placeholder}}`.

Both follow-ups from this run were fixed on 2026-10-28: when a recovery's anchor is inside a dialog that has since
closed, the next retry starts from the first click that changed the page; and a retry that stops earlier than the
first failure reports that first failure (`failedStep`) with `replayStoppedAt` (WORKFLOWS.md §4.7).

### Fix: extension stuck offline after a reconnect (2026-10-26)

| # | Defect | Fix |
|---|---|---|
| D-29 | After a reconnect (pasting a token, changing the port), Chrome could hold the new WebSocket in CONNECTING while the previous one to the same address was still closing. Every 2 s poll saw "mid-handshake" and returned, so the extension stayed offline with no error. Seen as an intermittent E2E failure (5 side-panel tests, about 1 run in 5) | `websocket-bridge.ts`: a socket still CONNECTING after 5 s is dropped and the next poll opens a fresh one. The E2E harness also waits for the pasted token's reconnect before reading "connected", from the background state rather than the status dot. Side-panel suite 12/12 clean runs after the fix |

### Fix: stale bridge after an update (2026-10-22)

| # | Defect | Fix |
|---|---|---|
| D-28 | After updating, a bridge started earlier kept running the old code; the updated extension was refused ("this bridge speaks protocol 2, the client sent 3") and nothing told the person how to recover | `npm run bridge:restart` replaces an outdated BrowserZap bridge (node only; a current one is left alone); the side panel and `npm run health` name that command when they detect an older bridge |

### Phase 9: usable without an agent (2026-10-22)

| Item | Status |
|---|---|
| Side-panel workflow library: list, run with values, live progress, approve in place, Continue after a person's step, last result | **Done** (ADR-008, `bridge-server/panel.js`, protocol 3) |
| Teach by demonstration: record the person's own trusted clicks and typing, review, save | **Done** (`page-engine.ts` recorder, `workflow-panel.ts`) |
| Session log of every call and step, value-free, 14-day retention, `npm run logs` | **Done** (SESSION_LOG.md) |
| Side panel styled with Tailwind v4, compiled at build time (`npm run build:css`); 750 lines of hand CSS removed | **Done** |
| Real-Chrome check `npm run check:chrome` (9 checks incl. a person's approval and the page's automation signals) | **Done**: passes against the test browser; **you run it once in your Chrome** |
| Encrypted signing-key backup `pro/scripts/backup-signing-key.mjs` | **Done**: **you choose where to store the backup** |
| Register browserzap.com | **Done 2026-10-23** (DNS moving to Cloudflare; docs/DOMAIN_AND_HOSTING.md) |
| Automation-fingerprint benchmark `npm run bench:fingerprints`, public method in BENCHMARKS.md | **Done** |

### Slow sites, MCP compatibility, rename (2026-10-22, later)

| # | Item | Change |
|---|---|---|
| D-27 | Click, fill and select resolved their target **once**: a form rendered after a slow request, a button still disabled or under a spinner, or late `<select>` options failed at once with `TARGET_NOT_FOUND` / `TARGET_NOT_INTERACTABLE` | They now **poll** for the target (50 → 250 ms backoff, default 5 s, `timeoutMs` up to 20 s) and return as soon as it is ready. Only failures that can clear up are waited on. A click with no `expect` can watch longer for its effect (`timeoutMs`). Recordings store a longer `timeoutMs` for steps that were slow. ADR-007 |
| — | MCP compatibility | Protocol negotiation (2025-06-18 / 2025-03-26 / 2024-11-05), `title` + annotations on all 24 tools, empty answers for `resources/*`, `prompts/list`, `logging/setLevel`, config snippets for 9 clients. Checked with the official MCP Inspector CLI. MCP_COMPATIBILITY.md. *(26 tools since 0.3.0, 26 error codes since the `SITE_ERROR` addition in 0.4.0 and `RESUME_UNVERIFIED` in 0.6.0.)* |
| — | Rename **Browsio → BrowserZap** | Name conflict; candidates checked against `.com`, npm, GitHub and web. Existing installs keep their pairing (one-time folder move). NAMING.md |
| — | Docs | RESPONSIBILITY.md (who is responsible for what; destructive actions), design/RECORD_ONCE_REPLAY_MANY.md (repeat tasks across many sites, token budget), DEVELOPMENT_WORKFLOW.md (branch per feature/phase) |

### Duplicate-content targeting (found by the three-tool comparison, all fixed)

BrowserZap never hit a wrong element in the baseline run, but on real-world markup it could not always *name* the
right one. Method and full results: [TARGETING_COMPARISON.md](TARGETING_COMPARISON.md).

| # | Gap | Impact | Fix (`src/engine/page-engine.ts`) |
|---|---|---|---|
| D-23 | Table rows had no name unless they held a heading; `tr` was not even a container | Every "Edit" in a 300-row table had context "Team members"; `within: "Jordan Lee"` returned `TARGET_NOT_FOUND` | `tr` is a container; a row without a heading is named by its row header or first text cell |
| D-24 | Div-only cards (no heading, no ARIA) had no container at all | "Choose plan" on the "Pro" card could not be expressed | A repeated sibling (same tag + class, holds a control) is named by its first visible text |
| D-25 | Ambiguity returned at most 8 candidates | With 41 identical cards, the intended one (17th) was not listed, so the agent could not pick it | Up to 50 candidates, each with its context; the summary says when more matched |
| D-26 | An open modal did not limit targeting or snapshots | A background "Confirm" made "Confirm" ambiguous; on a 700-control page the dialog's buttons fell past the 400-element snapshot cap | While a modal is open only its controls are candidates and listed (`snapshot.modal`) |
| — | Optimisation | A scoped look at one row still cost a full page's headings | `page_inspect` `within` lists one part of the page, with that part's headings only (39 KB → < 4 KB for one row) |

Also: the engine is now reinstalled when its version changes (`ENGINE_VERSION` 2), so an updated engine can never
be shadowed by an old copy in a long-lived page.

One stress-test bug of my own was found and fixed along the way: closing a second `readline` interface paused the
shared stdout stream and made unrelated calls look hung.

### Verification (this machine, 2026-10-22)

| Command | Result |
|---|---|
| `npm run verify` | lint PASS (8 invariants), typecheck PASS, **84/84** tests |
| `npm run test:e2e` | **71/71**: 29 scenarios, 13 stress, 5 workflow, 9 duplicate-content, 6 slow-site, 8 side-panel, 1 real-Chrome checker (Chromium 1243 headless) |
| `npm run compare:duplicates` | BrowserZap 10/10 correct, 0 wrong for careful, careless and snapshot-first agents; Playwright MCP and Chrome DevTools MCP 10/10 careful, 3/10 careless with 6 wrong clicks each (TARGETING_COMPARISON.md) |
| `npm run demo` | **13/13** headed steps |
| `node scripts/demo-report.mjs` | report regenerated |
| Licence CLI | issue → activate → status → forged token refused → remove, checked by hand |
| `npm run test:clients` | Claude Code PASS, Codex CLI PASS with all 24 tools |
| `npm run benchmark` | not re-run (no engine changes) |

### Verification (this machine, 2026-10-23 — install, upgrade, uninstall, release)

| Command | Result |
|---|---|
| `npm run verify` | lint PASS (8 invariants), typecheck PASS, **123/123** tests (9 install/upgrade/uninstall, 3 release-package) |
| `npm run release:check` | version 0.3.0 in `package.json`, `src/manifest.json`, `dist/chrome` and `extension/`; protocol 4 on both sides; verify + build + package check PASS |
| `npm pack --dry-run` | 32 files: `bridge-server/`, `extension/`, README, `LICENSE`, `LICENSE-UPSTREAM`, THIRD_PARTY_NOTICES, package.json — nothing from `pro/`, tests, docs or source |

### Verification (this machine, 2026-10-25 — synthetic cursor)

| Command | Result |
|---|---|
| `npm run verify` | lint PASS (8 invariants), typecheck PASS, **131/131** tests |
| `npm run test:e2e` | **80/81** in one full run; the slow-form "no wait" timing assertion (73–149 ms resolve) failed under load, and the slow-site file then passed **6/6**. All 30 scenarios, including the cursor test, pass |
| `npm run demo` | **13/13** headed steps; visible-tab clicks now show the arrow, press and ripple |

## 2b. Known issues to review later (owner, 2026-10-29)

Found in the owner's real Chrome; parked by the owner to keep moving. Everything else passed there (14/14 checks: connection, read, fill, select, ambiguity refusal, console, network, helper tabs, screenshot, feedback tools).

| # | Issue | What we saw | Ideas |
|---|---|---|---|
| K-1 | ~~**Upload approval is easy to miss**~~ **Fixed in 0.6.1 (K-8)** | Upload approval used to appear only in the side panel, where the page's ringed control made it unclear what action was needed | The on-page **Approve once / Deny** card is handled only by trusted clicks and cannot be reached by the agent |
| K-2 | ~~**A file the person picks themselves is not noticed**~~ **Fixed on `fix/manual-upload-selection`** | A file already present on the target input still led to a second upload approval request | `file_upload` now reports the existing file names and count, leaves the selection untouched, and skips upload approval. It reports a name match only when exactly one selected filename matches the requested filename; otherwise it tells the agent to ask before replacing it. `tests/e2e/upload.e2e.mjs` covers both paths. |
| K-3 | ~~**Download dialogs**~~ **Passed in real Chrome 2026-11-01** | A native dialog had been reported during the download step; it may have been the upload picker | A small local fixture downloaded as `browserzap-k3-download-check.txt` and completed in Chrome's Downloads folder with no Save as dialog. The temporary test file and fixture were removed. |
| K-4 | ~~Real-Chrome check of Comment mode~~ **Passed 2026-10-29** | Owner made 4 notes (button, header link, header title, paragraph); `feedback_get` returned all four with elements, the React component `<SiteHeader>` and `src/components/SiteHeader.tsx:14`, 4 screenshots inline; the page's click handler never ran; delivered once | — |
| K-5 | ~~Comment screenshots are cropped tightly~~ **Fixed on `fix/comment-screenshot-context`** | Each screenshot showed the element with only 16 px of surrounding context | Element crops now include 96 px of surrounding page, bounded by the viewport and 1400 px maximum side; `tests/e2e/comment-mode.e2e.mjs` asserts a small button crop has useful context |
| K-6 | ~~**Side panel feels dense**~~ **Fixed on `feature/sidepanel-focus`** | Connection, comments, workflows, sessions and activity competed in one long panel | Workflows, Comment and Activity now use separate keyboard-accessible tabs; connection and active sessions stay visible. Existing feature IDs and test hooks are preserved. `tests/e2e/panel.e2e.mjs`: 10/10 |
| K-7 | ~~**Agent tabs are left open after every run**~~ **Fixed 0.6.1** (owner: major, P0) — `b2d7b8d` | Each `check:chrome` run (2026-10-30, three runs) opened a new tab in the BrowserZap group; when the agent ended, the tab stayed open (ungrouped) because it was the active tab in the focused window (`personIsLooking`, D-38). Repeated runs pile up duplicate tabs | **Owner decision 2026-10-30, implemented:** the tab group is the contract. While the agent is connected its tabs stay open in the group; when the session ends every tab still in the group closes, **including the one on screen** (the `personIsLooking` keep rule is gone). A tab the person dragged out of the group is kept. An open hand-off closes its prompt; its tab closes with the rest unless the person typed in it (or moved its page), in which case it is ungrouped, kept and told so (K-10). Idle trimming unchanged. `cleanupSession` in `src/background/service-worker.ts`; E2E `session-tabs.e2e.mjs` 10/10 |
| K-8 | ~~**Approval needs the side panel, which never opens by itself**~~ **Fixed 0.6.1** (confirms K-1) — `b2d7b8d` | In three real-Chrome runs the owner clicked the ringed page button instead of **Approve once**; the side panel was closed and Chrome only opens it on a user gesture. The ring on the button reads as "click this" | **Implemented:** an **Approve once** / **Deny** card beside the ringed element (`src/engine/approval.ts`), closed shadow root, trusted clicks only, `tabIndex = -1`, never in a snapshot and `TARGET_NOT_FOUND` for the agent, and it steps aside for the agent's own trusted click (`approveStepAside`). `engine-approval` is re-checked in the worker (approval still pending, same session and tab). The toolbar icon is badged while an approval or hand-off waits (`updateBadge`) and cleared after. Side panel approval unchanged. E2E: card drawn, untrusted click does nothing, trusted click approves and the call proceeds, Deny → `POLICY_BLOCKED`, agent cannot target it (`scenarios.e2e.mjs`) |
| K-9 | ~~**The "Your turn" card does not say what comes after typing**~~ **Fixed 0.6.1** — `b2d7b8d` | The owner typed the password, then submitted the form themselves; the page navigated and the hand-off stayed open with no explanation; once Done did not register | **Implemented:** the card says *type here, then press Done — don't submit the form; the agent continues after you press Done*; when the document changes under an open hand-off the card on the new page says the page changed and Done still hands back (`drawPrompt` compares the engine's doc id, injecting the engine on the new document). E2E: the redirect case now presses **Done on the new page** and `task_resume` reports `navigated`/`urlChanged` |
| K-10 | ~~**Silent end of session**~~ **Fixed 0.6.1** — `b2d7b8d` | After the run the result page had no instruction; the agent had gone and nothing said so | **Implemented:** a dismissible *"The agent finished — this tab is yours"* note (`src/engine/note.ts`) on a tab kept at session end (dragged out, or the typed-in hand-off exception); it goes on its own after four indicator idle lingers. `check:chrome` now puts every instruction on the page (`?bz-note=` fixture banner) and says explicitly to press **Approve once** on the card next to the button — or in the side panel — not the page's button |

## 2c. 0.7.0 — public launch (owner decision 2026-11-02)

**The next release is the public launch, free.** Full brief:
[reports/browserzap-extension-npm-split-plan.html](reports/browserzap-extension-npm-split-plan.html).

- **Install path:** the Chrome Web Store is the **only** user install path for the extension (item
  `bbnmhaonicbmljhbahimpgfafbjoijpe`). The npm package ships the bridge, the native helper and the MCP server, and
  **no `extension/`**. *Load unpacked* stays a developer path from a source checkout, with `browserzap setup --dev`.
- **Scope in:** the package split, store-first setup, doctor working without a bundled extension, `hello` carrying the
  extension version with a `browser_status` notice when the store build is older, PRs #64 (side-panel tabs), #65
  (existing upload detected) and #66 (Comment screenshot context), the store-first release pipeline
  (`store-package.yml`, the npm boundary check, the `npm-release` gate), docs and website copy, and 0.7.0 in every
  place. Protocol stays **4**; no new extension permission.
- **Scope out:** everything the roadmap had not started (`workflow_export`, site lists, persisted recordings, macOS,
  cross-origin iframes, structured extraction, Pro sales). Those are re-planned from public feedback after the launch.
- **No migration:** there are no users yet, so there are no upgrade notes for 0.6.x and no deprecation campaign.
- **Pro is not on sale.** Safety controls (approvals, hand-off, Stop) stay free, as always.
- **Store state (2026-11-03):** **Public**, the published build is **0.7.0** (approved 2026-11-02, record
  [store/0.7.0/LISTING.md](store/0.7.0/LISTING.md)). Then tag `v0.7.0`, npm 0.7.0 and the website.
- **Side panel (added to the launch 2026-11-02, owner request):** rebuilt in **Preact** — Chat (the agent's steps as a
  conversation, a three-step first-visit guide) and Workflows; every tool result says notes are waiting until
  `feedback_get`; **Point at page** replaces the Comment tab; the message box and `chat_reply` are built but held for
  0.8 (internal, `features.ts` / `BROWSERZAP_EXPERIMENTAL=chat`); **share a tab** with the agent; **Take over /
  Hand back**; approvals and hand-offs docked at the bottom. **The panel belongs to one tab** (`panel-scope.ts`), the
  toolbar badge is per tab (**ON** or a count), and **closing the panel hands the tab back**: Comment mode ends (it
  used to re-arm on every reload), a recording is dropped, and an agent session releases the tab (ungrouped, kept,
  overlays gone, debugger detached, `tabNotice` for the agent). New tests: the panel-close cases in
  `comment-mode.e2e.mjs` and `session-tabs.e2e.mjs`, messages in `feedback.test.mjs`. **Still to check in the owner's
  Chrome:** the toolbar icon opens the panel (the per-tab `sidePanel.open` cannot be driven by the E2E harness).

### What the review found (F1–F14)

| # | Finding | Fix |
|---|---|---|
| F1 | `browserzap doctor` breaks on an npm install: it reads `extension/manifest.json`, which an npm install does not have | doctor reports the store id and passes |
| F2 | An env var cannot carry "dev mode": Chrome starts the native host itself, and three places decide the allowed ids | one saved `--dev` flag, read by the manifest writer, `native-host.js` and doctor |
| F3 | The store holds the 0.5.0 build: no Comment mode, console/network, uploads, on-page approval, tab rules | the 0.7.0 zip goes to the store **before** the npm tag |
| F4 | The bridge never learns the extension's version, so a lagging store build goes unnoticed | `extensionVersion` in `hello`, shown in `browser_status`, with a notice (never a refusal) |
| F5 | An Unlisted item installs from its direct link, so going Public is only a visibility change | launch order needs no code change for it |
| F6 | Upgrade and rollback assumed `--extension` copies a bundled build | Chrome updates the extension; rollback is `npm i -g browserzap@<prev>` plus the dashboard rollback |
| F7 | Old npm versions cannot be unpublished, and would not hide the code anyway | noted; no action, no users |
| F8 | The version bump belongs in the PR, not after it | WP9 |
| F9 | A protocol bump on npm ahead of the store disconnects every store user (`4005`) | the protocol rule in [RELEASE.md](RELEASE.md) §0 |
| F10 | The published manifest `key` let anyone build an unpacked copy with the developer id | `extension/` leaves the package; the helper accepts the unpacked id only after `setup --dev` |
| F11 | Stale public copy said "in review" or "Load unpacked" in README, RELEASE.md and six website files | rewritten for the store install path |
| F12 | `scripts/health.mjs` and the real-Chrome checks mention the unpacked folder | reviewed in WP6 |
| F13 | The roadmap's version labels no longer matched what shipped | ROADMAP_1.0.md: the old headings are marked "after launch" |
| F14 | `release.yml` published npm before the store zip existed and checked no package boundary | `store-package.yml`, the boundary check and the `npm-release` environment (WP10) |

## 2d. 0.8.0 (internal) — bugs fixed (2026-11-02)

**Internal only:** built and installed from the checkout; never published to npm, the Chrome Web Store or the
website. Branch `fix/0.8-bugs` off `release/0.8`; one commit per bug, no tag. The scope log is
[releases/0.8-internal-scope.md](releases/0.8-internal-scope.md) §3 (owner log, not committed).

| # | Fix | Test | Result |
|---|---|---|---|
| B-01 | The on-page Approve/Deny card picks the first spot beside or below the marked element that covers no other input or control; a very tight page gets the least-covered spot. Trusted clicks, `tabIndex -1`, agent step-aside unchanged. | `scenarios.e2e.mjs` — "the approval card never covers nearby form fields"; fixture `approval-space.html` | E2E pending a free-memory run (see below) |
| B-02 | After a click that started a request, a bounded poll (`NAVIGATION_FOLLOW_MS`, 1.2 s, in `limits.ts` + `limits.js`) keeps watching for a late navigation; `navigated` is reported truthfully. | `scenarios.e2e.mjs` — "a background form submit that navigates late is reported as navigated"; fixture `late-submit.html` | E2E pending a free-memory run |
| B-03 | Every tab whose side panel page is open is badged **ON** in the toolbar before an agent connects. Chosen over a tab group: no tab moves, and the group stays the session's own. | `panel.e2e.mjs` — "every tab whose side panel is open is marked with ON" | E2E pending a free-memory run |
| B-04 | Two real MCP clients drive two tabs concurrently: navigate, fill, `chat_reply`, approval and click stay in their own session/tab; each tab's panel shows only its own agent. | `concurrent-agents.e2e.mjs` (new) | E2E pending a free-memory run |
| B-05 | Two different extension ids connected at once make the panel warn and say to turn one off in `chrome://extensions`. Unnamed profiles get a never-reused number (`Profile 1`, `Profile 2`, …). | `bridge.test.mjs` (default names, build announcement) and `panel.e2e.mjs` (the panel warning) | Unit tests pass; E2E pending |
| B-08 | The first-visit guide explains Chrome's "BrowserZap started debugging this browser" bar and that **Cancel** stops the agent. | `panel.e2e.mjs` — first workspace test reads `#activity-empty` | E2E pending a free-memory run |

`npm run verify` (lint, typecheck, 322 unit/integration tests) is green on the branch. The E2E files above were written
but not run: the machine had ~1.3 GB free, below the 3 GB rule; they must be run one file at a time before the branch
is considered done (memory rule in the task; shared lock `D:\projects\bz-wt\.e2e-lock`).

## 2e. 0.8.0 becomes the next public release (owner decision 2026-11-03)

0.8.0 ships to the store and npm instead of staying internal (docs/DECISIONS.md D-0.8-5): it carries the fixes for the
panel stuck on "Connecting…" and the bridge that did not return after an extension update, which hit every 0.7.0 user.
Branch `release/0.8-public` (off `integration/0.8`, with `main` merged in). Feature folders (M1–M8) move to 0.9.

| Done on the branch | Tests |
|---|---|
| Profile names stored per install (`profile-labels.js`): stable across restarts; a rename or clear changes only that install (D-0.8-4) | `profile-labels.test.mjs` |
| `browserzap setup` prints the store id in store-only mode | — |
| No cap on saved workflows during early access (D-0.8-1) | `workflows-mcp.test.mjs` |
| Tabs, radios and options named "Approve"/"Delete" need no approval; buttons, links, consent checkboxes still do (D-0.8-3) | `scenarios.e2e.mjs`, `fixtures/site/choices.html` |
| Chat: `chat_reply` ships; `feedback_wait` listens; messages addressed to the tab's agent; a question goes with its notes; replies in the tab written from; panel shows "listening" (D-0.8-2) | `chat-listener.test.mjs`, `concurrent-agents.e2e.mjs` |
| Each tab group's panel shows its own conversation (log entries carry their tab) | `concurrent-agents.e2e.mjs` |
| Approval card: "Press Approve once here — the agent then presses the button itself." | `scenarios.e2e.mjs` |
| Settings redesigned: this browser, plan (early access), help, advanced | `panel.e2e.mjs` (screenshot `artifacts/panel/settings.png`) |
| Release tooling: `release:changes`, `release:public`, `release:internal` | run by hand |
| **B-11** a message whose agent had gone is released to the next agent (`feedback.releaseOrphans`, at session end and at bridge start); `feedback_submit` stores "any agent" when that session has no live socket | `feedback-orphans.test.mjs` |
| **B-12** the panel says what happened to a message ("Sent to X — it reads this on its next step" / "Saved, no agent connected") and shows "● X is working: <action>" while a call is in flight (`ExtensionState.activity`) | `chat-history.e2e.mjs` |
| **B-13** the conversation is kept per tab in `chrome.storage.local`, gzipped, 7 days by default (30 offered, off possible), pruned daily; Clear removes the stored copy | `transcript.test.mjs`, `chat-history.e2e.mjs` |
| **B-14** closing and reopening a tab's panel gives the tab back to **the same agent** (its group rejoined), even with several agents connected; `bz_tab_owners` remembers the last owner on disk | `chat-history.e2e.mjs` (rejoin case) |
| **B-15** a message written from a tab no agent owned is answered **in that tab**: the batch carries its `tabId`, `feedback_get` tells the extension (`session_update.chatTabId`), and the panel no longer says "shared with your agent" when none took the tab | `chat-listener.test.mjs`, `chat-history.e2e.mjs` |
| **B-16** writing in a tab's panel **joins that tab to the agent** before the message is sent (`adoptChatTab`), so the person never has to press "Let the agent use this tab" as well; the agent's active tab does not move | `chat-history.e2e.mjs` (unowned-tab case) |
| **B-17** "reply read but not shown": the extension had it; the global npm copy (12:22) that Command Code runs predated the bridge changes. Reinstall from the checkout + `bridge:restart` (D-0.8-9) | `chat-live.e2e.mjs` (open panel, reply in ~40 ms) |
| **B-18** a running `feedback_wait` is woken by the bridge (`feedback_new`) the moment the panel stores a message; the 500 ms poll stays as fallback | `chat-listener.test.mjs` (< 250 ms) |
| **B-19** the conversation hides connection plumbing and folds long step runs ("N earlier steps") | `chat-live.e2e.mjs` |
| **B-20** history lives with the tab: closed → put aside, reopened/restored → back, new tab on the same site → fresh; ids reused after a restart are swept (D-0.8-9) | `transcript.test.mjs`, `chat-live.e2e.mjs` |
| B-21 live style preview on a component — proposed `page_style` tool, **not in 0.8**, owner decision | — |

Still to do before the store upload: the full browser lane and the real-timer lane on the release commit, the
production-like check (docs/RELEASE_CHECKLIST.md), store screenshots (the panel changed again: status line, working
indicator, Chat history row), then the owner's check in real Chrome. After the
store publishes: `web/lib/site.ts` to 0.8.0 and 36 tools (`release:public` enforces it), tag `v0.8.0`.

## 2g. 0.9.0 — drag and drop, canvas editors, popups and consent, background work, responsive check, style fixes, Settings on Save (released 2026-11-13)

Built from three feature branches (viewport checks, style fixes, settings polish) plus the live-test rounds of
2026-11-05…07, merged into `release/0.9`. Version 0.9.0 in `package.json` and `src/manifest.json`, protocol 4; the
store listing text is `docs/store/NEXT.md`. Installed on the owner's machine from `browserzap-0.9.0.tgz`
(`D:\projects\Browsio-0.9\installers\`) so every agent's MCP config runs 0.9.0, and the unpacked 0.9.0 extension is
loaded in the work profile. **Released 2026-11-13**: the store published it, the Release run tagged `v0.9.0` and published
npm 0.9.0, and the site was deployed on 0.9.0. Every gate was green on the release commit.

| Area | What shipped | Proof |
|---|---|---|
| Drag and drop | `element_drag` (`to` / `by` / `path`, Chrome's own drag events, the arrow follows the path and shows the drop); a drop onto an action (button, link, a short-labelled zone like "Delete item") asks, a drop onto page content does not; drag moves paced by Chrome's acknowledgements | `pointer.e2e.mjs` (8), `pointer-rules.test.mjs`; real Chrome 2026-11-11 (sortable list reordered; drop on "Delete item" asked, drop on a card did not) |
| Canvas editors | Google Docs, Sheets, Slides, Figma and Excalidraw: the canvas is listed to click, `browser_press_key text` types a whole line at the caret, no network settle, a tiny discarded screencast keeps a hidden tab drawing, and the result says it cannot be read back | `clickable.e2e.mjs` (17), `input-fidelity.e2e.mjs`; real Google Docs in a background tab 2026-11-11 (43 chars in 273 ms, ctrl+b in 209 ms) |
| Popups and consent | A popup drawn as a plain `<div>` is a popup: only its controls are listed and its close control is named first; with no close control the result suggests Escape; a full-screen app shell is not a popup; consent banners name Reject/Accept/settings in seven languages, Reject goes ahead, Accept asks; a banner inside another site's frame is reported as skipped | `clickable.e2e.mjs` (17), `popup-rules.test.mjs` (7); real Chrome 2026-11-11 |
| Rich editors | `text_select` selects a phrase with the mouse so the editor shows its own toolbar; formatting at the caret is reported after ctrl+b/i/u and after a rich fill; the selection reports bold/italic/underline/link | `selection.e2e.mjs` (4), `selection-rules.test.mjs`; real Chrome 2026-11-11 |
| Responsive check | `page_viewport` (10 devices, custom size, per-tab zoom kept across navigation, sweep, reset, read-back of overflow / wide elements / text under 12 px / tap targets under 24 px), `page_measure`, `page_check` (overflow, contrast, tap-targets, images-without-alt, console-errors); overflow measured against the layout viewport | `responsive.e2e.mjs` (9), `viewport.test.mjs` (10), `viewport-checks.test.mjs` (10); real Chrome 2026-11-11 (iPhone 15: 206 px overflow, 2 small tap targets) |
| Style fixes | `style_apply` / `style_list` / `style_remove`; a fix is a constructed sheet after the page's (cascade like a DevTools rule, no added `!important`, CSP-proof) and is inserted before the page's first paint, so a saved site fix no longer flashes; per-rule effect report; overlay and root guards (D-0.9-1) | `responsive.e2e.mjs`, `style-fixes.test.mjs` (8); real Chrome 2026-11-11 (persisted across a reload; both guards refused) |
| Settings | One Save/Discard for every setting including Style fixes; unsaved-changes warning; dark dropdowns; style fixes are part of the draft | `panel.e2e.mjs`, `settings-draft.test.mjs` (8) |
| Workflows | `element_drag`, `text_select` and `element_hover` as saved and recorded steps, stored by name never by ref; text typed in one call stored as a parameter; a drag retried only when it provably did not run | `workflows.test.mjs` (50), `pointer.e2e.mjs` |
| Background by default | The agent's tab stays hidden while it works; `browser_switch_tab` with no tab id brings it to the front when the person asks to watch | `pointer.e2e.mjs`, `session-tabs.e2e.mjs` (14) |
| Settle | Ad networks and embedded frames no longer hold every action for 5 s | `slow-server.e2e.mjs` (9), `request-filter.test.mjs` (8) |
| Tests | Unit **436/436**; browser **236/236** in 24 files (E2E lane); real-timer lane; headed demo **14/14**; `npm run release:check` PASS (0.9.0, protocol 4, build, package 4/4) | docs/TESTING.md |

Open after 0.9: the Settings design pass (**S-4/S-5**, owner) and the logged limits **L-3…L-7** — style fixes not yet
behaving as the owner imagined, consent banners inside another site's frame, sortable items that only become draggable
when pressed, canvas text that cannot be read back, and the side-panel recorder not capturing the person's own drags
and selections. Backlog: [releases/0.9-backlog.md](releases/0.9-backlog.md).

The website was updated for 0.9 and deployed on 2026-11-13 (45 tools, what's new, FAQ, changelog, `llms-full.txt`, the
236-test figure); `npm run build:site` compiles all 35 routes and the SEO check reports 28/28 pages with no problems. The
live site shows "Version 0.9.0" and the whole install path (store + `npm install -g browserzap@latest`) on 0.9.0.

## 2h. 0.9.1 — submitted to the store 2026-11-26 (in review)

Four interface problems, no engine work: an agent cannot find or choose the right Chrome profile; it picks Playwright
even when the person says "use browser app"; it screenshots a text page instead of reading it; and the server is
sometimes not in the client's own config at all. Approved plan: [reports/browserzap-0.9.1-plan.html](reports/browserzap-0.9.1-plan.html).
**Protocol stays 4, no new permission, no new store keywords.** Code is landing on `main` by three agents in parallel;
this table is the scope those docs are written against, not a release record. A second code round landing at the same time
adds the seven **debugging tools** and the nested-modal fix (rows below, after the CLI): network detail, streams, dialogs,
throttling and emulation, CSS and storage — page actions answered by the extension, read-only where noted.

| Area | What 0.9.1 does |
|---|---|
| Profile list | `browser_list_profiles` gains `connected`, `lastSeenAt`, `buildId` (`store`/`dev`), `aliases`, `acceptedNames`, `supported` (extension ≥ 0.9.1) per profile, and a top-level `known` list of profiles that connected before but are not connected now, each with the one hint that fixes it (open Chrome with that profile / open its side panel once to pair / update BrowserZap there) |
| Selection | `browser_select_profile` matches `id`, `label` or alias, case- and space-insensitive, unique substring accepted; ambiguous input returns the candidates. `rebind: true` is required to move a session that has already acted, because a move ends the session in the old profile and cleans up its tab group (those tabs close) |
| Per-profile context | New `browser_profile_info { profile }`: read-only, `openTabCount`, `activeHost`, `topHosts` (≤ 5), `incognitoWindows`. Hosts only, never titles or URLs |
| Probe | New `browser_profile_probe { url, profiles? }`: read-only; one background tab per profile, `signedIn` / `signedOut` / `unknown` from a named signal, the tab closed, ≤ 4 profiles and 10 s each, one at a time; never clicks, types or approves; answers `UNSUPPORTED` ("update BrowserZap") against an older extension |
| PROFILE_REQUIRED | Now carries the profile objects, the accepted names and a three-step `nextAction` (list → match → select), and says Private/Incognito is not a profile |
| Reading pages | The `initialize` instructions put `page_inspect` first and screenshots only for a canvas, a chart or visual layout; a truncated `page_inspect` returns a `nextAction` (`within`, or raise `maxElements`); the first screenshot of a session taken before any `page_inspect` gets one nudge sentence, once |
| Registration | `browserzap doctor` gains an **MCP clients** section (entry present, command exists, file parses, 2 s initialize handshake, exact file) and `--json`; a client BrowserZap is not configured in yet prints "—" and does not fail the run, while an entry that is present but unusable still does; `setup` detects Windsurf, Claude Desktop, Gemini CLI and a project `.mcp.json` as well as Claude Code, Codex and Cursor; both end with the restart rule ("a session that started before setup never sees a new server"); setup prints one line if another browser MCP server (playwright, chrome-devtools, browser-use, puppeteer, stagehand) is configured |
| CLI | New `browserzap profiles` (human output and `--json`): connected and known profiles, versions, builds, bridge port and the same hints |
| Network detail | New `page_request` (one captured request: request and response headers plus the response body, 64 KB cap; `Authorization` / `Cookie` / `Set-Cookie` redacted) and `page_har` (HAR 1.2 of the tab's captured requests; `save: true` writes it to the screenshots folder and returns the path) |
| Streams | New `page_stream { kind: ws\|sse, urlContains?, limit? }`: WebSocket frames and EventSource messages from a bounded ring buffer, read-only. Playwright MCP and Chrome DevTools MCP expose no stream frames, so this is a capability only BrowserZap has |
| Dialogs | New `page_dialog { action: accept\|dismiss, promptText? }` answers a pending alert / confirm / prompt / beforeunload. An unhandled dialog freezes the page, so the next action `TIMEOUT`s; every result that finds one carries `evidence.pendingDialog` |
| Throttling and emulation | New `page_emulate`: `offline`, `latencyMs`, `downloadKbps`, `uploadKbps`, `cpuRate`, `mediaType`, `colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `geolocation`, `reset` (time zone and locale were dropped: Chrome refuses them to extensions, a2e0c01) — same reset and end-of-session semantics as `page_viewport` |
| CSS and storage | New `page_styles { target }` (matched rules highest precedence first, overridden declarations marked, custom properties resolved, source url/line when known) and `page_storage { kind: cookies\|local\|session, key?, limit? }` (cookie metadata and storage key sizes, never values). Both read-only |
| Page options | `browser_navigate` gains `history` (`back` / `forward` / `reload`) and `ignoreCache`; `screenshot_capture` gains `fullPage` and `format` (`png` / `jpeg`, JPEG the default) |
| Nested modals | `page_inspect` picks the **innermost** dialog when one is open inside another overlay, reports `modal.stack` (outermost to innermost, max 5) and a note; single-modal behaviour is unchanged |

Files it touches: bridge `server.js`, `mcp-server.js`, `tools.js`, `profile-labels.js`, `setup.js`, `limits.js`,
`index.js`; extension `src/background/service-worker.ts`, `src/bridge/websocket-bridge.ts`, `src/settings/*`,
`src/sidepanel/*`, `src/types/protocol.ts` (`profile_info`, `profile_probe`), plus the extension's action and page-engine
halves for the debugging round (request and stream capture, dialogs, emulation, matched styles, storage metadata, the
nested-modal stack); tests `tests/bridge.test.mjs`, the profile-labels cases and `tests/e2e/session-tabs.e2e.mjs`
(close-on-rebind). Docs in this release: `CHANGELOG.md`, [MULTI_PROFILE.md](MULTI_PROFILE.md),
[TOOL_CONTRACT.md](TOOL_CONTRACT.md) (54 tools), [TESTING.md](TESTING.md) (the
text-heavy-page, two-profile, dialog, stream, throttle and nested-modal scenarios, and why the suite cannot cover a second
real profile),
[REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §8 (the two-profile and registration checklists), `AGENTS.md` (the
Profiles trap and which browser MCP to use), `README.md`, the `llms.txt` sentence and the correction to C7 in
[reports/browserzap-profile-confusion.html](reports/browserzap-profile-confusion.html). Release order is unchanged:
0.9.1 to the store, then npm, then the site.

**Release-readiness pass 2026-11-19, with tests for each:**
- **The nine new tools now have behavioural tests** (`tests/e2e/debug-tools.e2e.mjs`, 8 real-Chromium tests; fixtures
  `debug-tools.html`, `account.html`, `/__token`, `/__ws`, `/__sse`). One secret is planted in a body, headers, a
  query, a cookie, a frame, an SSE message and localStorage, and every result is checked for it. Writing them found
  three defects, all fixed:
  - **`page_dialog` never worked.** A click that opened an alert waited 45 s (`releaseDialogs` sent an unbounded CDP
    command Chrome holds while a dialog is up) and kept the tab lock, so `page_dialog` queued behind it and timed out
    too. Now the action races the dialog (`whenDialogOpens`) and returns at once with `evidence.pendingDialog`, the
    release is bounded, the worker skips its engine reads while a dialog is open, and any other call fails fast with the
    new code **`DIALOG_OPEN`**.
  - **`page_storage` `local` / `session` always failed**: Chrome does not give an extension's debugger the DOMStorage
    domain. Keys and sizes are now read by a fixed function in the page's isolated world; values never leave the page.
  - **`page_styles` refused ordinary elements**: a second `DOM.getDocument` invalidated the node ids it had just found,
    and a hit test can land on an overlay. It now reads the tree once, finds the node by a structural path from the
    engine (hit test as fallback), and lists each authored declaration once (Chrome's parsed copies dropped).
- **Credential redaction widened** (`src/actions/secret-redact.ts`, `tests/secret-redact.test.mjs`): before, only four
  headers were redacted while response bodies, frames and query strings went to the agent as they were. Now credential
  headers, query values, JSON/form fields and JWT/Bearer tokens are redacted in headers, URLs, bodies, frames, SSE and
  HAR, at capture. PRIVACY.md §3b and the site's privacy and debugging pages say so.
- **Agents pick BrowserZap** (`bridge-server/agent-guide.js`, `tests/agent-guide.test.mjs`): `setup` offers a
  `browserzap` skill and a marked rule block per detected client; `setup` also learned **Command Code** and **OpenCode**;
  `doctor` reports the guide, `uninstall` removes it. Cause found on the owner's machine: Command Code has Playwright MCP
  registered next to BrowserZap, and browser skills (`browse`, `qa`, `scrape`) are installed in every agent, while
  BrowserZap shipped nothing agents read on every turn.
- **Copy matches the build:** `docs/store/NEXT.md` rewritten for 0.9.1 (debugging section, `debugger` justification,
  data disclosures), `web/lib/site.ts` 0.9.1 / not released / 54 tools, `/docs/tools` lists the 9 new tools,
  `/docs/debugging` no longer says headers and bodies are never read, CHANGELOG has the tool count and tool-list cut.
  Descriptions corrected: `page_har` said "header values are redacted" (all of them, which was never true).
- **Security pass before the push** (each with a test):
  - **`page_dialog` could accept "Delete …?" with no approval.** A harmless button can open `confirm("Delete all your
    drafts?")`; accepting a confirm/prompt whose message deletes, pays or sends now asks like that button would
    (`src/actions/dialog-risk.ts`, `tests/dialog-risk.test.mjs`, e2e approval through the side panel; dismissing never
    asks). The in-page card cannot draw on a paused page, so the side panel and the notification ask.
  - **Redaction gaps:** `Location`/`Referer` headers (an OAuth redirect's `?code=`), `#access_token=` fragments and a
    body cut inside a credential value were passed through; all three are redacted now.
  - **`setup` and OpenCode's `opencode.jsonc`:** setup now edits the `.jsonc` in use (left unchanged when it has
    comments) instead of adding a second file; Command Code and OpenCode setup now have tests.
  - **The `doctor` flake was a test-isolation bug:** one test ran `doctor` without a sandbox `home`, so it read the real
    agent configs and spawned the real MCP server with a 2 s budget, which missed under parallel load. Sandboxed.

**Fixed 2026-11-17 (agent-facing cleanup pass), with a regression test each:**
- **`doctor` failed on a healthy machine.** A detected MCP client that BrowserZap was simply never configured in (Windsurf
  here: its folder exists, `mcp_config.json` does not) was reported `FAIL`, so `browserzap doctor` exited 1 and the suite
  failed in `install.test.mjs` and `setup.test.mjs`. It now prints "—" with `configured: false` (also in `--json`) and
  does not count toward the failure total; an entry that is present but unusable, or a file that does not parse, still
  fails. `tests/setup.test.mjs` pins all three cases.
- **Docs an agent reads were stale.** `TOOL_CONTRACT.md` said `protocolVersion: 3` while the code is 4, and two
  agent-facing next-actions said `npm run health` (source-only; D-44 — npm users and agents cannot run it) instead of
  `browserzap doctor`. `MCP_COMPATIBILITY.md` still claimed "37 tools ≈ 7 k tokens" and "last checked 0.3.0"; it is 54
  tools at ~20 k tokens (~80 KB of schemas and descriptions), now stated as measured. `tests/contract.test.mjs` reads the
  docs and fails the build on a stale tool count, wire-protocol number or `AGENTS.md` count, so this drift cannot return
  unnoticed.

## 2f. 0.8.5 — input fidelity (2026-11-04, branch `fix/0.8.5-input-fidelity`)

**2026-11-05 additions (owner-approved, same release):** real keystrokes for every character (B-30: Medium ignored
`insertText` without `keypress`, found drafting a real story); typing at the caret block; uploads through a hidden
input or an intercepted file chooser; **permissions** (D-0.8-12: preparation goes ahead, commits ask; Approve once /
Deny / Always allow on this site; Settings → Permissions with Allow / Ask / Block; Block wins; payments only ask or
block); **Settings moved to its own page** (`settings.html`, options page); cursor white with an orange outline and
following scroll; stale overlays removed after an extension reload; honest tabChanges, list conversion and icon-button
names. Tests: unit 376/376, E2E 203 (see TESTING.md). 0.9 backlog: [releases/0.9-backlog.md](releases/0.9-backlog.md),
plan report `docs/reports/browserzap-0.9-plan.html`.

Blocker fix for a real Medium draft: `field_fill` selected the whole contenteditable editor root and replaced it with
one text run, so Medium showed "Something is wrong and we cannot save your story" while BrowserZap said `verified`.
The approved spec is [reports/browserzap-0.8.5-input-fidelity-plan.html](reports/browserzap-0.8.5-input-fidelity-plan.html);
the findings are [releases/0.8-internal-scope.md](releases/0.8-internal-scope.md) §12 (B-27…B-29). Protocol stays 4;
the bridge keeps accepting the 0.8.0 store build (a new action there answers "update BrowserZap").

| Item | What landed | Tests |
|---|---|---|
| F-1 trusted typing | `field_fill` never writes the DOM: inputs/textareas are focused+selected by the engine and typed through CDP (`rawKeyDown` + `Input.insertText` + `keyUp` per character ≤ 200, one insert above); date/time/color/range keep the value setter; rich editors get a trusted click and a block-scoped selection; a multi-block host appends (`mode: "append"`); `textContent` fallback removed; sensitive refusal unchanged | `tests/fill-modes.test.mjs`, `tests/e2e/input-fidelity.e2e.mjs` (Medium-style, single block, controlled input, mask, counter, autocomplete) |
| F-2 honest verification | bounded poll after typing: `verified`, `verified` + `note: "reformatted by the page"`, or `POSTCONDITION_NOT_MET`; rich block must still exist and the block count survive; `requestsStarted` says whether the page reacted | same E2E; `compactText`/`onlyReformatted` unit tests |
| F-3 background tabs | `Emulation.setFocusEmulationEnabled { enabled: true }` on debugger attach; trusted clicks/keys/typing in a background tab; in-page fallback only when the debugger is refused (`input: "dom"`) | `scenarios.e2e.mjs` (background click, Enter submit, key listeners) |
| F-4 key grammar | named keys, one printable character, chords (`ctrl+b`, `ctrl+alt+1`, `ctrl+enter`, `meta+shift+t`); validated before the page; Enter/Ctrl+Enter keep the approval rule | `tests/key-spec.test.mjs`, contract schema, E2E key test |
| F-5 `element_hover` | trusted `mouseMoved`, resolved like a click, read-only; `evidence.appeared` (role + name) and `targetState`; older extensions get the "update BrowserZap" path | E2E hover (menu + row action); 37 tools in `TOOL_CONTRACT.md` |
| F-6 wheel scroll | trusted `Input.dispatchMouseEvent mouseWheel` at the target or viewport centre; `scrollBy` fallback; `moved`/`position`/`atEnd` as before | E2E infinite list on wheel |
| Tab rule (a) | the agent's own tab is not taken by person activity or another active group tab (no `NO_ACTIVE_TAB` for a moved focus); `evidence.tabChanges` (URL/title before/after, `documentChanged`, field-count changes, scroll — never values) and `page_inspect` next | `tests/tab-changes.test.mjs`, E2E rule (a) + tabChanges |
| Tab rule (b)/(c) | closing the panel releases only a `sharedTabs` tab (`releaseTabToPerson`); an agent-owned tab keeps its agent; Comment mode/recording still end | `tests/panel-release.test.mjs` |

Docs updated: DECISIONS D-0.8-10/D-0.8-11, AGENTS known traps, TOOL_CONTRACT §4e, CHANGELOG, docs/store/NEXT.md.

**Verification (this machine, 2026-11-04):** `npm run verify` lint PASS, typecheck PASS, **368/368** unit tests;
`npm run test:e2e` (E2E build) **189/189 in 21 files** (~19 min); `npm run build && npm run test:e2e:real-timers`
**187/189**, with two load-related flakes that both pass when re-run alone under the same production timers —
`concurrent-agents.e2e.mjs` 4/4 and the stress case "the user closes the session tab" (no bundle-level assertion;
the same case passed in the E2E lane); `npm run demo` headed **14/14**; `npm run release:check` PASS (0.8.5,
protocol 4, built manifests agree, package check 4/4). The owner still checks the real sites in their own Chrome:
Medium title+body draft saves, Gmail compose, LinkedIn post, X post, Notion block, GitHub comment, Slack message box,
a search box with suggestions, a masked phone field, a hover menu; Google Docs is expected unsupported for typing.

## 3. Pending work, in priority order

**Next for 0.9 (owner, 2026-11-03, after the real-Chrome chat test):** the chat shows what the agent is doing, so a
person never wonders whether it works or is broken — B-22 message states (*Sent* → *Read by <agent>* → *Thinking…* →
answered; *Waiting for an agent* when none listens), B-23 live progress lines per step with an elapsed timer, B-24
short "On it" replies before the result (agent rule already in `feedback_get`'s `nextAction`), B-25 problems said
plainly in the conversation (agent gone, listener stopped, bridge down), B-26 ended agents keep their name in old
replies. Token streaming is not possible over MCP; these states give the same feedback. Also B-21, live style preview
(`page_style`: apply / compare / remove a temporary stylesheet, `url()` refused) — design in the 0.8 working log.

**The locked plan to 1.0.0 is [ROADMAP_1.0.md](ROADMAP_1.0.md)** (2026-10-29), with 0.7.0 replaced by the public launch
(§2c). The 0.5.0 scope is [archive/NEXT_RELEASE_SCOPE_0.5.md](archive/NEXT_RELEASE_SCOPE_0.5.md). **0.5.0 shipped 2026-10-29 with D-35, D-36 and D-38**; D-37 (resolver engine) and the step profile, step expectations and resume-at-the-failed-step items (§4, rows 3–6) move to **0.6.0**. The 0.4.0 scope is [archive/NEXT_RELEASE_SCOPE.md](archive/NEXT_RELEASE_SCOPE.md). **0.6.0 is implemented (2026-10-30):** resolver engine only, replay only — scope and branches in [archive/NEXT_RELEASE_SCOPE_0.6.md](archive/NEXT_RELEASE_SCOPE_0.6.md).

| # | Item | Why it matters | Effort |
|---|---|---|---|
| 0 | ~~**D-34: replay is faster than the site**~~ **Fixed 2026-10-27** (0.4.0 P0-1…P0-3): `SITE_ERROR` detection, settle before acting, per-step `waitBeforeMs`/`pace` and step-group recovery; fixture + E2E 5/5. See the D-34 section above and design/SITE_SETTLE_AND_ERROR_RECOVERY.md §6. P0-4 and P0-5 done the same day (see "Unattended runs" above). Remaining from 0.4.0: P0-6 (cursor UI, waiting for the owner's list), P1-1 (recording keeps failed calls and click-on-typed-value parameters), P1-2 (session survives an extension reload), and a live re-run of the 5-account gonimo batch | Bulk runs are the main Pro feature; real sites behave like this | — |
| 1 | ~~Commit the work~~ **Done 2026-10-22:** private repo `akash-yadav-dev/browserzap`, merged to `main` in PR #1 | — | — |
| 2 | **Back up the licence signing key**: `node pro/scripts/backup-signing-key.mjs --out <file off this machine>` (encrypted, verified) | Losing it means rotating keys and reissuing every licence | minutes |
| 3 | **Check in your real Chrome**: reload the extension, then `npm run check:chrome` (9 checks, one approval by you) | Automated tests use Playwright's Chromium in a throwaway profile | 5 min |
| 4 | ~~Re-run `npm run test:clients`~~ Done 2026-10-22: both clients PASS with 24 tools | — | — |
| 5 | ~~Move `pro/` to a private repository before publishing the core~~ Not needed: BrowserZap is proprietary and the repository stays private (ADR-006 revision 2026-10-23) | — | — |
| 6 | Pilot: 5–20 users, manual licences, measure repeat workflow use (plan M20) | Validates paid intent before billing work | weeks |
| 7 | Payments: merchant-of-record checkout → webhook → signed token (PRO.md §4) | Self-serve Pro | 1–2 days |
| 8 | ~~Phase 6: install / upgrade / uninstall tests, release package, rollback~~ **Done 2026-10-23** (M17, M19): `tests/install.test.mjs`, `tests/release-package.test.mjs`, `npm run release:check`, RELEASE.md | — | — |
| 9 | T-09: justification written (docs/STORE_LISTING.md, 2026-10-23); narrowing `<all_urls>` to optional per-site permissions still open | Store review | 1–2 days |
| 9a | **browserzap.com is live** (2026-10-23): Cloudflare Pages project `browserzap`, apex + www connected with TLS. Still open: www → root redirect rule, Email Routing (hello@, security@, privacy@), DNSSEC, DMARC, Search Console verification + sitemap | Privacy-policy URL for the Web Store; early-access contact | 30 min (docs/DOMAIN_AND_HOSTING.md) |
| 9b | Web Store images: one 1280×800 screenshot, a 440×280 promo tile | Required for the listing | 1 h |
| 9c | **Done 2026-11-02: store item `bbnmhaonicbmljhbahimpgfafbjoijpe` is Public with the 0.7.0 build.** In production the helper accepts the **store id only** — the unpacked build needs `setup --dev` (ADR-013). **Store package ready:** the release zip leaves out the manifest `key` (`npm run package:store`), built by `store-package.yml` with a `.sha256` (RELEASE.md §3b). Still open: the updated listing text in `docs/store/NEXT.md` | The store is the only user install path; a store build with its own id must be able to start the helper | owner: 30 min; the review is Google's |
| 10 | ~~Side-panel workflow list~~ **Done in Phase 9** (+ teach by demonstration) | — | — |
| 11 | Automatic licence refresh (ADR-006 *Later*) | Removes the monthly token paste | 1 day + privacy update |
| 12 | Phase 4 AI fallback | Only if real usage shows ambiguity agents cannot resolve | defer |
| 3a | **Real-Chrome check of setup**: `npx browserzap setup`, reload the extension, side panel goes green with no token (REAL_CHROME_TESTING.md §2) | Windows cannot register a host for the throwaway test Chromium | 10 min |
| 3c | **Real-Chrome check of auto-launch**: quit Chrome, send one browser prompt from Claude Code; Chrome opens and the call completes (docs/AUTO_LAUNCH.md) | Tests use a fake launcher by design | 5 min |
| 3b | **Back up** `%USERPROFILE%.browserzap-extensionkey.pem`; upload it with the first Web Store submission so the id stays the same | Losing it changes the extension id for every user | minutes |
| 13 | Upstream baseline benchmark (M18) | Needs your OK (upstream binds 0.0.0.0 unauthenticated) | 1 h |

## 4. Known risks (unchanged unless noted)

1. Real-Chrome runs pass for the 14-check list and Comment mode (2026-10-29, 2026-11-01); the fresh-machine install of
   the store build is still to be done (launch order step 8, plan HTML §6).
2. Risk classification is heuristic (verb lists + form method).
3. `debugger` + `<all_urls>` (T-09).
4. Iframes are not inspected, same-origin ones included (the snapshot reads the top document only; cross-origin
   frames are counted in `snapshot.limits`). Wave 2 candidate.
5. ~~Hidden-tab clicks are untrusted~~ Since 0.8.5 (F-3) focus emulation on debugger attach gives a background tab
   trusted clicks, keys and typing; the in-page fallback (`clickVia: "dom"`, `input: "dom"`) is used only when the
   debugger is refused. (Corrected in perf wave 1; the fingerprint benchmark predates F-3 and is due a re-run.)
6. **New:** local licence checks can be removed by a determined user (accepted, ADR-006); the signing key is now a
   critical secret (T-12).
7. **New:** recordings live in memory; restarting the MCP server mid-recording loses it.

## 5. Decisions taken (2026-11-02)

The launch decisions, which replace the open-questions list this section used to hold (the full wording is in the plan
HTML, §1):

1. **D1 — launch publicly now as 0.7.0, free.** It includes everything shipped up to 0.6.1, PRs #64–#66 and the
   distribution change; the version number reflects the changed install path.
2. **D2 — the roadmap's not-yet-started items move after the launch** (the old 0.6.1 scope, the old 0.7.0 "reach"
   scope, 0.8.0 Pro sales). They are re-planned from public feedback, and numbers are assigned when each starts.
3. **D3 — the npm package stops shipping the extension.** The Chrome Web Store is the only user install path; *Load
   unpacked* stays a developer-only path from a source checkout.
4. **D4 — in production the native host accepts only the store id.** The unpacked id works only after
   `browserzap setup --dev`, and that choice is saved (fails closed to store-only).
5. **D5 — Pro is not on sale at launch.** The website keeps "Pro coming"; safety controls stay free.
6. **D6 — the claimed support is Windows 10/11 + Google Chrome.** Edge, WSL and macOS are not claimed at launch (Edge
   and WSL work, macOS/Linux are CI only — [SUPPORT_MATRIX.md](SUPPORT_MATRIX.md)).
7. **D7 — no migration path,** because there are no users yet: no upgrade notes for 0.6.x, no deprecation campaign.

Still open beyond the launch (unchanged, and not needed for it): whether Pro is monthly-only or also yearly and at what
price (§3 row 6), the placeholder free workflow limit of 10 (§3 row 7), Phase 4 (still recommended to defer, ADR-004)
and the M18 upstream benchmark.
