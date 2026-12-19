# Phase 3: performance and leaks
Measure before and after where a number is claimed (micro-benchmarks in scratch are fine, do not commit them). Behaviour must not change. Skip anything whose gain cannot be shown or reasoned from a hot path, and say so.

Confirmed in source:
- approval.ts findSpot: coveredArea re-queries the DOM for every candidate. Collect visible control rects once per placement; one placement per animation frame on scroll/resize.
- site-error.ts: body text is walked even when network5xx is false, where detectSiteError ignores it. Compute it lazily; compile the phrase regex once.
- clickable.ts visibleText computed twice per region; closeControlOf computes accessible names before cheap rejects; consent ancestor walks call textOf up to the body. Keep exact results. A cache keyed on mutation count must not go stale on style-only changes, scrolling or shadow roots: prefer no cache over a wrong one.
- native-host.js logLine builds fileLogger per line. downloads.js stats every file each 250 ms: skip work for unchanged names but still see growing and renamed files. profile-find.js reads its file twice.
- `require('./server')` just for constants in ensure-bridge, probe, native-host, setup, index, mcp-server: move the constants to a small module, keep server.js re-exporting. Measure cold start.
- transcripts.ts ensureBoot reads all storage once per open tab. styles.ts reads storage and validates CSS on every navigation in every tab: cache with correct invalidation, including worker restart and writes from Settings.
- css-styles.ts DOM.getDocument depth -1: the comment there explains why (node ids, box models). Change only with proof that targeting still works.
- emulation clears are serial: run independent clears together, keep the order "conditions first" where it matters and the finish budget.
- stateDelta stringifies screenshots and the whole log each broadcast: avoid it for unchanged slices without missing in-place mutations.
- App.tsx useGroupTabs queries on every state change; Chat.tsx recomputes on every render.
- Leaks: transcripts `chains`, workspaceTitles, clearedChallenges cap, engine top-level listeners that stack on re-injection (check when re-injection really happens), keepRendering error path timer, background-runs/panel keeping paramSets when nothing failed, feedback_wait timer not cleared on early wake, linear profile lookup per message.
- entitlements.js items: skip.

## Split (so a usage limit or a long run loses less)
- **3a, bridge (Node only):** native-host.js logLine, downloads.js stat loop, profile-find.js double read, the `require('./server')` constants module (measure cold start), background-runs/panel `paramSets` kept when nothing failed, `feedback_wait` timer not cleared on early wake, linear profile lookup per message, any server-side leak found while doing these. No extension files.
- **3b, extension:** everything else above (approval.ts, site-error.ts, clickable.ts, transcripts.ts, styles.ts, css-styles.ts, emulation.ts, stateDelta, App.tsx, Chat.tsx, engine listeners and timers). Starts only after 3a is committed.
- **3b is run in two smaller rounds** (the first 3b runs were too long without news): **3b-1, page side:** approval.ts findSpot, site-error.ts, clickable.ts, engine top-level listeners on re-injection, keepRendering error-path timer, css-styles.ts (only with proof). **3b-2, worker and panel:** transcripts.ts (ensureBoot, `chains`, workspaceTitles), styles.ts storage cache, emulation parallel clears, stateDelta, clearedChallenges cap, App.tsx useGroupTabs, Chat.tsx recompute. Each round: implementer, reviewer, local commit.
