**Partly fixed**Phase 1: browser-actions split into `context`, `results`, `polling`, `engine-client`, `input`, `verify`, `navigation` (533 lines left). page-engine and service-worker split still open |**Fixed**Phase 1: `bridge-server/limits.js` ↔ `src/types/limits.ts` (contract test); `sanitizeSessionName` shared |**Fixed**Phase 1: one `poll()` in `src/actions/polling.ts`, used by all six waits |**Fixed**Phase 1: `bridge-server/probe.js` (`isListening`, `helloProbe`); health uses `secret.js` `configDir` |**Fixed**Phase 1: `checkStep` / `stepLogEntry` in `workflow-service.js` |**Fixed**Phase 1: `createActionClient` in `executor.js`; unit tests `tests/executor.test.mjs` |# BrowserZap — audit tracker (2026-10-22)

**Living document.** Every finding from the 2026-10-22 audit, with its status. Check here first when picking up
reliability, security or cleanup work. The visual report is
[`docs/reports/browserzap-audit.html`](reports/browserzap-audit.html) (source in `docs/reports/src/`, rebuilt by
`npm run build:reports`). The report shows the findings as they were found; this file records what has happened
to each one since.

Status: **Fixed** (merged, with a test) · **Open** (agreed, not done yet) · **Decision** (needs the owner) ·
**Won't fix** (with the reason).

## Phases

| # | Branch | Covers | Status |
|---|---|---|---|
| 1 | `refactor/polling-and-limits` | AU-23, 24, 25, 26, 27, 30 (no behaviour change) | **Done**: 89/89 unit, 71/71 E2E unchanged |
| 2 | `fix/slow-server-reliability` | AU-31 tests first, then AU-01, 02, 03, 05, 06, 07, 14 | **Done** |
| 3 | `feature/slowness-diagnostics` | AU-12, 04, 08, 09, 10, 11, 32 | **Done** |
| 4 | `fix/audit-security-hygiene` | AU-13, 15, 16, 17, 18, 20, 21, 22, 28, 29, 30 (approvals) | **Done** |

## Findings

| ID | Sev. | Area | Finding (short) | Status | Where it was fixed / note |
|---|---|---|---|---|---|
| AU-01 | High | Slow servers | Every wait capped at 20 s | **Fixed** | Phase 2: cap 120 s (`LIMITS.MAX_WAIT_MS`); e2e: 50 s API waited for |
| AU-02 | High | Slow servers | Navigation waits for the full `load` event (hanging trackers) | **Fixed** | Phase 2: `navigation.ts` — request bounded by `timeoutMs` (it was unbounded: a silent server held the call to the 45 s cut-off); `loaded: "dom"` when `load` never fires |
| AU-03 | High | Slow servers | Fixed 45 s call ceiling shorter than the call's own budgets | **Fixed** | Phase 2: `callDeadlineMs` in `limits.js` (sum of the call’s waits + 15 s, min 45 s), used by agent and panel |
| AU-04 | High | Slow servers | No MCP progress notifications (60 s client timeouts) | **Fixed** | Phase 3: `notifications/progress` every 5 s per call and per workflow step (`createProgress` in `mcp-server.js`); side panel shows a step’s waiting time; test in `workflows-mcp.test.mjs` |
| AU-05 | High | Slow servers | Side-panel run fails after a slow approval (run limit counts waiting time) | **Fixed** | Phase 2: run limit = 10 min of active time; panel reports `waitedForPersonMs`, `run()` excludes it |
| AU-06 | Medium | Slow servers | A busy main thread fails like a frozen page | **Fixed** | Phase 2: engine `TIMEOUT` retried within the target wait; evidence `pageBusyMs`; e2e: 12 s freeze |
| AU-07 | Medium | Slow servers | HTTP 4xx/5xx pages count as a successful navigation | **Fixed** | Phase 2: engine `loadInfo` (Navigation Timing) → `NAVIGATION_FAILED` + `httpStatus`, `retryable`; also `ttfbMs`, `domContentLoadedMs`, `loadMs` |
| AU-08 | Medium | Slow servers | Workflows never retry safe steps | **Fixed** | Phase 3: navigate / wait / fill / select retried twice (2 s, 5 s) on `TIMEOUT` or retryable status; clicks and keys never; unit tests |
| AU-09 | Medium | Slow servers | Learned timeouts only for click/fill/select, never updated by runs | **Fixed** | Phase 3: recorder learns navigate and wait too; `runHistory` (durations only) → 3× p95 timeouts and `slowSteps`; unit tests |
| AU-10 | Medium | Slow servers | Live-updating pages never "settle" | **Fixed** | Phase 3: engine `changesSince` ignores nodes that churn or were already changing before the action; needs ~1.5 s of watching first (documented); e2e ticker test |
| AU-11 | Low | Performance | Waits poll at a fixed 40 ms (full-page layout per text check) | **Fixed** | Phase 3: `MAX_POLL_MS` 250 backoff for verification and `wait_for_state`, back to 40 ms after a change |
| AU-12 | High | Diagnostics | Results never say why something was slow | **Fixed** | Phase 3: `likelyCause` + `slowestRequest` / `pendingRequests` / `busyIndicator` / `pageBusyMs` (`diagnosis.ts`, `network.ts`, engine `busyState`); e2e: server_slow names the request, not_on_page. Early stop on idle pages built and rejected (ADR-007) |
| AU-13 | High | Bug / security | Bridge started by an MCP client lives forever, logs nowhere (stale-bridge "version mismatch") | **Fixed** | Phase 4: background bridge logs to `logs/bridge-YYYY-MM-DD.log`; MCP server replaces an older-protocol bridge (`replaceOutdatedBridge`, `probe.js` `stopBridgeOnPort`), never a newer one; `bridgeVersion` reported; `tests/stale-bridge.test.mjs` |
| AU-14 | Medium | Bug | Cancel lost while the MCP server waits for its bridge session | **Fixed** | Phase 2: `createActionClient` drops a call cancelled before it was sent; unit test |
| AU-15 | Low | Bug | Agent rate limit also applies to the extension socket | **Fixed** | Phase 4: extension socket limit 500 msg/s, agents 50 (`server.js`); test in `bridge.test.mjs` |
| AU-16 | Low | Bug / security | Two different sensitive-field word lists | **Fixed** | Phase 4: one list `src/types/sensitive.ts` (union of both), mirrored in `workflows.js`; contract test |
| AU-17 | Low | Bug | `npm run health` critical flag is dead code | **Fixed** | Phase 4: `npm run health` exits 1 for a critical failure, 2 for non-critical only |
| AU-18 | Medium | Privacy | Screenshots never deleted from `%TEMP%` | **Fixed** | Phase 4: kept on the device in `<config dir>/screenshots` (0700/0600), 7 days / 200 files, `BROWSERZAP_SCREENSHOT_DAYS`, `--screenshots [--prune]`, old `%TEMP%` folders cleaned; `tests/screenshots.test.mjs` |
| AU-19 | Low | Privacy | Standard session log keeps target names (can be page text) | **Fixed** | Decided 2026-10-23: keep element names (clipped), never values. Built for unattended batches: `onError: "continue"`, `labels`, per-set failed step / error / likelyCause / retry, batch report in `runs/`, `npm run runs`; tests in `workflows-mcp.test.mjs` |
| AU-20 | Info | Security | Pairing token plain in `chrome.storage.local`; `0600` ignored on Windows | **Fixed** | Phase 4: documented in SECURITY.md §6 (where the token lives, Windows ACL, rotation) |
| AU-21 | Low | Performance | Session log: 4 sync file calls per entry | **Fixed** | Phase 4: folder created once, day-file size tracked in memory, one append per entry |
| AU-22 | Low | Performance | `workflows.list()` re-reads every file | **Fixed** | Phase 4: `list()` cache by path + mtime + size, cleared on save/remove; unit test |
| AU-23 | Medium | Duplication | `startAction` written twice | **Fixed** | Phase 1: `createActionClient` in `executor.js`; unit tests `tests/executor.test.mjs` |
| AU-24 | Low | Duplication | Workflow-step wrapper duplicated | **Fixed** | Phase 1: `checkStep` / `stepLogEntry` in `workflow-service.js` |
| AU-25 | Low | Duplication | Port / handshake probes ×3, `configDir` copy | **Fixed** | Phase 1: `bridge-server/probe.js` (`isListening`, `helloProbe`); health uses `secret.js` `configDir` |
| AU-26 | Medium | Duplication | Six hand-written polling loops | **Fixed** | Phase 1: one `poll()` in `src/actions/polling.ts`, used by all six waits |
| AU-27 | Low | Duplication | Timeout limits in 3 places, deadlines in 2, name cleaning in 2 | **Fixed** | Phase 1: `bridge-server/limits.js` ↔ `src/types/limits.ts` (contract test); `sanitizeSessionName` shared |
| AU-28 | Low | Hygiene | Server version hard-coded | **Fixed** | Phase 4: `SERVER_VERSION` read from package.json; bridge reports `bridgeVersion` |
| AU-29 | Info | Hygiene | `obc_*` storage keys, stale protocol comment, pass-through `probe()` | **Fixed** | Phase 4: `bz_sessions` / `bz_instance_id` with one-time migration from `obc_*` (install id kept); pass-through `probe` op removed; protocol comment fixed (phase 1) |
| AU-30 | Medium | Hygiene | Files too large (page-engine 1,535, browser-actions 1,124, service-worker 959 lines) | **Fixed** | Phase 1: browser-actions split (533 lines). Phase 4: approvals moved to `src/background/approvals.ts` (service-worker 959 → 856). `refactor/page-engine-modules`: page-engine.ts (1,656 lines) split into 13 modules under `src/engine/` (largest 224 lines; entry 76), shared helpers de-duplicated, engine.js 32,824 → 32,733 bytes |
| AU-31 | High | Tests | No test covers a slow *server* | **Fixed** | Phase 2: fixture routes `/__slow`, `/__hang`, `/__status`; `busy.html`; `tests/e2e/slow-server.e2e.mjs` (6 tests, all failed before the fix) |
| AU-33 | Low | Docs | Stale statements after the fixes: MCP_COMPATIBILITY said waits ≤ 20 s and a 60 s client timeout is enough; STATUS and SUPPORT_MATRIX said protocol 2; WORKFLOWS said there is no side-panel UI; README/TESTING had old test counts | **Fixed** | Found in the 2026-10-23 review; corrected on `docs/audit-pending-review` |
| AU-32 | Medium | Slow servers | A click without `expect` uses one `timeoutMs` twice: to wait for its target, then to watch for any change. A slow target plus a click with no visible effect waits both (the 50 s API e2e took 120 s) | **Fixed** | Phase 3: a click’s `timeoutMs` is its whole budget (`watchBudget`); the 50 s API e2e went from 120 s to 70 s |

## Pending — start here next time

Reviewed 2026-10-23. **No open bug** is left from the audit: every finding in the *Bug* category is fixed and tested.
What remains falls in four groups.

### A. Needs your decision

| ID | Question | Options |
|---|---|---|
| — | None open. AU-19 was decided on 2026-10-23: keep element names, never values; built into unattended batch reports (WORKFLOWS.md §5a) | — |

### B. Not finished

| ID | What is left | Next step |
|---|---|---|
| AU-30 | `src/engine/page-engine.ts` is still ~1,600 lines (targeting, snapshot, fill, recorder, change tracking) | Branch `refactor/page-engine-modules`: move recorder, change tracking and fill into modules; no behaviour change; the 80 E2E tests are the gate |

### C. Not verified yet (needs you, ~30 min)

Every test so far ran in Playwright's Chromium with a throwaway profile. The fixes of phases 2–4 have not been tried in
your everyday Chrome. The review checklist in the HTML report (*Review plan*) lists the steps; in short:

1. `npm run build`, reload the extension in `chrome://extensions`, `npm run bridge:restart`.
2. `npm run check:chrome` (9 checks, one approval by you).
3. A real slow site, a site with a live ticker or carousel, and an error page; read `likelyCause` and `npm run logs`.
4. A screenshot, then `node bridge-server/index.js --screenshots`.
5. Start an older bridge, then an MCP client: it must be replaced (`bridge_replaced` in the MCP log).

### D. Known limits and risks (by design or accepted; act only if real use shows a problem)

| Limit | Where it is documented |
|---|---|
| A ticker's first change cannot be told from a click's effect until the page has been watched ~1.5 s | ADR-007, TOOL_CONTRACT §4a (AU-10) |
| Network-based diagnosis (`server_slow`) needs the debugger attached; every navigation attaches it, otherwise `unknown` | TOOL_CONTRACT §4a (AU-12) |
| Long waits are never cut short on idle-looking pages (a timer-driven page looks idle) | ADR-007 |
| A click in a background tab is an in-page (untrusted) click; sites that check `isTrusted` need the tab in front | STATUS §4, TROUBLESHOOTING §17 |
| Cross-origin iframes are not inspected | STATUS §4 |
| Risk classification (what needs approval) is word-based | STATUS §4 |
| An agent's recording lives in memory until saved | WORKFLOWS §7 |
| `debugger` + `<all_urls>` permissions: Web Store review risk (T-09) | SECURITY.md, STATUS §3 |

### E. Release work (not bugs; from STATUS §3)

Back up the licence signing key · move `pro/` to a private repository · install / upgrade / uninstall tests ·
Web Store permission justification (T-09) · payments · pilot users.

## Found later

New findings get the next AU number and a row in the table above, with the phase or branch that will fix them.
