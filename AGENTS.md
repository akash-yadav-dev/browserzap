# BrowserZap — agent guide

BrowserZap is a local-first Chrome extension plus a loopback bridge that lets an MCP agent drive a tab
in the user's own browser (same profile, same logins). Since 0.3.0 it also saves and replays
workflows under AGPL-3.0-only. This file is the entry point for coding agents; the
user guide is `README.md` and the developer guide `docs/DEVELOPMENT.md`.

## Start here

- `docs/README.md` — guides by task, contribution workflow and historical records.

- `docs/AUDIT.md` — **audit tracker**: every 2026-10-22 finding (AU-01…AU-31) and whether it is fixed, open or awaiting a decision.
- `docs/ROADMAP_1.0.md` — **locked road to 1.0.0** (2026-10-29): 0.5.1 bugs/store id → 0.5.2 console + network → 0.5.3 Edge/WSL → 0.5.4 files → 0.5.5 Comment mode → 0.6.0 resolver engine → … → 1.0.0. Read before planning work.
- `docs/archive/NEXT_RELEASE_SCOPE.md` — **0.4.0 scope**: per-step pacing, step-group retry, `SITE_ERROR` (P0-1…P0-3 shipped), never-stuck batches with reports, background runs, cursor UI (from the first real-site test).
- `README.md` is the user guide and the npm package page; `docs/DEVELOPMENT.md` is the developer guide (build, scripts, layout); `CHANGELOG.md` holds the release notes.
- `docs/STATUS.md` — **current status**: phases, defect log (D-20…D-34), the audit summary, latest
  results, pending work in priority order, decisions needed. Update it when any of those change.
- `docs/TOOL_CONTRACT.md` — 56 tools, result envelope, 28-code error taxonomy, target matching.
- `docs/DECISIONS.md` — **decisions that are easy to undo by accident** (D-0.8-1…12, D-0.9-1…5, D-0.10-1…6): everything free with no Pro tier and no workflow cap (D-0.9-5), addressed chat messages, choices vs risky words, stored profile names, 0.8 public, the site follows the store, trusted input at the caret (D-0.8-10), the three tab rules (D-0.8-11) , the style-fix guardrails (D-0.9-1), the settle filter (D-0.9-2), bypass mode (D-0.10-1), an agent's own choice of mode (D-0.10-3), the shared look (D-0.10-4), passwords in bypass mode (D-0.10-5) and calls that wait for the person (D-0.10-6). Read before touching those areas.
- `docs/AUTO_LAUNCH.md` — the first browser call opens the user's Chrome when none is connected; opt-out,
  limits, errors (`EXTENSION_NOT_CONNECTED`, `CHROME_NOT_FOUND`).
- `docs/RELEASE_CHECKLIST.md` — **public vs internal releases** and the checklist every public release passes.
  `docs/store/` records each Chrome Web Store submission as sent (`<version>/LISTING.md` + images); `docs/store/NEXT.md`
  is the next listing, updated in the same PR as any user-visible change.
- `docs/DOMAIN_AND_HOSTING.md`, `docs/STORE_LISTING.md` — browserzap.com on Cloudflare (Pages, Email Routing, DNS) and the Chrome Web Store submission draft. The website is `web/` (`npm run build:site`, `npm run deploy:site`).
- `docs/WSL.md` — agents inside WSL start the Windows MCP server through interop; the bridge stays on Windows loopback.
- `docs/MULTI_PROFILE.md` — several Chrome profiles at once (protocol 4): one connection per profile, sessions bound to
  one, `PROFILE_REQUIRED`, and since 0.9.1 aliases, the read-only probe and what "not connected" means.
- `docs/TARGETING_COMPARISON.md` — duplicate-heavy pages vs Playwright MCP and Chrome DevTools MCP.
- `docs/WORKFLOWS.md` — record/replay: what is stored, how a run stays safe, file format.
- `docs/TESTING.md` — the test layers, the stress and workflow suites, the headed check headless
  cannot replace, and latest results.
- `docs/ADR/` — decisions; ADR-005 covers workflow persistence. ADR-006 is retired.
- `artifacts/browserzap-demo-report.html` — self-contained visual report (headed walkthrough, GIF,
  benchmark charts). `artifacts/README.md` describes `benchmark.json` and `demo/demo.json`.
- `docs/archive/IMPLEMENTATION_PLAN.html` — the plan; §0 is a status snapshot.
- `docs/REAL_CHROME_TESTING.md` — how the owner tests in their own Chrome (`npm run check:chrome`).
- `docs/NAMING.md` — the product was renamed Browsio → BrowserZap on 2026-10-22; read before any naming change.
- `docs/DEVELOPMENT_WORKFLOW.md` — **branch per feature/phase off `main`, PR, full verification, merge.** Follow it.
- `docs/design/FEATURE_MODULES.md` — **the target architecture**: one folder per feature, plugged in through a manifest; new features follow it.
- `docs/MCP_COMPATIBILITY.md`, `docs/RESPONSIBILITY.md`, `docs/ADR/ADR-007-waiting-and-timeouts.md`,
  `docs/design/RECORD_ONCE_REPLAY_MANY.md` (next big feature, design only),
  `docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md` (D-34 fixed in 0.4.0: settle, `SITE_ERROR`, pacing, step-group recovery).

## Platforms (owner-confirmed, do not re-ask)

- **Windows 10/11: supported and tested. Linux: tested by the owner on a real machine (2026-11-06) and works.**
  **macOS: tested on real Macs by the owner's testers (confirmed 2026-11-07)**; npm installs there since 0.8.6 (no `"os": ["win32"]`).
- The same steps everywhere: Chrome Web Store extension, then `npm install -g browserzap@latest` and `browserzap setup`.
  Details per system: `docs/SUPPORT_MATRIX.md` §1.

## Which browser MCP to use

When the person says "use browser app", "my Chrome", "the browser we use" or "BrowserZap", use **BrowserZap's tools** —
they act in the person's own signed-in Chrome. Do not open a separate Playwright, Puppeteer or headless browser for that
task, even when one is configured next to us: it has none of their logins, and the result is a different browser than
the one they meant. `browserzap setup` prints one line when it finds another browser MCP server configured
(`playwright`, `chrome-devtools`, `browser-use`, `puppeteer`, `stagehand`) — detection only, no config is changed.

## Verify before changing

```cmd
npm run verify                          :: lint (8 invariants) + typecheck + unit tests
npm run release:check                   :: version/protocol agreement + verify + build + package check (docs/RELEASE.md)
npm run build                           :: webpack -> extension/
npm run build:e2e                       :: webpack --env e2e -> extension-e2e/ (test timers only; never shipped)
npm run test:e2e:fast                   :: ~11 min before a commit (needs build:e2e)
npm run test:e2e                        :: 381 real-browser tests in thirty-five files, E2E build, 24 min at one worker, 13.5 min at two (before a PR); two files at once only with 4.5 GB free and 8+ CPUs, or --workers=N
npm run test:e2e:parallel               :: the same, two files at a time (wants 4.5 GB free: 1.5 GB reserve + 1.5 GB per file; scripts/e2e-workers.mjs)
npm run test:e2e:per-file               :: the same, one process per file, one at a time (a busy or small machine; same result)
npm run test:e2e:real-timers            :: the same suite against production timers, ~15 min+ (nightly/release)
npm run compare:duplicates              :: look-alike targeting vs Playwright MCP + Chrome DevTools MCP
npm run bench:fingerprints              :: automation signals a page sees, per tool (docs/BENCHMARKS.md)
npm run check:chrome                    :: guided check in the owner's real Chrome
npm run logs                            :: session log (docs/SESSION_LOG.md)
npm run demo                            :: headed 14-step walkthrough -> artifacts/demo/
npm run benchmark                       :: vs Playwright MCP + Chrome DevTools MCP
node scripts/demo-report.mjs            :: -> artifacts/browserzap-demo-report.html
node bridge-server/index.js setup           :: register the native messaging host (npx browserzap setup)
node bridge-server/index.js run <wf> --params <file.csv>  :: run a saved workflow per row, no agent
node bridge-server/index.js doctor          :: host manifest, registry, extension id, bridge, MCP clients (--json)
node bridge-server/index.js profiles        :: connected and known Chrome profiles, versions, builds, bridge port (--json)
node bridge-server/index.js --extension     :: plant the built extension under the user's profile
node bridge-server/index.js --uninstall [--purge]
```

## Key code

| File | Responsibility |
|---|---|
| `src/engine/page-engine.ts` | Isolated-world snapshot, exact matching, container naming (rows, cards), modal scoping, refs, visibility, risk, in-page click |
| `src/engine/{overlay,cursor,indicator,handoff,approval,note}.ts` | Person-facing overlays: the synthetic cursor and its text caret, the "agent in control" border and Stop pill, the approval ring, the hand-off prompt (**Your turn** + Done), the **Approve once / Deny** card, and the "the agent finished" note. Closed shadow roots; ignored by change tracking, snapshots and targeting |
| `src/theme/`, `src/engine/look.ts` | One look with browserzap.com, light and dark (D-0.10-4): `tokens.ts` the colours (`tests/theme.test.mjs` compares the three copies), `brightness.ts` whether a background is dark, `page.ts` the extension's own pages and the toolbar icon, `look.ts` the parts drawn on a page |
| `src/engine/under-point.ts` | What a press at a point would really hit: a click, drag, text selection and caret click are judged by that control, not only by the element the agent named |
| `src/selection/` | Select a phrase like a person (`text_select`): pure match rules, the page-side ops (`selectTextPrepare`, `selectTextCheck`, `formatAtCaret`), the action; reports formatting at the caret |
| `src/pointer/` | Drag and click-at-a-point (0.9): pure rules, the page-side `pointerPoints` op, `element_drag` with trusted mouse and drag events; borrows target/approval rules through a kit, imports no other feature |
| `src/actions/browser-actions.ts` | The dispatcher only: `HANDLERS`, `executeAction`, the dialog race (`raceDialog`, `lingering`), per-call timings, the kits handed to `src/pointer` and `src/selection`, and the exports the service worker imports |
| `src/actions/{policy,targeting,canvas}.ts` | The lower modules every action builds on, none of which imports another action module above it: `policy` (`checkPage`: http(s) and allowed origins; `gateChallenge`; `requireApproval`), `targeting` (`resolveTarget` with the stale-ref refresh, `describeResolved`, `targetWait`, `elementOf`, wait evidence), `canvas` (`settleUnlessCanvas`, `canvasCaveat`). `SITE_ERROR_NEXT` is in `site.ts` |
| `src/actions/{interact,forms,keyboard,waiting,upload}.ts` | One module per kind of acting call: `element_click`/`element_hover`/`browser_scroll`; `field_fill`/`select_option`; `browser_press_key` (keys and typed text); `wait_for_state`; `file_upload`. Each handler keeps its safety order, where a step applies (hover and scroll ask no approval): policy, approval, permissions, sensitive-field refusal, target re-check, `ensureDebuggerAttached` before CDP |
| `src/actions/{inspect,capture,viewport,style-fixes}.ts` | Page-level calls that never press: `page_inspect`/`page_measure`/`page_check`/console/network lists; `screenshot_capture` and the capture preparation; `page_viewport` and the sweep; `style_apply`/`style_list`/`style_remove`. `style_apply` writes CSS and `page_viewport` sets emulation |
| `src/actions/{polling,engine-client,input,verify,navigation,results,context}.ts` | One `poll()` for every wait; engine calls and target polling; trusted vs in-page input (`input.ts`: the only action file that sends presses, besides `src/pointer` and `src/selection`); postcondition watch; navigation; result shapes |
| `src/actions/debugger.ts` | The debugger session of a tab (D-35): attach and set-up, hold/release and the idle detach, the person's own Cancel (kept across a worker restart), the one `Network.enable`, the one `cdp()`. Sends no input. It must not import `emulation.ts` (that was an import cycle): `emulation.ts` registers its clean-up through `onSessionCleanup` (like `onTabReleased` for dialogs) |
| `src/actions/devlog.ts` | `page_console` / `page_network`: per-tab console and request buffers from the debugger connection, bounded, never logged |
| `src/actions/secret-redact.ts` | Credential redaction for every network debugging result (headers, URLs, bodies, frames, SSE, HAR), applied at capture; pure, unit-tested |
| `src/actions/{network-detail,dialogs,storage-view,css-styles,emulation}.ts` | 0.9.1 debugging tools: `page_request`/`page_stream`/`page_har`, `page_dialog` (and the dialog race in `executeAction`), `page_storage`, `page_styles`, `page_emulate` |
| `bridge-server/agent-guide.js`, `bridge-server/agent-guide/SKILL.md` | The agent guide `setup` installs: a `browserzap` skill and a marked rule block, so agents pick BrowserZap over Playwright; removed by `uninstall` |
| `src/actions/{settle,site}.ts` ↔ `src/engine/site-error*.ts` | Settle before acting (network quiet, bounded); the site's own error page: pure rules, DOM adapter, and the `SITE_ERROR` results |
| `src/types/limits.ts` ↔ `bridge-server/limits.js` | Every time limit, mirrored and checked by a contract test |
| `src/background/service-worker.ts` | The worker's wiring and what stays in one place because it shares many variables: the bridge and its status, `getState`, the session lifecycle (`createSession`, `cleanupSession`, `releaseSessionTabs`, `finishTask`), `handleBridgeMessage` and `routeAction` (every agent call), the approvals instance, the side panel's port and release, start-up. **Every `chrome.*.addListener` is registered here, at the top level, in a fixed order** (a listener added late or inside a function called later is lost when Chrome wakes the worker; compare the order in the built bundle when you touch it) |
| `src/background/runtime-messages.ts` | `chrome.runtime.onMessage`: the page engine's reports (recording, Comment mode, and the person's trusted **Stop**, **Done**, **Approve once / Deny**, each re-checked against the session that owns the tab) and the side panel's requests. service-worker.ts registers the listener and hands it what lives there (`RuntimeMessageKit`) |
| `src/background/handoff.ts` | Who has control of a tab: `takeControl` (Stop, the control switch), `handBack` (Done), `beginHandoff` (`task_pause`, a refused sensitive fill), `task_resume`; owns the pause waiters and the verification pages the person cleared |
| `src/background/{session-store,session-tabs,tab-ownership,tab-snapshots}.ts` | `session-store`: the `sessions` map and what survives a worker restart (tab group in storage.local, control state in storage.session, SEC-H10); `session-tabs`: main and helper tabs, adopt, trim, workspaces, joining or being given a tab (D-21, D-38); `tab-ownership`: the shared tabs and each tab's last agent, restored at start-up (`restoreSharedTabs`, `restoreTabOwners`); `tab-snapshots`: the state after each action for "since you were last here" (D-0.8-11) |
| `src/background/{calls,overlays,action-log,broadcast}.ts` | `calls`: running calls (`inflight`), the per-tab lock, `send`/`reply` and the notes for the next result; `overlays`: indicator, cursor, approval card, hand-off prompt and finished note on the page; `action-log`: the activity log, the status line and the redaction that keeps values out of both; `broadcast`: the throttled state delta to the panel. `calls` and `broadcast` are given the bridge and three worker functions once, right after the bridge is created (`connectCalls`, `connectBroadcast`) |
| `src/background/session-mode.ts`, `src/background/bypass.ts`, `src/permissions/bypass.ts`, `src/mode/` | The two modes (D-0.10-1, D-0.10-3). `session-mode`: `browser_set_mode`, the question window and its answer, the lock at the first page call, the person's switch over every agent. `bypass`: the person's own switch and its timer. `src/mode/` is the window itself (`mode.html`); only a trusted click there says yes |
| `src/background/profile-probe.ts` | `profile_info` and `profile_probe` (B4, B6): hosts only, a background probe tab, never a value or page text; `PROBE_READY_MS` is mirrored in the bridge (contract test) |
| `bridge-server/server.js` | Authenticated loopback-only WebSocket bridge: listener, loopback/Host/Origin checks, token and pairing, protocol check, rate and size limits, the rule that a profile answers only for its own calls (SEC-M1), call queue and delivery, agent sessions |
| `bridge-server/profile-router.js` | The profile side of the bridge (`createProfileRouter`, built by server.js): connected profiles and their names, aliases and build, which session is bound to which profile, name matching, `profile_info` / `profile_probe` questions and replies, `profiles` broadcasts. Sole writer of a session's `profile`; never sees the pairing token |
| `bridge-server/native-host.js`, `extension-id.js` | Chrome native messaging framing, the stable extension id and the `setup --dev` flag (see ADR-010) |
| `bridge-server/setup.js` | The `setup` command and its prompts, and the one place tests import every setup name from (it re-exports the modules below). Offers the agent guide |
| `bridge-server/host-install.js`, `setup-write.js` | The native host: launcher, host manifest, per-platform locations, the HKCU Chrome and Edge keys, Chrome policy checks, `register`/`unregisterNativeHost`. `setup-write.js` is the one atomic write (and its modes) for the host files and the client configs |
| `bridge-server/mcp-clients.js`, `mcp-client-check.js` | The MCP clients setup knows (file, TOML/JSON reading, plan, apply, other-browser detection); and the live check of a configured client for `doctor` (handshake, `cmdArg` cmd.exe quoting, system `cmd`/`taskkill` by full path) |
| `bridge-server/doctor.js`, `wsl.js` | `browserzap doctor` (text and `--json`); WSL detection, kept dependency-free because `index.js` asks `insideWsl` on every start |
| `bridge-server/extension-install.js`, `profiles-command.js` | `--extension` (the unpacked copy) and `uninstall`/`--uninstall` with its path guards (`unsafeTarget`); `browserzap profiles`. `index.js` is argument dispatch and start-up and loads these only for their command |
| `bridge-server/fs-util.js` | `writeFileAtomic`: the one write-beside-and-rename for the bridge's own files (private 0600 from the temporary file on, keep-mode and directory mode as options) |
| `bridge-server/ensure-bridge.js` | "Ensure a bridge listens" shared by the MCP server and the native host (bounded polls) |
| `bridge-server/mcp-server.js` | The MCP server's composition root: builds the pieces below, wires them together, runs a tool call (`callTool`, `executeTool`: the one path for live calls and workflow steps) and starts. |
| `bridge-server/mcp-bridge-link.js`, `mcp-auto-launch.js` | The WebSocket to the bridge (hello with the pairing secret, session, `bridgeRequest`, reconnect, goodbye; the only module that touches the socket, tells the rest through hooks); and starting Chrome when no extension is connected (profile-count cache, bounded wait) |
| `bridge-server/mcp-profile-tools.js`, `mcp-status.js` | `browser_list/select_profile`, `_profile_info`, `_profile_probe` and the profile remembered per client and folder; `browser_status` |
| `bridge-server/mcp-file-tools.js`, `mcp-feedback.js` | Downloads, saved HARs and `file_upload` checks; `feedback_list`/`_get`/`_wait` and the unread count |
| `bridge-server/person-wait.js` | A call that needs the person waits for them (D-0.10-6): repeats the same call, or `task_resume`, until they answer or 58 s are over. Tests set `BROWSERZAP_PERSON_WAIT_MS=0` unless they test the wait |
| `bridge-server/mcp-workflow-tools.js`, `mcp-composite-calls.js`, `mcp-transport.js` | The `workflow_*` tools, the recording and background runs (every step through `executeTool`); `form_fill` and `task_resume` built from ordinary calls; JSON-RPC over stdio (framing, `initialize`, progress, cancellation) |
| `bridge-server/tools.js` | Tool schemas, validator, `LOCAL_TOOLS` (answered by the MCP server) |
| `src/engine/comment.ts`, `src/background/comment-mode.ts`, `bridge-server/feedback.js` | Comment mode: picker and pins in the page, component read + element screenshot, batches stored for `feedback_get` (docs/COMMENT_MODE.md) |
| `bridge-server/workflows.js` | The one interface to workflows (mcp-server, panel, workflow-service, tests and the workflow archive get this module): re-exports the five modules below, no code of its own |
| `bridge-server/workflow-{schema,store,runner,history,recorder}.js` | `schema`: what a workflow may contain (name check, size and nesting limits, refs and approval ids refused, `SENSITIVE_SOURCE`, `STEP_TOOLS`) and parameters; `store`: the files under `workflows/` and their one atomic write; `runner`: `run()`, every step through the passed `execute`, never repeating a consequential step; `history`: per-step durations and blockers; `recorder`: recording from live calls. None requires `workflows.js` |
| `bridge-server/resolvers.js` | The resolver registry: what a failed step is blocked on, what clears it, and whether it may be retried in place (D-37) |
| `bridge-server/panel.js` | Side-panel workflow runner: built-in `panel` session (ADR-008) |
| `bridge-server/executor.js`, `workflow-service.js` | Shared action client, step execution and workflow rules (agent and panel) |
| `bridge-server/background-runs.js` | Background batches for one MCP session: runId, one-line status, cancel, re-run failed (values in memory only), the compact result |
| `bridge-server/param-sets.js`, `cli-run.js` | CSV/JSON parameter sets (side panel "Run for many", CLI); `browserzap run`, which drives the MCP server over stdio |
| `bridge-server/probe.js` | "Is a bridge listening, and which protocol?" (MCP server, health, bridge:restart) |
| `bridge-server/session-log.js` | Value-free session log |
| `src/background/workflow-panel.ts` | Panel relay and teach-by-demonstration orchestration |
| `src/styles/rules.ts`, `src/background/styles.ts`, `src/settings/StyleFixes.tsx` | Style fixes (D-0.9-1): CSS only, 64 KB per site, the overlay selector guard; `insertCSS` per tab and again on every page load; Settings → Style fixes |
| `src/permissions/rules.ts`, `src/background/permissions.ts`, `src/settings/` | Permissions (D-0.8-12): preparation goes ahead, commits ask; Allow / Ask / Block per category and "Always allow on this site"; the Settings page (`settings.html`, options page) the side panel's gear opens |
| `bridge-server/workflow-archive.js` | Version history, batch runs and local reports |
| `tests/e2e/` | Real-Chromium harness; `scenarios`, `stress`, `workflows` suites; benchmark and demo |
| `tests/helpers/` | Shared stdio stack |

## Styling

The side panel uses **Tailwind v4, compiled at build time** (`src/sidepanel/sidepanel.css` is the Tailwind source;
`npm run build:css` writes `dist/chrome/sidepanel.css`). The panel is **Preact** (`src/sidepanel/*.tsx`, entry
`main.tsx`, bundled by webpack; no Next.js, no runtime CDN). Style with utility classes in the components; add an
`@apply` component class only for a pattern repeated many times. Pass ARIA booleans as `'true'`/`'false'` strings
(Preact writes `aria-selected={true}` as an empty attribute). Every Settings field (`src/settings/`, ids such as
`#port-input`, `#token-input`, `#profile-input`) is part of the page's draft and applies only on the always-visible
**Save** (`src/settings/draft.ts`); a pasted token is held in page state and never rendered back. The E2E
harness pairs through the same background messages (`set_token`, `connect`), not through those fields. Never load a CDN in an
extension page (MV3 CSP, lint INV-3). Plain classes such as `.status-dot`, `.approval-btn`, `.wf-start` are
JavaScript and test hooks: keep them.

## Known traps

- **Background tabs.** Since 0.8.5 the debugger sends `Emulation.setFocusEmulationEnabled { enabled: true }` when it
  attaches, so clicks, keys and typing use Chrome's trusted path even when the tab is not in front (D-0.8-10,
  F-3). The in-page fallback (D-14) remains only for a tab where Chrome refuses the debugger, and results still say
  `clickVia: "dom"` / `input: "dom"`. Focus emulation makes a background tab report `visibilityState: "visible"`;
  tests must ask `chrome.tabs` (`stack.tabActive()`), never the page, whether a tab is in front. Headless Chromium
  still renders background pages, so this is the class of bug
  `npm run demo` (headed) exists to catch: after changing click, key or tab behaviour, run it, not only
  `npm run test:e2e`.
- **Every trusted press must yield first.** Input over CDP is trusted like the person's, so each path that sends `mousePressed`
  (a click, a drag, a text selection, a caret click, a file chooser) must first name its point to the page
  (`yieldAt` / the aim of `aimAndCheck`, `src/engine/yield.ts`) so Stop, the approval card and Done take no pointer events
  there for that moment. A new press path that forgets this lets an agent approve itself;
  `tests/contract.test.mjs` lists the files that may press.
- **Tab groups disappear.** Chrome deletes a group when its last tab closes; never assume
  `session.tabGroupId` is still valid (D-20). A session must never move to a tab the agent did not
  choose without saying so. Since 0.8.5 that rule is D-0.8-11, not D-21: the agent's own tab stays its tab when the
  person clicks, types or navigates in it or activates another tab of the group (no `NO_ACTIVE_TAB` for a moved focus);
  the next result carries a value-free `tabChanges` note and says to `page_inspect` first.
- **A JavaScript dialog pauses the renderer.** While an alert/confirm/prompt is open, every engine call and many CDP
  `Page.*` commands wait until it is answered. Any wait that can run while one is open must be bounded, and the worker
  must not read the page (`dialogIsOpen`). An action that opens one returns at once (`raceDialog`); anything else gets
  `DIALOG_OPEN` until `page_dialog` answers it. `tests/e2e/debug-tools.e2e.mjs` pins the timing.
- **Redact at capture, never at return.** Network headers, URLs, bodies, frames and SSE text go through
  `secret-redact.ts` before they enter a buffer or the body cache, so no path (result, HAR, saved file) can hand on a
  credential. Do not add a debugging read that bypasses it, and keep cookie and storage *values* unread.
- **Validator lookups** must use own properties (`Object.hasOwn`), never `schema.properties[key]`
  (D-22).
- **The Stop pill must never be reachable by the agent.** The pill is the one overlay part that takes
  pointer events, so `resolve` treats our hosts as "not covering" a target and the pill turns
  pointer-transparent for the moment of an agent's own trusted click (`stepAside`). Drop either and
  a control under the pill is reported as covered — or the agent's click presses Stop. The step-aside is bounded for
  the pill only (D-0.9-4): after 2.5 s of unbroken presses beside it, it is pressable for 0.6 s whatever the agent
  does, so an agent that keeps pressing near it cannot make Stop unreachable. The card and Done have no such bound.
- **Done has the same rule as Stop, for a different reason.** The hand-off prompt's **Done** button
  hands control back, so an agent that could press it would unlock itself. It acts only on a trusted
  click, it is `tabIndex = -1` (a trusted Tab + Enter must not reach it), and the service worker
  re-checks that the hand-off is still open for that tab (`session.pause.id`). The prompt is drawn by
  `src/engine/handoff.ts`, and every way a hand-off starts (a refused sensitive fill, `task_pause`)
  goes through `beginHandoff`/`handBack` — one lock, one hand-back path, with the side panel's button.
- **Approve once / Deny / Always allow on this site follow the same rule as Done, and for the same reason.** The card
  (`src/engine/approval.ts`) is drawn beside the element a pending approval names; its buttons act
  only on a trusted click, are `tabIndex = -1`, and only tell the service worker the approval id it
  already issued — the worker re-checks the approval is still pending for the session that owns the
  tab (`engine-approval`, `decideApproval`). It steps aside (`approveStepAside`, called from the
  cursor before a click) so the agent's own trusted click can never press it. The toolbar badge
  (`chrome.action.setBadgeText`, `updateBadge` in the service worker) shows while an approval or a
  hand-off waits and clears after. Removing any one of these lets an agent approve itself.
- **Our own buttons also ask whose click it was.** Approve, Deny, Always allow, Done and Stop ignore a click `pressedByAgent`
  recognises (`src/engine/overlay.ts`): a press the agent announced that arrives after the 1.2 s step-aside is still the agent's. A
  new button that decides something for the person needs the same check beside `event.isTrusted`.
- **A hand-off brings the tab to the front.** That is deliberate (the person is asked to type), and it
  means the old "this call used the background-tab path" assumptions can break: in the E2E suite, put
  the tab back with `stack.background(fragment)` before asserting `clickVia: "dom"` or `input: "dom"`.
- **The cursor stays up between actions.** It is parked at the last action point and goes with the
  indicator's idle timing (`INDICATOR_IDLE_MS`), not a per-action timer; in a text field it is a
  blinking caret, never an arrow. `element_click` and `select_option` pass `marker: 'arrow'` because a
  click is not typing.
- **The debugger is let go of (D-35).** `chrome.debugger` is detached at session end, when the person takes the tab, and after `DEBUGGER_IDLE_MS` without an action. Every action that needs CDP must call `ensureDebuggerAttached` first (it does today: click, key, navigate); never assume a tab is still attached from an earlier call. Network diagnosis is `unknown` until the next attach.
- **Session tabs (D-36, D-38, K-7).** A session has one **main** tab (its first) and **helpers** (`browser_new_tab`, and tabs the site opens from a session tab). `close_tab` closes a helper; on the main tab, or with `all: true` (sent as `finish_task`), it ends the task: the session's tabs are released by the session-end rules below and a fresh task starts while the MCP connection, session id and profile binding stay (perf wave 1: an MCP client such as Claude Code keeps its process for the whole conversation, so before this the group, the border and the debugger stayed for hours; no tool text may say the main tab cannot be closed); at `MAX_SESSION_TABS` a new helper closes the least recently used one; after `TAB_TRIM_IDLE_MS` idle a session keeps `MAX_IDLE_TABS`; when the session ends **every tab still in its group closes, the one on screen included** (owner decision 2026-10-30: the group is the contract — the old `personIsLooking` keep rule left a duplicate tab after every run). A tab the person dragged out of the group is theirs and stays. The one exception is an open hand-off whose tab the person typed in or whose page they moved while it was open (`handoff` op `status` returns `typed`; `pause.moved`): it is ungrouped, kept, and gets the "the agent finished — this tab is yours" note (`src/engine/note.ts`), as does any tab they dragged out. A clean MCP exit sends `session_end` (immediate); a dropped connection gets `SESSION_GRACE_MS` in the bridge and the extension to come back with the same session id. Any agent-side probe socket must end with `session_end` (probe.js and the MCP server do) or its tab lingers for the grace period.
- **The resolver never repeats a step that may have acted.** `bridge-server/resolvers.js` classifies a failed step and
  the runner waits (as a real `wait_for_state` call) then retries the same step. A click or key press is retried only
  when it provably did not run (`TARGET_NOT_FOUND`, `TARGET_NOT_INTERACTABLE`, `STALE_SNAPSHOT`) or under
  `click_no_effect`: reversible, `noObservableChange`, **and `requestsStarted === 0`**. A consequential step, a step
  that needed approval and a sensitive fill are never retried. Every `retry_step` resolver must be `retry_reversible`;
  `tests/resolvers.test.mjs` pins the rule, so do not widen it.
- **The side panel belongs to one tab (panel-scope.ts).** It is off by default and enabled per tab
  (`sidepanel.html?tab=<id>`): where the person clicks the icon and on tabs a session adopts. The panel holds a
  `sidepanel-tab:<id>` port from page load; when it drops and the tab is still in front, `panelClosed` decides by
  `src/background/panel-release.ts` (D-0.8-11): only a tab in `sharedTabs` is handed back (`releaseTabToPerson`,
  ungrouped, kept, `tabNotice`); an agent-owned tab keeps its agent, and either way Comment mode and a recording on that
  tab end. A tab switch hides the panel and releases nothing. Tests open the panel as a page without `?tab`, which
  shows every session.
- **Profiles: never guess; list → alias → select.** More than one Chrome profile connected and no choice made is
  `PROFILE_REQUIRED`, and its `nextAction` is the path: `browser_list_profiles` (each entry carries `connected`,
  `lastSeenAt`, `buildId`, the names it answers to and `supported`; `known` lists profiles that connected before and are
  not connected now, with the one fix), match the person's words to a label, an alias or a unique substring, then
  `browser_select_profile`. Ambiguous input returns candidates — never pick one. `browser_profile_probe { url }` answers
  "which one am I logged into" read-only (one background tab per profile, ≤ 4, ≤ 10 s each, verdicts name their signal);
  `browser_profile_info` gives hosts and counts, never titles. **Switching closes tabs**: `bindSession` sends
  `session_end` to the previous profile and its tab group is cleaned up, so a session that has already acted moves only
  with `rebind: true` and is told the count first. **Private/Incognito is not a profile** — BrowserZap cannot act there.
  One owner-approved exception to "never guess" (perf wave 1): the profile a client last chose in a working folder is
  bound again on the next session's first call only when nothing is chosen yet and exactly that profile is connected
  (docs/MULTI_PROFILE.md; `browserzap profiles --forget` clears it).
- **A dialog pauses the renderer, so a `TIMEOUT` may be an unhandled dialog.** An `alert`, `confirm`, `prompt` or
  `beforeunload` blocks the tab's main thread: nothing the agent sends runs, so the next action times out and the site
  gets blamed. Every result that finds one carries `evidence.pendingDialog`; answer it with
  `page_dialog { action: "accept" | "dismiss", promptText? }` and never retry the timed-out action first. An unhandled
  dialog also looks like a blank snapshot, so check `pendingDialog` before re-resolving a target.
- **`page_request`, `page_stream` and `page_har` read network detail, never values or credentials.** `page_request`
  redacts `Authorization`, `Cookie` and `Set-Cookie` and caps the body at 64 KB, `page_storage` returns cookie metadata
  and storage key sizes only, and none of it is logged — keep it that way: a header that arrives redacted stays
  redacted, and no result ever carries a cookie value, a field value or page text.
- **Test streams.** In tests, do not `close()` a second `readline` on a child's stdout; it pauses the
  shared stream. Use a `data` listener.
- **The npm package has no `extension/`, and the store owns the protocol clock.** The Chrome Web Store
  (`bbnmhaonicbmljhbahimpgfafbjoijpe`) ships the extension; `npm run build` writes `extension/` only for developers, the
  E2E suite and `npm run package:store`. Native messaging accepts the unpacked id `gienkaoaimdjmcjdejjanmbkpfakmkno`
  only after `browserzap setup --dev` (a saved flag; a plain `setup` restores store-only and says so), and the protocol
  is never bumped on npm ahead of the store — the bridge must accept the previous store build for one release
  (ADR-013, docs/RELEASE.md §0).

## Ground rules

- Do not commit, push or open a pull request unless the user asks. When asked, work on a `feature/…` or `fix/…`
  branch off `main` and merge through a PR (docs/DEVELOPMENT_WORKFLOW.md); never commit straight to `main`.
- Never add a fixed sleep. Waits are bounded polls (ADR-007); only failures that can clear up are waited on.
- The bridge is loopback-only and authenticated; do not weaken either.
- Never add arbitrary code execution (`execute_js`) or log form values, credentials or page text.
- Workflow steps must go through `executeTool`; never add a replay-only path that skips extension
  policy. Never store refs, approval ids or sensitive values in a workflow.
- Keep outbound network calls out of `src/` (INV-7) and include licence notices in packages (INV-8).
- The project has one licence, AGPL-3.0-only, in one root `LICENSE`. The upstream MIT notice lives in `THIRD_PARTY_NOTICES.md`:
  never delete it, and never add a second licence file (INV-8).
- Native messaging (`host-install.js`, driven by `setup.js`, ADR-010) is registered per user under HKCU. Tests must inject the
  registry runner and a sandbox config dir, or use `--no-registry`; never run `setup` against the
  real registry or edit the owner's real Claude Code / Codex / Cursor configs. Both uninstall spellings accept `--no-registry`. In sandbox tests also set
  `BROWSERZAP_REG_BIN` to a harmless program (for example `node.exe`) first. The extension's private
  key is at `%USERPROFILE%\.browserzap-extension\key.pem` — never print, copy or commit it.
- The signing key of the retired Pro plan may still be in `%USERPROFILE%\.browserzap-licensing\`: never read it into
  output, copy it into the repository or log it.
- `npm run lint` enforces eight security invariants; `npm run verify` must pass before a change is done.
