# Phase 6: split the large files
Checked by the coordinator on 2026-12-21 against `7473889`. One file per round and per commit, each round: implementer, reviewer, full E2E, local commit.

## Rules for every round
- Pure moves. No behaviour change, no renames, no clean-ups in the same diff; report what you would like to change. Code that must differ (a closure variable that becomes a parameter) is listed line by line in the log.
- New files sit beside the old one (`bridge-server/`, `src/background/`, `src/actions/`). The feature-folder migration of docs/design/FEATURE_MODULES.md (manifests, registry) is a separate project and not part of this.
- A module has one reason to change and its own state. No module that only re-exports, no "utils" bag, no circular import (check the graph before and after). Fewer, coherent modules beat hitting the audit's line targets. Leave code where it is when moving it would need many shared mutable variables; say so.
- The old file keeps exporting what others import from it today when tests, scripts or published entry points use it; everything else imports from the new home.
- CHECKS THAT NAME FILES must keep covering the moved code: `scripts/lint.mjs` (the eight invariants), and source-reading tests (contract, action-layer, bridge, close-tabs, downloads, feedback, fs-util, release-package). List every check that reads the old file, say whether the moved code was inside its reach, and widen it to the new file when it was. Prove one of them by a temporary violation in the new file. Never loosen one.
- Module state exists once; listener and timer registration order and process start-up order stay the same (compare the order of `chrome.*.addListener` in the built bundle with HEAD for extension rounds; compare lazily loaded modules for bridge rounds, start-up time was won in phase 3a).
- `tools/list` byte-identical; protocol unchanged; `npm pack --dry-run` ships every new bridge file.
- Update the "Key code" table in AGENTS.md and file references in docs that would now be wrong (not in dated history).
- No new tests for moved code that is already covered; add one only for a seam that is newly possible to get wrong.

## Rounds
- 6a `bridge-server/server.js` (1490): the profile side of `createBridgeServer` (matching names, asking a profile, probing, labels/aliases broadcast, binding and routing if it separates cleanly) into `profile-router.js`, built by a factory that gets what it needs passed in. Connection handling, authentication, origin/host checks, rate and size limits stay in server.js where they can be read in one place. `constants.js` exists already (audit is out of date).
- 6b `bridge-server/workflows.js` (1499): store, schema/validation (with parameters), runner, recorder, run history. `CONFIRMATION_RISKS` shared with resolvers.js only if identical.
- 6c `bridge-server/setup.js` (1233) and `index.js` (755): host installation, MCP client configuration, doctor, WSL. CLI commands load lazily as today.
- 6d `bridge-server/mcp-server.js` (2452): bridge connection and auto-launch, tool handlers by group (profiles, files/HAR/downloads/upload, feedback, workflows), JSON-RPC transport. Module-level state is shared by many of them: decide the seams after listing who writes which variable.
- 6e `src/actions/browser-actions.ts` (2511): policy/approval/target resolution, pointer and text actions, keyboard, waiting, capture and viewport, upload, styles, measurements; the dispatcher stays.
- 6f `src/background/service-worker.ts` (3137): profile probe, hand-off, session store and control state, tabs, side-panel messages, start-up. Riskiest, last.
Rejected: rebuilding tools.js with schema builders (phase 5), splitting SettingsApp.tsx (472) and Dock.tsx (298), which are not large.

End of phase: full E2E, `npm run release:check`, headed `npm run demo`.
