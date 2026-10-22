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
| 4 | `fix/audit-security-hygiene` | AU-13, 15, 16, 17, 18, 20, 21, 22, 28, 29 | Open |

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
| AU-13 | High | Bug / security | Bridge started by an MCP client lives forever, logs nowhere (stale-bridge "version mismatch") | Open | |
| AU-14 | Medium | Bug | Cancel lost while the MCP server waits for its bridge session | **Fixed** | Phase 2: `createActionClient` drops a call cancelled before it was sent; unit test |
| AU-15 | Low | Bug | Agent rate limit also applies to the extension socket | Open | |
| AU-16 | Low | Bug / security | Two different sensitive-field word lists | Open | |
| AU-17 | Low | Bug | `npm run health` critical flag is dead code | Open | |
| AU-18 | Medium | Privacy | Screenshots never deleted from `%TEMP%` | Open | Owner: keep them on the device, managed properly |
| AU-19 | Low | Privacy | Standard session log keeps target names (can be page text) | **Decision** | Keep for debugging, or log role + hash outside verbose mode? |
| AU-20 | Info | Security | Pairing token plain in `chrome.storage.local`; `0600` ignored on Windows | Open | Document only |
| AU-21 | Low | Performance | Session log: 4 sync file calls per entry | Open | |
| AU-22 | Low | Performance | `workflows.list()` re-reads every file | Open | |
| AU-23 | Medium | Duplication | `startAction` written twice | **Fixed** | Phase 1: `createActionClient` in `executor.js`; unit tests `tests/executor.test.mjs` |
| AU-24 | Low | Duplication | Workflow-step wrapper duplicated | **Fixed** | Phase 1: `checkStep` / `stepLogEntry` in `workflow-service.js` |
| AU-25 | Low | Duplication | Port / handshake probes ×3, `configDir` copy | **Fixed** | Phase 1: `bridge-server/probe.js` (`isListening`, `helloProbe`); health uses `secret.js` `configDir` |
| AU-26 | Medium | Duplication | Six hand-written polling loops | **Fixed** | Phase 1: one `poll()` in `src/actions/polling.ts`, used by all six waits |
| AU-27 | Low | Duplication | Timeout limits in 3 places, deadlines in 2, name cleaning in 2 | **Fixed** | Phase 1: `bridge-server/limits.js` ↔ `src/types/limits.ts` (contract test); `sanitizeSessionName` shared |
| AU-28 | Low | Hygiene | Server version hard-coded | Open | |
| AU-29 | Info | Hygiene | `obc_*` storage keys, stale protocol comment, pass-through `probe()` | Open | |
| AU-30 | Medium | Hygiene | Files too large (page-engine 1,535, browser-actions 1,124, service-worker 959 lines) | **Partly fixed** | Phase 1: browser-actions split into `context`, `results`, `polling`, `engine-client`, `input`, `verify`, `navigation` (533 lines left). page-engine and service-worker splits still open |
| AU-31 | High | Tests | No test covers a slow *server* | **Fixed** | Phase 2: fixture routes `/__slow`, `/__hang`, `/__status`; `busy.html`; `tests/e2e/slow-server.e2e.mjs` (6 tests, all failed before the fix) |
| AU-32 | Medium | Slow servers | A click without `expect` uses one `timeoutMs` twice: to wait for its target, then to watch for any change. A slow target plus a click with no visible effect waits both (the 50 s API e2e took 120 s) | **Fixed** | Phase 3: a click’s `timeoutMs` is its whole budget (`watchBudget`); the 50 s API e2e went from 120 s to 70 s |
