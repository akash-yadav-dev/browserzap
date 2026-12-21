## Phase 6e item log
Implementer, 2026-12-21. Checkout D:\projects\browserzap-6e (detached at 4327f33, own node_modules). Working tree only, nothing committed. `src/actions/browser-actions.ts` was 2511 lines (CRLF); it is now 256 lines.

### Seam (decided after listing who calls whom)
Every handler (`doClick`, `doFill`, ...) calls the same four helpers (`checkPage`, `gateChallenge`, `requireApproval`, `resolveTarget`) plus `settleUnlessCanvas`; `POINTER_KIT` and `SELECTION_KIT` need those too. They form the lower layer. Nothing in the moved code writes module state: the file's only module-level values are constants, two `Set`s of words (`TRUE_WORDS`, `FALSE_WORDS`) and, in the dispatcher, `lingering` (a Map) and `HANDLERS`. `lingering`, `HANDLERS`, `DIALOG_SAFE_ACTIONS`, `TIMED_ACTIONS` and `raceDialog` stay in browser-actions.ts, so every map exists once, in the dispatcher. No `chrome.*.addListener` and no `onCdpEvent` call was in this file, so no listener moved.

New files (lines): policy 111, targeting 91, canvas 43, inspect 189, interact 394, forms 376, keyboard 279, waiting 238, capture 183, viewport 202, upload 116, style-fixes 169; browser-actions.ts 2511 -> 256. Total 2647 (the extra 136 lines are headers and imports).

| module | contents | imports from the new modules |
|---|---|---|
| policy | `checkPage`, `gateChallenge`, `requireApproval` | none |
| targeting | `resolveTarget`, `describeResolved`, `describeWaitTarget`, `targetWait`, `mayFailFast`, `waitEvidence`, `elementOf` | none |
| canvas | `settleUnlessCanvas`, `canvasCaveat` | none |
| site (existing) | gained `SITE_ERROR_NEXT` (it is the site-error wording, five modules use it) | none |
| inspect | `doInspect` with its modal/consent/popup sentences, `doMeasure`, `doCheck`, `doConsole`, `doNetwork` | site, policy |
| interact | `doClick` (+ `clickEffectSeen`, `pathTemplate`, `watchBudget`), `doHover`, `doScroll` | site, policy, targeting, canvas |
| forms | `doFill` (+ readback helpers, toggle words), `doSelect` | policy, targeting |
| keyboard | `doPressKey`, `doTypeText`, `KeyContext`, `refuseSensitive` | site, policy, canvas |
| waiting | `doWaitFor` | site, policy, targeting |
| capture | `doScreenshot`, capture preparation (`prepareForCapture`, `restoreAfterCapture`, `captureViewport`) | policy, targeting |
| viewport | `doViewport`, `doSweep`, responsive read-back | policy, capture |
| upload | `doUpload`, `formatBytes` | policy, targeting |
| style-fixes | `doStyleApply`, `doStyleList`, `doStyleRemove` | policy |
| browser-actions | `HANDLERS`, `executeAction`, `isPageAction`, `raceDialog`, `runHandler`, the two kits, the existing re-exports | all of the above |

Graph: three leaves (policy, targeting, canvas), then the action modules, then the dispatcher; viewport -> capture is the only edge between two action modules. No moved module imports browser-actions.ts (grep: 0 hits). Cycle check (`cyc.js` over src, 126 files): the only strongly connected component is engine/{handoff,interact,snapshot,yield}.ts, which was there before and is untouched. `tsc --noEmit` is clean; `tsc --noEmit --noUnusedLocals` reports nothing in src/actions (the other unused-name warnings it prints are in files this round does not touch).

### What stayed where it was, and why
- All presses stay in input.ts / src/pointer / src/selection. None of the moved code sends `mousePressed` (checked: the string is in none of the new files), so the list in tests/contract.test.mjs is unchanged. Keys are still sent through `sendInput` from input.ts.
- `doClick` is still one 170-line function (and `doFill` one 240-line function): splitting them would be a behaviour-adjacent change, not a move.
- `POINTER_KIT` and `SELECTION_KIT` stay in the dispatcher with the same fields; they now take their members from policy/targeting/canvas.

### Lines that are not verbatim
Every non-blank line of the old file was compared with every non-blank line of the new files (exact text, both directions, counted as a multiset; script `cmp-lines.cjs` in the scratchpad). Differences, all of them:
1. `export` added in front of 34 declarations that other modules use (33 in the new files, plus `SITE_ERROR_NEXT` in site.ts).
2. The import block of each new file, and the rewritten import block of browser-actions.ts (names are the same as before, regrouped; sorted by module in the old order).
3. A header comment of two to four lines at the top of each new file.
4. Dropped, with nothing to attach them to: the comment `// 0.9.1 feature modules (each owned by its own module; this layer only wires them).` and the two divider comments `// ─── Limits ───` and `// ─── Actions ───`. The other dividers moved with their code (policy: "Page and policy checks"; targeting: "Target resolution with safe stale refresh"; style-fixes: "Live style fixes (0.9)"; viewport: "Responsive check"; inspect: "Read-only measurements and checks"). `// ─── Dispatcher ───` stayed.
5. `SITE_ERROR_NEXT` (4 lines) moved from browser-actions.ts to the end of site.ts, with `export`.
Nothing else: no renamed identifier, no changed condition or string, no reordered statement inside a function. Blank lines differ.
Comment-only edits elsewhere: src/actions/network-detail.ts:71 ("browser-actions.ts" -> "`checkPage` in policy.ts"), docs/TOOL_CONTRACT.md lines 4 and 547, AGENTS.md key-code table (the one `browser-actions.ts` row became four rows, nothing else touched).

### Checks that name files
Nothing in tests/ or scripts/ reads browser-actions.ts by name (grep over tests, scripts, webpack.config.js, tests/e2e). The checks that cover this code do it by walking `src/`, so the moved code is covered by construction, and a new file in src/actions is covered at once:
- scripts/lint.mjs INV-1 (`execute_js`), INV-5 (secret in a log call), INV-7 (no `fetch`, XHR, sockets, licence words): `listFiles(src)`.
- tests/contract.test.mjs "only these files send a mouse press": walks `src/`, expects exactly input.ts, pointer/actions.ts, selection/actions.ts.
- tests/contract.test.mjs limit-agreement tests read network-detail.ts, storage-view.ts, limits.ts, service-worker.ts: not moved.
- action-layer, close-tabs, bridge, feedback and downloads tests read service-worker.ts, mcp-server.js or index.js, not this file.
Nothing needed widening. Proof that two bite, each by a temporary violation that was then removed or restored byte for byte (`cmp` identical, `git status` shows only the intended files):
1. New file src/actions/zz-temp.ts containing the string `execute_js`: `lint` failed with "INV-1 src/actions/zz-temp.ts: references execute_js outside a comment".
2. Appended a `fetch(...)` function to the moved src/actions/forms.ts: `lint` failed with "INV-7 src/actions/forms.ts: uses fetch()". (Moved code is inside the reach of the check.)
3. New file src/actions/zz-temp.ts containing `mousePressed`: the contract test failed (actual list gained `src/actions/zz-temp.ts`).

### Production build, before and after
`npm run build` at HEAD (before any edit) and after; `dist/chrome` compared:
- File set identical (background.js, engine.js, settings.js, settings.html, sidepanel.js, sidepanel.css, ... no new chunk). engine.js, settings.js and sidepanel.js are byte-identical.
- background.js 264,569 -> 264,565 bytes.
- Registration order: all 32 `addListener` / `onCdpEvent` / `onSessionCleanup` / `onTabReleased` calls of background.js, in source order, compared by callee and by the property names and strings inside each call (minified variable names differ and are ignored): equal except one independent pair (reviewer): `onSessionCleanup` from emulation.ts now registers before `onCdpEvent([Page.screencastFrame])` from input.ts; they write different registries and nothing else uses that key.
- String literals: parsed both bundles with acorn, every string literal and template chunk with its count: 1,752 distinct in each, 0 differences.
- The release:check build produced a background.js byte-identical to the "after" build above.

### Gate
- lint PASS; `npm run typecheck` clean; `npm test` 823/823 (no tests added: no new seam is possible to get wrong that a test does not already cover, the handlers run unchanged under the E2E suite).
- `npm run release:check`: PASS (0.9.2, protocol 4).
- `npm run build:e2e` OK (exit 0).
- E2E, one file at a time through the lock, `node scripts/run-tests.mjs tests/e2e <file>.e2e.mjs --test-concurrency=1 --e2e-limits`, each passed on its first run: scenarios 68/68, stress 13/13, reliability 6/6, trace 2/2, request-holds 17/17 (the known F1 flake did not appear), clickable 17/17 (approval card, screenshot, scroll), upload 12/12, responsive 9/9 (viewport, style fixes, measure, check), misc 5/5 (console, upload, screenshot, scroll), input-fidelity 18/18 (keys, hover, scroll, fill), press-unseen 4/4, hit-guard 18/18, pointer 8/8, selection 4/4, slow 6/6 (waiting), debug-tools 13/13.
- Not run: the full E2E suite (coordinator), the other 17 E2E files (call-cancel, call-ids, change-report, chat-*, comment-mode, concurrent-agents, debugger-detach, duplicates, finished-note, many-tabs, panel, resolvers, session-tabs, slow-server, unattended, workflows), real-timers, headed demo, check:chrome.

### Noticed, not changed
1. bridge-server/mcp-server.js:800 and :837 comments still say `src/actions/browser-actions.ts screenshotFormat` (now capture.ts) and "surface, src/actions/browser-actions.ts" (still true for the dispatcher). Not touched: bridge-server/ is off limits this round.
2. The orphan doc block above `EXPLAIN_WAIT_MS` ("How long click / fill / select wait for their target...") describes `targetWait`, not the constant under it; moved as found (to targeting.ts). Likewise the block above `BULK_INSERT_MIN` (forms.ts) describes `verifyTypedFill`, and the one above `doScroll`'s growth constant (interact.ts) describes `doScroll`.
3. `doClick` (170 lines), `doFill` (240) and `doWaitFor` (220) are each one function over many locals; they could be split later into steps, with a behaviour test first.
4. docs/design/FEATURE_MODULES.md, docs/ARCHITECTURE.md, ADR-003, docs/AUDIT.md and docs/STATUS.md still name browser-actions.ts in dated snapshots; left alone.
5. A pre-existing import cycle exists in src/engine (handoff, interact, snapshot, yield); not part of this round.
6. The compact module order in the dispatcher import list differs from the old one (the import names are the same); evaluation order of side-effect modules is equal through the bundle apart from that one independent pair (point 58).

## Review and full E2E (coordinator)
- Review: GREEN (line multisets both ways, 0 import mismatches, bundle statement and literal multisets identical in production and E2E builds, 4 mutants bit, no new cycle). Doc nits applied: AGENTS.md row wording, FEATURE_MODULES.md line count, registration-order claim above. The mcp-server.js comment on `screenshotFormat` is fixed in round 6d.
- Full E2E on this tree: 368/368 (1561 s, one worker, through the shared lock).
