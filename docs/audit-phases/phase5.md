# Phase 5: dead code and shared helpers
Claims checked by the coordinator on 2026-12-21 against `3d31055`. Two rounds, one commit each: 5a deletes, 5b shares code. No behaviour change in either; anything that would change behaviour is reported, not done.
`tools/list` must stay byte-identical: save the output before the first edit (every tool profile) and compare at the end.

## 5a: dead code, unused dependencies, stale docs
Before deleting anything, search src, bridge-server, pro, scripts, tests, web and docs for users, including strings, class names built at run time and `module.exports` users.

Confirmed dead, delete:
1. `bridge-server/tools.js`: `EXPERIMENTAL_TOOLS`, `enabledExperiments` and the splice loop, the export; the `hints.title` branch (no ANNOTATIONS entry has a title) with its comment shortened to what is still true; the orphaned one-line JSDoc above `OFFSET`. Fix docs that still offer `BROWSERZAP_EXPERIMENTAL` as a live switch (history entries stay).
2. `bridge-server/server.js`: unused `CLOSE_CONFLICT`; the "unreachable ternary" (audit line 626, moved since: find it, prove it).
3. `bridge-server/mcp-server.js` `profileTool`: the `results`/`notProbed` spread for probes; `browser_profile_probe` returns before it. Prove no bridge reply for the other three tools carries `results`.
4. `src/background/approvals.ts`: `pendingCount` (NOT the one in `feedback.js`, which is used); the stale `makeApprover` cast in service-worker.ts.
5. `src/sidepanel/icons.tsx`: `IconCopy` and the `Copy` import. Unused rules in `sidepanel.css` (`.panel`, `.segmented*`, `.icon-btn[aria-expanded]`): AGENTS.md says plain classes are test and script hooks, so check tests and scripts. `.workspace-pane` is on two elements: delete the rule only if it has no effect, keep the class if anything selects it.
6. `src/actions/browser-actions.ts`: `parsed.named ? parsed.base : parsed.base`; the second import from './input'; the constant `let input`; the redundant await (removing an await inside try/catch changes behaviour: check). `dialogs.ts`, `network-detail.ts` items: the audit's line numbers are old, confirm each. `diagnosis.ts` re-exports `QUIET_MS`: delete if nobody imports it from there.
7. `src/engine`: orphaned comment at the end of snapshot.ts; unused `currentValue` (interact.ts); pass-through `roleOfEl` (checks.ts); the repeated `nearestContainer` in recorder.ts only if `containerChain` provably already holds it.
8. `src/bridge/websocket-bridge.ts`: the Firefox alarm branch and its comments. KEEP the alarm name `obc-bridge-poll-0` (Chrome keeps alarms across updates; a rename leaves the old one firing) and keep clearing `-1` and `-2`. `[OBCBridge]` log prefix becomes `[BrowserZap]`.
9. Root devDependencies `css-loader`, `style-loader`, `@fontsource-variable/newsreader` and the webpack css rule, after proving nothing at the root uses them (web/ and video/ have their own package.json). package-lock.json must change only for these packages and what only they needed.
10. `bridge-server/index.js` and `setup.js`: `require` calls that repeat a top-level import. KEEP lazy requires that exist for start-up time. Misplaced help line under `--forget`.
11. Docs: first line of docs/AUDIT.md (stray table cells before the heading; restore the text to its row only if the row lost it, and restore the heading), `site/` paths in AGENTS.md and brand/README.md (the website is `web/`; read package.json and web/README.md for the true commands), "Browsio" in artifacts/README.md (docs/NAMING.md first).

Decide with evidence:
12. `obc_sessions` migration in `persistSessions`: remove only if git history shows every version published to the Chrome Web Store (docs/store/, tags) already wrote `bz_sessions`. Otherwise keep it. `obc_instance_id` is a person's profile identity: do not touch.
13. The `rejected` event in `probe.js` and `websocket-bridge.ts`: old bridges sent it. Remove only if no bridge version published to npm sent it (git tags); the store extension and npm bridge update separately.

Rejected by the coordinator, do not do: folding bundle.mjs into harness.mjs (many importers, no gain); deleting benchmark.mjs (`npm run benchmark`, documented, compares other products); renaming alarms.

Gate: rules.md gate, `npm run release:check`, and the E2E files for what changed: at least scenarios, panel, comment-mode, chat-live, debug-tools, input-fidelity.

## 5b: shared helpers, the import cycle
1. One atomic write for the bridge, `bridge-server/fs-util.js`. Copies: agent-guide, device, extension-id, feedback, pairing, panel, profile-find, profile-labels, setup, workflows. They differ on purpose: file mode (0600 for private files, "keep the file's mode" for a client's config, 0644 default in agent-guide), directory mode, creating the directory or not, swallowing errors. Keep every difference exactly; private files must never become readable by others, not even the temporary file. `entitlements.js` (off limits) and `pro/` (INV-8) keep theirs. package.json `files` must ship the new file.
2. `src/actions/debugger.ts`: attach, detach, hold/release, user-detached, network enable, `cdp`, moved out of input.ts as a pure move. It must not import emulation.ts; emulation registers what it needs through a hook like the existing `onTabReleased`. Same order of clean-up as today. Importers point at the new module, no re-export left in input.ts. Read "The debugger is let go of (D-35)" and the press rule in AGENTS.md; `tests/contract.test.mjs` lists which files may press.
3. Small repeats, only where the bodies are the same: `swallow` in engine approval/handoff/note, `clip` in engine approval vs dom.ts, `clip` in src/actions. Leave those that differ.
4. tests/helpers/ts-hooks.mjs vs ts-transpile-hooks.mjs: use one only if total test time does not grow (measure); otherwise leave and record it.
5. Limits mirrored in src/types/limits.ts and bridge-server/limits.js that the contract test does not compare (audit says six from 0.9.1): add them to the test.
Rejected by the coordinator: shared/contracts.json (the contract test already guards the mirrors), schema builders for tools.js (risk to a byte-exact payload, no gain), a shared step-aside primitive beyond phase 1's `pointerYield`, policy.ts (phase 6).

Gate: as 5a, plus tools-budget, contract, debugger-emulation unit files, and E2E debugger-detach, debug-tools, input-fidelity, pointer, selection, concurrent-agents.
