## Phase 6f item log
Implementer, 2026-12-21. Checkout D:\projects\browserzap-6e (detached at ea7282c = round 6e on top of 6c, own node_modules). This section describes the working tree before integration. `src/background/service-worker.ts` was 3137 lines (CRLF in the working tree, LF in git); it is now 1313. Method: a script (`gen.cjs` in the scratchpad) built every new file and the new service-worker.ts from `git show`-equivalent HEAD lines, copying line ranges as blocks in HEAD order, so each declaration body is a copy and not a retype; the hand-written parts are the headers, imports, two hooks, two restore wrappers, one getter and the message kit.

### State and persistence table (written before any seam was chosen)
Every module-level variable of service-worker.ts at HEAD. "Persisted" = what is written to chrome.storage and read back after a worker restart.

| variable (HEAD line) | written by | read by | persisted | now lives in |
|---|---|---|---|---|
| `sessions` Map (78) | `createSession` (set), `session_end` handler and the orphan-grace timer (delete); session objects are mutated in place by almost everything | almost everything | the tab group, main tab and workspaces of each session: `bz_sessions` in storage.local (`persistSessions`, cap 20, removed by `forgetSavedSession`); read lazily in `createSession` on `session_start`, not at worker start | session-store |
| `actionLog` (79), `activity` (114) | `addLog`; `setActivity` / `clearActivity` | `getState`, the delta fingerprint | no (the per-tab conversation is kept by transcripts.ts, written from `addLog`) | action-log |
| `panelTabs` Set (86) | the `sidepanel-tab:<id>` port (add; delete after the grace), `tabs.onRemoved` | `updateBadge`, `applyUpdateWhenIdle`, the approver's `watched`, `createSession` (auto-join) | no (the panel reconnects its port after a restart) | stays |
| `conflictReason`, `connectedProfiles`, `authorizationError`, `versionError`, `nativeHostAvailable` (88-104) | bridge callbacks (`set_token` also writes `authorizationError`) | `getState` | no (the bridge reports them again on connect) | stay |
| `profileAliases` (100) | `set_profile_label`, `set_token`, start-up | the same three (never `getState`) | `bz_profile_aliases` in storage.local, read in the start-up `Promise.all` | stays (reached from runtime-messages through the kit) |
| `RESUME_MAX_WAIT_MS` (106), `pauseWaiters` (172), `clearedChallenges` + cap (177-178) | `handleResume`, `takeControl`, `handBack`, `releaseSessionTabs` | the same, and the action context's `challengeCleared` | no; the pause itself is saved with the control state (below) | handoff |
| `inflight` (183), `tabLocks` (185), `finishing` (512), `FINISH_WAIT_MS` (515) | `handleBridgeMessage`, `finishTask`, `withTabLock` | `takeControl`, `cleanupSession`, `finishTask`, the bridge status callback, the `cancel` message | no | calls |
| `workflowPanel`, `commentMode` (330-331) | assigned once, right after `bridge` | `getState`, listeners, `endPersonModes`, the message switch | `commentMode` keeps its batch in storage.session (`bz_comment_batch`, its own module) | stay |
| `bridge` (333) | const | `send`, `getState`, the message switch, start-up | token/port/label in storage.local (`bridgeToken`, `bridgePort`, `bz_profile_label`), read in the start-up `Promise.all` | stays (handed to calls once) |
| `orderedNote` queue (476) | `queueNote` | itself | no | overlays |
| `SESSIONS_KEY`, `persisting`, `CONTROL_KEY`, `controlWrites` (768-821) | `persistSessions`, `forgetSavedSession`, `saveControl`, `forgetControl` | `loadControl` (waits for earlier writes) | control mode and open pause of each session: `bz_control` in storage.session (SEC-H10, cap 20); read in `createSession` | session-store |
| `sharedTabs` (1101) | join, `share_tab`, `tabs.onRemoved`, `releaseTabToPerson`, `freeSharedTab` | many | `bz_shared_tabs` in storage.session; read once at start (inline at HEAD) | tab-ownership (`restoreSharedTabs`) |
| `tabOwners` (1190) | `rememberOwner` | `chatOwner`, `adoptChatTab`, auto-join, `giveTabToAgent` | `bz_tab_owners` in storage.local (cap 60); read once at start (inline at HEAD) | tab-ownership (`restoreTabOwners`) |
| `tabSnapshots`, `snapshotsInFlight` (1109, 1115) | `rememberTabSnapshotLater`, `forgetTabSnapshot`, `releaseSessionTabs` | `previousTabSnapshot` | no | tab-snapshots |
| `trimTimers` (1253), `remindedTabs` (1257), `workspaceTitles` (2650) | `scheduleIdleTrim`, `helperReminder`, `joinTabToSession`, the group-removed listener | `handleBridgeMessage`, `releaseSessionTabs`, `list_tabs` | no (titles are read back from Chrome after a restart) | session-tabs |
| `tabNotes` (1255) | `noteForAgent` | `reply`, `releaseSessionTabs` | no | calls |
| `orphanTimers` (1259) | bridge status callback, `createSession`, `session_end` | the same | no | stays |
| `approvals` and friends (1384) | `createApprovals` | `getState`, `releaseSessionTabs`, `updateBadge`, the message switch | no | stays |
| `broadcastTimer`, `broadcastUrgent`, `lastBroadcastAt`, `broadcastTracker` (2503-2543) | `broadcastState`; `get_state` resets the tracker | itself | no | broadcast |
| `updateWaiting` (2554), `panelReleases` (2586) | `onUpdateAvailable`; the panel port | `applyUpdateWhenIdle`; the port | no | stay |

Start-up order at HEAD and now (checked, see "Execution order" below): module-level reads of the imported modules (debugger.ts `bz_user_detached`, ...) -> `new WebSocketBridge` (its alarm listener) -> Comment mode's `bz_comment_batch` -> `bz_shared_tabs` -> `bz_tab_owners` -> the tabs / debugger / storage listeners -> `onUpdateAvailable` -> the two `onConnect` -> `tabGroups.onRemoved` -> `onMessage` -> `initPanelScope` (panel behaviour, action click) -> `bz-history-prune` alarm and its listener -> `pruneTranscripts` -> the `Promise.all` of storage and instance id that sets identity and calls `bridge.connect()`. Sessions and control state are not restored at start-up; they are read when the bridge announces the session (`createSession`), as before.

### Seams chosen, and what was left alone
Rule used: a module owns its state and exposes functions; where a piece needs many of service-worker.ts's own variables it stays.

New files (lines): session-store 113, broadcast 66, calls 94, action-log 182, overlays 94, handoff 300, profile-probe 314, tab-snapshots 81, tab-ownership 88, session-tabs 328, runtime-messages 381; service-worker.ts 3137 -> 1313; agent-tab-urls.ts 25 -> 32. Total 3137 -> 3354 for the twelve files of the worker plus 7 lines in agent-tab-urls.ts (headers, imports, export lists, two hooks, the kit).

| module | contents | imports from the worker's modules |
|---|---|---|
| session-store | `sessions`, `PANEL_SESSION_ID`, `persistSessions`, `forgetSavedSession`, `saveControl`, `forgetControl`, `loadControl` | none |
| broadcast | `broadcastState`, the delta tracker, the gap; three hooks set once (`connectBroadcast`: `updateBadge`, `getState`, `applyUpdateWhenIdle`) | state-delta |
| calls | `inflight`, `tabLocks`/`withTabLock`, `finishing`/`waitForFinish`, `tabNotes`/`noteForAgent`, `send`, `reply`; the bridge is set once (`connectCalls`) | none |
| action-log | `actionLog`, `addLog`, the status line (`activity`, `setActivity`, `clearActivity`, `currentActivity`), `describeActivity`, `redactParams` | broadcast, session-store, transcripts |
| overlays | indicator, cursor, approval card hide, hand-off prompt (`drawPrompt`, `docIdNow`), finished note, `clearAgentOverlays`, the ordered note queue | note-queue |
| handoff | `takeControl`, `handBack`, `beginHandoff`, `handlePause`, `handleResume`, `handOffSensitive`, pause waiters, cleared challenges | action-log, approvals, broadcast, calls, overlays, session-store, session-tabs |
| profile-probe | `profileInfo`, `profileProbe`, the probe signals and `handleProfileAction` | agent-tab-urls, calls |
| tab-snapshots | the "since you were last here" snapshots | tab-changes |
| tab-ownership | `sharedTabs`, `tabOwners`, `restoreSharedTabs`, `restoreTabOwners`, `chatOwner`, `freeSharedTab`, `ownedBySession` | session-store |
| session-tabs | `tabBelongs`, `getSessionTab`, main/helper tabs (D-38), `adoptTab`, trim and idle trim, `sessionTabs`, workspaces, `joinTabToSession`, `autoJoinOnPanelOpen`, `giveTabToAgent`, `adoptChatTab` | action-log, broadcast, calls, close-tabs, panel-scope, session-store, tab-ownership |
| runtime-messages | `handleRuntimeMessage`: the whole `chrome.runtime.onMessage` body (engine-recorder, engine-comment, engine-control = Stop, engine-handoff = Done, engine-approval = Approve once / Deny, and the side panel's switch) | action-log, broadcast, handoff, overlays, session-store, session-tabs, tab-ownership, transcripts |
| agent-tab-urls (existing) | gained `createAgentTab`, which uses the hold the file already owns; the profile probe and `new_tab` share it | none |
| service-worker | the bridge and its status variables, `getState`, `createSession`, `cleanupSession`, `releaseSessionTabs`, `finishTask`, `handleBridgeMessage`, `routeAction`, the approvals instance, `updateBadge`, `applyUpdateWhenIdle`, the panel port and release (`panelClosed`, `endPersonModes`, `releaseTabToPerson`), start-up, and every `chrome.*.addListener` | all of the above |

Graph: leaves session-store, calls, broadcast, overlays, tab-snapshots, agent-tab-urls; then action-log, tab-ownership, profile-probe; then session-tabs; then handoff; then runtime-messages; then service-worker. No moved module imports service-worker.ts (grep: 0 hits). Cycle check (`cyc.js` over src, 137 files): the only strongly connected component is engine/{handoff,interact,snapshot,yield}.ts, which was there before and is untouched.

Left in service-worker.ts on purpose:
- `createSession`, `cleanupSession`, `releaseSessionTabs`, `finishTask`: the session end reaches into every state (approvals instance, `panelTabs`, hand-off waiters, tab bookkeeping, activity, debugger). Moving it would mean exporting all of them or a kit of about twenty members; after this round it imports them and stays readable in one place.
- `handleBridgeMessage` / `routeAction` (460 lines): they are the dispatcher over all of the above; `routeAction` is one function of 340 lines and splitting it is not a pure move.
- The bridge, its status variables and `getState`: written by bridge callbacks and the panel's `set_token`, read by `getState`; five of them have no other reader.
- `panelClosed`, `endPersonModes`, `releaseTabToPerson` need `commentMode` and `workflowPanel`, which are created next to the bridge because the bridge's callbacks use them; `panelTabs`, `updateBadge` and `applyUpdateWhenIdle` read the sessions, the approvals instance and `commentMode` together.
- Every `chrome.*.addListener` call. The bodies call into the modules, but the registrations are still literally in service-worker.ts in HEAD order. This is what keeps the "registered synchronously at the top level, in the same order" rule checkable in one file. `chrome.runtime.onMessage.addListener` now delegates to `handleRuntimeMessage`.

### Lines that are not verbatim
Every non-blank line of the old file was compared with every non-blank line of the new files (service-worker.ts and the eleven new files, plus the lines added to agent-tab-urls.ts), exact text, both directions, as a multiset (`cmp-lines.cjs`; the same on whitespace-trimmed text; `cmp-classify.cjs` pairs the rest). Old: 2913 non-blank lines; new: 3108. Of the 105 old lines that are not in the new files unchanged, 71 differ only by an added `export ` and 10 only by indentation; 24 are listed below. Nothing was dropped: no comment and no divider line is missing (the dividers moved with their code).
1. `export ` added in front of 71 declarations that another module now uses (listed by the script; no other change to those lines).
2. Indentation only, 11 lines (the comparison shows 10: one is a `}).catch(() => {});` whose text also exists elsewhere): the two start-up reads (`chrome.storage.session.get(SHARED_KEY)...` 3 lines, `chrome.storage.local.get(TAB_OWNERS_KEY)...` 8 lines) are now the bodies of `restoreSharedTabs()` and `restoreTabOwners()` in tab-ownership.ts, each wrapped in a function (new: doc comment, `export function ...(): void {`, `}`) and called from service-worker.ts at the place the statements used to run (before `createApprovals`; nothing with an effect lies between). The recorded call order is identical, see below.
3. Changed lines of service-worker.ts: the import block (replaced by one for the new modules; the names that are no longer used there are gone, `holdAgentTabUrl`, `isSafeUrl`, `dialogIsOpen`, ...); `activity,` -> `activity: currentActivity(),` in `getState` (the variable now lives in action-log.ts); the `onMessage` registration, `chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {` ... `});` -> one delegating line, with a `runtimeKit` object (getters for `workflowPanel`, `commentMode`, `profileAliases`, `authorizationError`, a setter for the last two, and `bridge`, `getState`, `approvals`, `decideApproval`) in front of it.
4. Added to service-worker.ts: a three-line comment and `connectCalls(bridge); connectBroadcast({ updateBadge, getState, applyUpdateWhenIdle });` right after `new WebSocketBridge(...)` and before `createWorkflowPanel` (no listener or chrome call lies between, and nothing calls `send` or `broadcastState` before this line: they are reached from bridge callbacks and listeners); `restoreSharedTabs(); restoreTabOwners();`.
5. runtime-messages.ts: the function header (`export function handleRuntimeMessage(kit, message: any, sender, sendResponse): boolean {`, the closing `});` -> `}`), one line `const { bridge, getState, approvals, decideApproval, workflowPanel, commentMode } = kit;` (read at call time, so a body that says `workflowPanel?.` still sees the instance created after the bridge), and four lines that wrote the worker's variables: `profileAliases = aliases;` -> `kit.profileAliases = aliases;`, `profileAliases = normalizeAliases(...)` -> `kit.profileAliases = ...`, `aliases: profileAliases,` -> `aliases: kit.profileAliases,`, `authorizationError = null;` -> `kit.authorizationError = null;`. `isOwnExtensionPage` moved verbatim (only this handler used it). The `RuntimeMessageKit` interface is new (ten lines).
6. broadcast.ts: three `let` hook variables and `connectBroadcast` (new, seven lines) so the timer body stays verbatim and calls `updateBadge()`, `getState()` and `applyUpdateWhenIdle()` as before.
7. calls.ts: `let bridge!: ...` and `connectCalls` (new, four lines) so `send` stays `bridge.send(message);`.
8. action-log.ts: `currentActivity()` (new, three lines).
9. agent-tab-urls.ts: `createAgentTab` added with its doc comment unchanged (`export` added); the file header's "Pure, unit-tested" sentence now says the hold is pure and `createAgentTab` is the one place that opens a tab with it.
10. A header comment of four to six lines and an import block at the top of each new file.
Nothing else: no renamed identifier, no changed condition or string, no reordered statement inside a function. Blank lines differ. `PROBE_READY_MS` and every other constant keep their value.

Comment-only edits elsewhere: src/sidepanel/App.tsx:164, Dock.tsx:21 and :82, src/types/protocol.ts:513 (they named service-worker.ts for `activity` and `sharedTabs`), tests/background-runs.test.mjs:389, tests/bridge.test.mjs:1039, tests/e2e/call-ids.e2e.mjs:5, tests/e2e/concurrent-agents.e2e.mjs:319, docs/design/FIND_ACROSS_PROFILES.md:19, docs/design/FEATURE_MODULES.md line count row, AGENTS.md key-code table (the one service-worker row became six rows, nothing else touched).

### Checks that name files (all read service-worker.ts; each was looked at)
| check | read | moved code in reach? | change |
|---|---|---|---|
| tests/action-layer.test.mjs R2-07 "finish wait is bounded at 15 s" (`FINISH_WAIT_MS`, `waitForFinish`) | service-worker.ts | yes, both moved to calls.ts | reads calls.ts |
| tests/action-layer.test.mjs R2-07 "registered for cancel before it waits" (`handleBridgeMessage` text) | service-worker.ts (through the same loader) | the handler did not move; the loader now returns calls.ts, so the test reads service-worker.ts itself and still calls the loader | failed once (first run) because of that, fixed |
| tests/bridge.test.mjs "fast relay: reply() puts type and id first and session last" | service-worker.ts | yes, `reply` is in calls.ts | reads calls.ts |
| tests/close-tabs.test.mjs "never closes or ungroups a list of tabs in one call" | service-worker.ts | **yes: `chrome.tabs.remove(tabId)` of the probe tab moved to profile-probe.ts, and `trimSessionTabs` and the rest to session-tabs.ts** | now reads every `src/background/*.ts` except close-tabs.ts (the helper); also asserts that service-worker.ts, profile-probe.ts and session-tabs.ts are among them. Wider than before, never narrower |
| tests/contract.test.mjs "profile probe bound" (`PROBE_READY_MS`) | service-worker.ts | yes | reads profile-probe.ts |
| tests/contract.test.mjs SEC-H10 "cannot write the control state back" (`saveControl`) | service-worker.ts | yes | reads session-store.ts |
| tests/contract.test.mjs "the worker bounds what it remembers" (`setBounded(clearedChallenges...)`, no `clearedChallenges.set(`, the `tabGroups?.onRemoved` listener) | service-worker.ts | the first two moved to handoff.ts; the listener stayed | the `setBounded` line is read in handoff.ts, the `.set(` ban now covers every `src/background/*.ts` (the map is exported), the listener is still read in service-worker.ts |
| tests/contract.test.mjs `bridgePort: bridge.bridgePort` | service-worker.ts | stayed | none |
| scripts/lint.mjs (INV-1, INV-5, INV-7 ...) and the "only these files send a mouse press" contract test | walk `src/` | covered by construction; new files are covered at once | none |
No test reads the other new files by name. Proof that the checks bite (a temporary violation each, then restored; `cmp` identical to the saved copy, `git status` shows only the intended files):
1. `if (sessions.get(session.id) !== session) return;` removed from `saveControl` in session-store.ts: contract.test.mjs fails "SEC-H10: a call still running when its session ended cannot write the control state back".
2. `chrome.tabs.remove([tabId, 1])` in profile-probe.ts: close-tabs.test.mjs fails with "profile-probe.ts: chrome.tabs.remove/ungroup([tabId, 1]): use closeTabs / ungroupTabs for a list" (the old check, which read only service-worker.ts, would have passed).
3. `fetch("https://example.invalid")` appended to handoff.ts: lint fails "INV-7 src/background/handoff.ts: uses fetch()".
4. `FINISH_WAIT_MS = 16_000` in calls.ts: action-layer.test.mjs fails "R2-07: the finish wait is bounded at 15 s ...".

### Builds, before and after (production and E2E)
Baselines were built at HEAD before any edit (`npm run build`, `npm run build:e2e`, copied aside); "after" is the final tree. `dist/chrome` compared:
- File set identical (background.js, engine.js, settings.js, settings.html, sidepanel.js, sidepanel.css, manifest.json, fonts, icons, ...; the E2E build also has browserzap-e2e-build.json). engine.js, settings.js, sidepanel.js, sidepanel.css, manifest.json are byte-identical in both builds.
- background.js: production 264,565 -> 265,123 bytes (+558), E2E 263,891 -> 264,449 (+558). The growth is the two hook functions, the two restore wrappers, `currentActivity`, the kit with its getters and setters, the handler's destructuring line, and cross-module exports that terser could no longer inline.
- Execution order: instead of ordering `addListener` calls by position in the file (which misses `new WebSocketBridge`'s own alarm listener, registered when the constructor runs), the built background.js was run once in a vm with a recording `chrome` (rec.cjs): every call on `chrome.*` in the order it happens, with the string literals of each listener function, plus every timer and WebSocket. 50 calls in both builds, in both production and E2E, and the sequences are identical, including the listener order (tabs.onRemoved/onUpdated, debugger.onEvent/onDetach, storage.onChanged and alarms.onAlarm of the action modules and the bridge, Comment mode's `bz_comment_batch` read, `bz_shared_tabs`, `bz_tab_owners`, tabs.onActivated, onUpdated, debugger.onDetach, onRemoved, storage.onChanged, onCreated, onReplaced, runtime.onUpdateAvailable, onConnect x2, tabGroups.onRemoved, runtime.onMessage, sidePanel set-up, action.onClicked, `bz-history-prune` alarm + listener, the start-up reads), the same storage reads and the same timers. The only textual difference is inside the `onMessage` listener's own function text: terser inlined `handleRuntimeMessage` into the listener in both builds, and the minified names in two template strings differ (`${t}` / `${n}`), and a `"panel"` literal appears once more (below).
- String literals: both bundles parsed with acorn, every string literal and template chunk counted: 1,752 distinct in each, 7 count differences in each build, all terser folding: `"panel"` 5 -> 13 (`PANEL_SESSION_ID` is now exported from session-store and inlined at more places), and the profile probe's two messages `"The page did not finish loading within " + PROBE_READY_MS + " ms."` and `"The page could not be read within " ... " ms ("` came out as the single strings `"The page did not finish loading within 10000 ms."` and `"The page could not be read within 10000 ms ("` (the constant now sits in one module, terser folded it). Same text.
- The `release:check` build produced a background.js byte-identical to the "after" build; so did the final `build:e2e`.

### Gate
- `tsc --noEmit` clean; `tsc --noEmit --noUnusedLocals` prints nothing for src/background (other directories have unused-name warnings that were there before and are not touched).
- `npm run verify`: lint PASS, typecheck clean, 823/823 tests (the baseline). The first run had one failure, tests/action-layer.test.mjs "R2-07: the call is registered for cancel before it waits" (the loader change above); fixed, then 823/823 twice (verify, and again inside `release:check`).
- `npm run release:check`: PASS (0.9.2, protocol 4).
- `npm run build:e2e`: exit 0, `extension-e2e` in sync with `dist/chrome-e2e`.
- E2E (one file at a time through the lock, `node scripts/run-tests.mjs tests/e2e <file>.e2e.mjs --test-concurrency=1 --e2e-limits`): see "E2E results" below.
- No new test: the seams that could be got wrong (what is registered where, who may write what) are covered by the widened name-based checks above and by the E2E files; a test that the hooks were connected would only restate the first E2E call.

### E2E results
Each file ran alone through the shared browser lock, E2E build, `--test-concurrency=1 --e2e-limits`. All 17 files passed on the first run; no failure, no rerun needed, and neither known flake (request-holds F1, scenarios "key presses reach a background tab") showed up.

| file | tests | failed |
|---|---|---|
| session-tabs | 23 | 0 |
| concurrent-agents | 13 | 0 |
| panel | 23 | 0 |
| finished-note (hand-off note) | 13 | 0 |
| clickable (approval card) | 17 | 0 |
| debug-tools (profile probe, dialogs) | 13 | 0 |
| reliability | 6 | 0 |
| call-cancel | 3 | 0 |
| call-ids | 4 | 0 |
| scenarios | 68 | 0 |
| comment-mode | 5 | 0 |
| debugger-detach | 4 | 0 |
| many-tabs | 1 | 0 |
| unattended | 4 | 0 |
| chat-live | 2 | 0 |
| workflows | 5 | 0 |
| hit-guard | 18 | 0 |

Total 222 tests, 0 failed. There is no separate profiles E2E file; profile probe and info are exercised in debug-tools.

Not run during the initial split: the other E2E files (chat-history, change-report, resolvers, request-holds and the rest of the 33), the full suite, `test:e2e:real-timers`, the headed `npm run demo`, `npm run check:chrome`. The demo is the check AGENTS.md names for background-tab click/key behaviour; this round changes none of that code, but it was not run.

### Noticed, not changed
1. bridge-server/limits.js:74 says `src/background/service-worker.ts` for the probe's 10 s (now profile-probe.ts `PROBE_READY_MS`), and bridge-server/server.js:136 says "service-worker.ts `reply` appends `session` last" (now calls.ts). Both references were corrected during integration.
2. docs/STATUS.md:515, docs/archive/*, docs/releases/0.9.3-release-checklist.md:162 (line numbers of service-worker.ts) and docs/ADR/ADR-007 are dated records or say "service-worker side" in a general sense; left alone.
3. The modules export their state objects (`sessions`, `sharedTabs`, `inflight`, `pauseWaiters`, ...) because `releaseSessionTabs` and a few listeners in service-worker.ts write them directly. A later round could give each module the two or three functions that do the writing; that is a behaviour-adjacent change (the contract test on `clearedChallenges.set(` was written for the exported map and now scans the whole directory).
4. The comment "The person shared a tab. With exactly one agent connected ..." (2639-2646 at HEAD) describes `joinTabToSession` / `giveTabToAgent` but sits above `MAX_WORKSPACES_PER_SESSION`; moved as found, in the same place in session-tabs.ts.
5. `handleRuntimeMessage` types `message` as `any` (as the callback did through the chrome types); a typed message union would be a separate change.
6. `routeAction` (340 lines) and `releaseSessionTabs` (135 lines) are each one function over many locals.

### Integration review, 2026-12-21

The combined checkout includes the bridge and action splits. The 27-file patch matched the detached checkout after excluding Git object IDs and hunk offsets. Comparing TypeScript declarations against 8bf1e28 showed the same named function bodies apart from getState reading activity through currentActivity(). The runtime message handler still checks the sender, tab ownership, pause ID and pending approval. The four alias and authorization accesses now go through live properties on runtimeKit. The startup recordings of both production bundles have the same 54 ordered events after accounting for generated IDs, timestamps and callback lengths.

The release check passed for 0.9.2, protocol 4, with 823 unit tests and four package checks. The headed demo completed all 14 steps. The password handoff used the side panel because the window was in the background. The initial combined browser run passed 367 of 368. The active workflow accessibility test did not find Cancel in the contrast passes. The screenshot showed the workflow list scrolled past the run card. Both unmodified panel reruns passed 23 of 23.
