# Phase 1 Report — Fork hardening, reproducible setup, health check

**Date:** 2026-10-16 · **Gate 1 status: PASSED with named gaps (see §7)**
**Base:** upstream `smankoo/open-browser-control` @ `4e6c262` (tag `v0.2.0`), MIT

---

## 1. Goal

Turn the audited upstream into a foundation we can safely build on: close the critical security
findings, make the build reproducible on Windows, prove the checks actually run, and leave a health
check that tells a user exactly what is broken and what to do about it.

Deliberately **not** in this phase: the task-level MCP tool contract (Phase 2) and the deterministic
target-matching engine (Phase 3).

---

## 2. Work completed

| # | Change | Rationale |
|---|---|---|
| 1 | Bridge binds `127.0.0.1` and **refuses to start** if the bound address is not loopback | SEC-01 (critical) |
| 2 | Every connection must open with an authenticated `hello` frame; anything else or a bad token closes with 4003 | SEC-01 (critical) |
| 3 | Per-install pairing secret: 32 random bytes, hex, `%LOCALAPPDATA%\BrowserZap\bridge-secret`, mode 0600, constant-time comparison | SEC-01 |
| 4 | `execute_js` removed from the bridge allowlist, protocol types, extension action layer and MCP tool list | SEC-02 (critical) |
| 5 | Bounds: 512 KiB frame cap, 64-request pending queue, 5 s handshake timeout, 50 msg/s per connection | SEC-05 |
| 6 | External resources removed from extension pages — the unpkg.com icon stylesheet **and** a Google Fonts `@import` | SEC-08 (found twice) |
| 7 | `ws` raised to `^8.22.0`; lockfile regenerated | 2 live advisories in the only runtime dependency |
| 8 | Unix-only `rm -rf`/`cp -r` scripts replaced with cross-platform Node scripts; unconditional `prepare` build hook dropped | Windows-first; upstream `npm run build` failed here |
| 9 | Firefox target removed (source, webpack config, scripts, docs) | Scope decision — Chrome-first MVP |
| 10 | `health`, `test`, `lint`, `typecheck`, `audit`, `license:scan`, `verify` scripts added | Phase 1 acceptance criteria |
| 11 | 30 automated tests: bridge auth, bind scope, protocol bounds, secret handling, MCP stdio integration | Evidence, not assertion |
| 12 | Dependency-free local lint that enforces six security invariants (INV-1…INV-6) | Stops these findings regressing |
| 13 | Rebrand to BrowserZap; upstream MIT notice preserved in `LICENSE-UPSTREAM` + `THIRD_PARTY_NOTICES.md` | Licence compliance |
| 14 | `PRIVACY.md` rewritten; `docs/SECURITY.md`, `docs/TROUBLESHOOTING.md`, `docs/SUPPORT_MATRIX.md` added | Plan Phase 7 documents, written early because they constrain design |
| 15 | 17-page local fixture site with two origins and a submission counter | Baseline + every required test scenario |

---

## 3. Files changed

**New**

```
bridge-server/secret.js                    per-install pairing secret
scripts/clean.mjs                          cross-platform clean
scripts/package-extension.mjs              cross-platform packaging
scripts/health.mjs                         health check (+ loopback regression guard)
scripts/lint.mjs                           syntax + 6 security invariants
scripts/license-scan.mjs                   licence policy gate
tests/bridge.test.mjs                      18 tests — auth, bind scope, bounds, allowlist
tests/secret.test.mjs                       6 tests — secret lifecycle
tests/mcp-stdio.test.mjs                    6 tests — real MCP JSON-RPC over stdio
LICENSE-UPSTREAM                           verbatim upstream MIT
PRIVACY.md                                 rewritten
docs/SECURITY.md, docs/TROUBLESHOOTING.md, docs/SUPPORT_MATRIX.md
docs/PHASE_0_REPORT.md, docs/PHASE_1_REPORT.md
fixtures/                                  17 files — local fixture site + server
```

**Modified**

```
package.json                               rewritten (scripts, ws ^8.22.0, engines, no prepare)
webpack.config.js                          chrome only
bridge-server/server.js                    rewritten — loopback, auth, bounds, factory export
bridge-server/mcp-server.js                auth handshake, execute_js tool removed
bridge-server/index.js                     rebrand, Firefox removed, --print-token
src/bridge/websocket-bridge.ts             hello handshake, token, 127.0.0.1, 4003 handling, reconnect()
src/types/protocol.ts                      ExecuteJsAction removed, HelloMessage added
src/actions/browser-actions.ts             execute_js handler + schema entry removed
src/background/service-worker.ts           token from storage, pairing state, set_token handler
src/sidepanel/sidepanel.{html,ts,css}      pairing UI, external resources removed, dark-theme fixes
src/manifest.json                          BrowserZap branding
```

**Deleted**

```
src/firefox/                               Firefox extension source
extension-firefox build target             removed from webpack + scripts
package-lock.json                          regenerated against ws ^8.22.0
```

---

## 4. Commands actually run, with observed results

| Command | Observed result |
|---|---|
| `npm install --no-fund --no-audit` | exit 0, lockfile generated |
| `npm run lint` (first run) | **exit 1 — 7 problems.** One real (Google Fonts `@import` in `sidepanel.css`) and two over-eager rules of my own. All fixed. |
| `npm run lint` (after fixes) | exit 0 — `syntax-checked 11 file(s)`, `PASS` |
| `npm run typecheck` | exit 0 — `tsc --noEmit`, no diagnostics |
| `npm test` (first run) | **exit 1** — `node --test tests/` resolved `tests` as a module. Script changed to a glob. |
| `npm test` (after fix) | **30/30 pass, 0 fail**, 6.8 s |
| `npm run build` | exit 0 — clean → webpack `compiled successfully in 2508 ms` (90.1 KiB, all first-party `./src`) → `extension/` packaged, `BrowserZap v0.1.0` |
| `npm run audit` | **`found 0 vulnerabilities`** (upstream baseline: 11 — 9 high, 2 moderate) |
| `npm run license:scan` | `PASS` — 142 packages, no denied or missing licences |
| `node -e "require('ws/package.json').version"` | `8.22.0` (was `8.20.0`, inside a vulnerable range) |
| `npm run health` (bridge down) | exit 1 — 3 checks fail, each with an actionable next step |
| `npm run health` (bridge up) | exit 0 — **all 6 checks pass**, including `Bridge NOT reachable from the network — refused on 172.23.112.1, 10.125.100.112 — loopback-only confirmed` |
| secret-leak scan over the tree | 68 files scanned, **0 contain the pairing secret** |
| `git check-ignore -v` | `node_modules`, `extension`, `.upstream` all ignored |

---

## 5. Test results

**30 tests, 30 passing.** Grouped by what they protect:

| Area | Tests | Notable assertions |
|---|---|---|
| Bind scope (SEC-01) | 3 | listener address is `127.0.0.1`; `isLoopbackAddress` rejects `0.0.0.0`, LAN IPs, `::`, `fe80::1`; no wildcard in executable source |
| Authentication (SEC-01) | 8 | non-`hello` first frame → 4003; wrong token → 4003; truncated token → 4003; valid agent token → session started; unknown role → 4004; extension handshake acknowledged; **a different install is rejected (4002) without evicting the incumbent**; a reconnect of the same install replaces its own socket (4001) |
| Code execution (SEC-02) | 3 | `execute_js` is not in the allowlist; fails validation; and **is never forwarded to an attached extension even when an authenticated agent sends it** |
| Bounds (SEC-05) | 4 | oversized frame → close 1009; frame cap bounded; malformed JSON, unknown types and arrays do not take the connection down; `isValidMessage` rejects 9 malformed shapes |
| MCP contract | 6 | over real stdin/stdout: `initialize` identifies `browserzap`; `tools/list` exposes 17 tools and **no** exec/eval-shaped tool; unknown method → −32601; a tool call with no extension attached **never reports success**; malformed input leaves the process alive; stdin close exits cleanly |
| Secret lifecycle | 6 | stable across calls; 64-char lowercase hex; stored outside the repo; reading has no side effects; constant-time comparison rejects truncation/extension/case changes/non-strings; two installs differ |

**Tools:** the MCP server now exposes **17** tools and the bridge allowlists **17** actions — the two
sets match exactly. (An earlier note of "18" was a miscount carried over from before `execute_js`
was removed; the documentation was corrected rather than the number.)

---

## 6. Acceptance criteria (from the plan's Phase 1)

| Criterion | Status |
|---|---|
| Fresh clone builds with documented commands | **Met** — verified on this machine end-to-end |
| Health check gives a clear pass/fail for each dependency | **Met** — 6 checks, each with a next step; verified in both the failing and passing state |
| No secrets committed | **Met** — secret lives in `%LOCALAPPDATA%\BrowserZap`, outside the repo; scan found 0 occurrences in 68 files |
| Lint / typecheck / build reproducible | **Met** — all three run clean; lint enforces 6 invariants |
| Windows-first install walkthrough | **Partially met** — the build is proven on Windows; the step-by-step README walkthrough is written but has not been walked by a second person from scratch |
| Structured logs with redaction | **Partially met** — logging rules are implemented and enforced by INV-5, and the bridge logs to stderr without secrets; a dedicated structured/redacting logger module is **not** built |
| Keep upstream changes isolated, document rebase | **Partially met** — the delta is documented in ADR-001 and marked inline with `// BROWSERZAP:`, but there is no separate REBASE runbook |

**Gate 1: PASSED** on the security and reproducibility criteria, with the three partial items above carried forward.

---

## 7. Security and privacy implications

| Finding | Before | After |
|---|---|---|
| SEC-01 unauthenticated `0.0.0.0` control port | Any local **or LAN** process could drive the user's logged-in browser | Loopback-only, authenticated, with a **tested** LAN-unreachability check in `npm run health` |
| SEC-02 arbitrary code execution tool | `execute_js` exposed end-to-end | Removed everywhere; three tests prove it, including that it is not forwarded |
| SEC-03 misleading privacy doc | Claimed localhost-only while bound to all interfaces | `PRIVACY.md` rewritten to match the implementation |
| SEC-05 no bounds | No rate, size or queue limits | Frame cap, queue cap, handshake timeout, per-connection rate limit, all tested |
| SEC-08 external resources in extension pages | unpkg.com icon CSS **and** a Google Fonts import | Both removed; INV-3 now fails the build if either returns |
| Vulnerable runtime dependency | `ws` 8.20.0, 9 high advisories in the tree | `ws` 8.22.0, `npm audit` → 0 vulnerabilities |

**Still open, carried to later phases:** SEC-04 (`debugger` + `<all_urls>` remain broad — narrowing is
a deliberate design decision, not an oversight), SEC-06/SEC-09 (no per-tab action lock — Phase 3),
and the fact that **nothing has been validated in a real browser yet**.

---

## 8. Remaining risks

1. **The core claim is still unproven.** No browser has loaded this extension. The `chrome.debugger`
   attachment on Chrome 155's default profile is *the* product hypothesis, and it remains untested.
   Everything in this phase was verified without a browser.
2. **Phase 3 will change the risk profile.** The deterministic engine is what prevents misclicks;
   until it exists, the click path is upstream's selector-based one, which is not safe for real use.
3. **`debugger` + `<all_urls>`** are unchanged from upstream. Justified for the session requirement,
   but they are the widest thing the product asks for and should be narrowed or explained before any
   store submission.
4. **Single browser install.** Two installs contending for one bridge now fail closed (4002), which
   is correct but means a user with two Chrome profiles hits a wall. Documented, not solved.
5. **The fixture suite is only HTTP-verified.** Fixture pages pass over HTTP, but their in-browser
   behaviour (timed mutations, redirect, canvas, shadow root) has not been observed. Stated in
   `fixtures/README.md`.
6. **Node 24 vs CI's Node 20.** Local work runs on Node 24.14.1; CI targets Node 20. The gap is
   probably harmless but is unverified.

---

## 9. Next phase

**Phase 2 — stable MCP tool contract.** Versioned tool schemas and the standard result envelope
(`ok`, `traceId`, `state`, `summary`, `evidence`, `nextAction`, `error`) with the documented error
taxonomy; bounded page snapshot with expiring element references; `status`, `page_inspect`,
`navigate`, `click`, `fill`, `select`, `wait`, optional `screenshot`, `pause`/`resume`.

Then **Phase 3 — the deterministic-first routing engine**, which is what turns this from "a bridge
that can click" into "a bridge that refuses to click when it is not sure".

**To unblock the Phase 0 baseline benchmark** the extension must be loaded in Chrome and an MCP
client pointed at the bridge. Both need the user: loading an unpacked extension cannot be scripted
into a normal profile, and editing MCP client configuration requires explicit approval.
