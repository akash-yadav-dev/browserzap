# Phase 0 Report — Audit and Baseline

**Date:** 2026-10-16 · **Gate 0 status: NOT PASSED (partial — see §6)**
**Upstream:** `smankoo/open-browser-control` @ `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` (tag `v0.2.0`)

---

## 1. Goal

Confirm from actual files and commands — not from product names — what the upstream is, what its
licence and dependency risks are, whether it builds and runs on this Windows machine, how it controls
the browser session, and whether its security posture is acceptable as a fork base.

## 2. Work completed

- Cloned upstream into `BrowserZap/.upstream/open-browser-control` (gitignored scratch, pinned revision recorded).
- Read the licence, `package.json`, `manifest.json`, the WebSocket bridge, `PRIVACY.md`, the CI workflow and the action layer.
- Clean-installed dependencies and ran the production build, twice-checked.
- Ran a full dependency licence scan and `npm audit`.
- Audited the security model and recorded seven findings (SEC-01…SEC-07).
- Wrote the four required Phase 0 documents plus four ADRs and the third-party notices.
- Created the BrowserZap repository and initialised git.

## 3. Files changed (all new)

```
BrowserZap/
├── .gitignore
├── THIRD_PARTY_NOTICES.md
└── docs/
    ├── IMPLEMENTATION_PLAN.html          (copy of the supplied plan)
    ├── REPOSITORY_AUDIT.md
    ├── DEPENDENCY_AND_LICENSE_AUDIT.md
    ├── BASELINE_BENCHMARK.md
    ├── ARCHITECTURE.md
    └── ADR/
        ├── ADR-001-upstream-base-and-fork-strategy.md
        ├── ADR-002-transports.md
        ├── ADR-003-element-references-and-target-matching.md
        └── ADR-004-ai-provider-and-stagehand.md
```

Nothing outside `D:\tools\BrowserZap\` was written. No user configuration was touched. No MCP client
config was modified.

## 4. Commands actually run, with observed results

| Command | Observed result |
|---|---|
| `git clone https://github.com/smankoo/open-browser-control.git .upstream/open-browser-control` | Clone OK |
| `git log -1 --format=%H` | `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74`, 2026-04-19, Sumeet Singh Mankoo |
| `git tag` | `v0.2.0` |
| `npm ci --ignore-scripts --no-fund --no-audit` | Completed — `node_modules/.package-lock.json` present, 125 top-level dirs, 4,897 files |
| `npm run build` | **webpack: SUCCESS** for `chrome` and `firefox` (webpack 5.105.4, ~4 s each) · **`package-extension`: FAILED** — `'rm' is not recognized as an internal or external command` |
| `xcopy dist\chrome extension /E /I /Y` | Extension folder materialised manually (7 entries incl. `manifest.json`) |
| `npm audit` | **11 vulnerabilities (2 moderate, 9 high)** |
| `npm audit --json` | 11 packages: `ws` (direct, runtime), `ts-loader` (direct, dev), 9 transitive dev |
| `node -e require('ws/package.json').version` | `8.20.0` — inside vulnerable range `8.0.0–8.20.1` |
| `npm view ws version` | `8.22.0` |
| licence scan over installed tree | **159 packages** — MIT 130, ISC 11, BSD-3 7, BSD-2 6, Apache-2.0 4, CC-BY-4.0 1 · **copyleft: none** · missing licence: none |
| `git init` in `D:\tools\BrowserZap` | OK |

**Caveat recorded honestly:** the `%errorlevel%` echoed after the build was `0`, but cmd expands
`%errorlevel%` at parse time, so that value is meaningless. The build failure is established by the
literal `'rm' is not recognized` output, not by the exit code. A reliable exit-code check is a
Phase 1 deliverable.

## 5. Test results

**No tests were run, because upstream ships none.** `package.json` has no `test` script, no lint
config, no typecheck script and no health check; CI (`.github/workflows/build.yml`) runs only
`npm ci && npm run build` on `ubuntu-latest` with no test job. Type checking happens implicitly
inside `ts-loader` during the build and passed for both bundles.

The only executable verification performed was: install → build → inspect emitted artefacts.

## 6. Acceptance criteria

| Phase 0 criterion | Status |
|---|---|
| Upstream, licence, dependencies, security and platform support inspected | **Met** — from files, with sources recorded |
| Upstream runs locally unmodified | **Partially met.** Installs and compiles. Not yet launched end-to-end: the extension is not loaded in Chrome and the bridge has not been started. |
| Exact setup steps, client configs and failure modes recorded | **Partially met.** Client config shapes documented from official docs; failure modes recorded (Windows build, unauthenticated bind, `execute_js`). End-to-end setup steps are not yet proven, so they are not documented as if they were. |
| Five baseline tasks benchmarked, ≥5 runs each | **Not met — BLOCKED.** Requires the extension loaded in the user's Chrome and an MCP client configured; both need user action/approval. See `docs/BASELINE_BENCHMARK.md` §5. |
| Fork strategy chosen; clean repo with attribution | **Partially met.** Repo created, attribution written, ADR-001 **proposed pending approval**. |

**Gate 0: NOT PASSED.** The audit half passed; the run-and-benchmark half did not run.

## 7. Security and privacy implications

Findings, in full detail in `docs/REPOSITORY_AUDIT.md` §4:

| ID | Severity | Finding |
|---|---|---|
| SEC-01 | **Critical** | Bridge WebSocket binds `0.0.0.0` (no `host` option) with **no authentication**; any peer that can reach port 9334 can become an "agent" with `click`/`type`/`navigate`/`execute_js`/`screenshot` against the user's logged-in tabs |
| SEC-02 | **Critical** | `execute_js` is exposed end-to-end as an MCP tool — arbitrary JS execution, which the plan's rule 6 forbids |
| SEC-03 | **High** | `PRIVACY.md` claims localhost-only binding; the listener is network-reachable. Egress claim is accurate; bind-scope claim is not |
| SEC-04 | **High** | Broad static permissions: `debugger`, `tabs`, `tabGroups`, `sidePanel`, `storage`, `notifications`, `alarms` + `host_permissions: ["<all_urls>"]` and an `<all_urls>` content script |
| SEC-05 | Medium | Shallow message validation; no per-connection auth, no origin check, no rate limit, no inbound size cap |
| SEC-06 | Medium | No per-tab lock; single global active-tab model; contention is possible |
| SEC-07 | Low/Med | Unconditional `prepare` build hook; no integrity check on the published bridge |

Dependency risk: the **only** runtime dependency, `ws`, is pinned via lockfile to a version inside a
vulnerable range (DoS CVSS 7.5 + uninitialised-memory-disclosure CVSS 4.4). Fix available.

Positive findings worth recording: upstream performs **no telemetry and no external egress** from the
extension, and contains **no stealth, CAPTCHA-bypass or bot-detection-evasion logic** — its
`browser_request_user` handoff is the opposite of bypass. This aligns with plan rule 8.

Privacy: reading `docker`-free — this audit read only public source and local environment metadata.
No cookies, credentials, page content or user data were read, logged or transmitted.

## 8. Remaining risks

1. **Upstream is a thin base** — one maintainer, no commits since April 2026, six open issues with no
   replies, zero tests. BrowserZap must own the test suite and release process outright.
2. **`ws` vulnerability must be fixed before anything real** — it is the socket layer of the bridge.
3. **Windows build is broken upstream** — `rm -rf`/`cp -r` in `package-extension` and `clean`, plus an
   unconditional `prepare` build hook.
4. **UNVERIFIED: `chrome.debugger` behaviour on Chrome 155 default profile** — the core
   "existing session" claim. Not yet demonstrated on this machine. This is the single most important
   thing to prove, and it cannot be proven by reading code.
5. **UNVERIFIED: whether Stagehand can touch a default-profile Chrome without a debug port.** Recorded
   as a Phase 4 spike in ADR-004; no Stagehand code will be written before it passes.
6. **PowerShell is blocked by group policy on this machine** — all tooling must be cmd/Node-based;
   `.ps1` scripts are not a viable dev path here.

## 9. Next phase

**Phase 1 — fork hardening, reproducible setup, health check.** In order:

1. Fork commit 1 — bind loopback + per-install secret handshake (**SEC-01**), with tests.
2. Fork commit 2 — remove `execute_js` from bridge allowlist, protocol types, extension and MCP tools
   (**SEC-02**), with a test asserting the tool does not exist.
3. Fork commit 3 — `ws` → `^8.22.0`, regenerate lockfile, add `npm audit --audit-level=high` gate.
4. Fork commit 4 — cross-platform scripts replacing `rm -rf`/`cp -r`; drop the `prepare` hook; add
   `lint`, `typecheck`, `test`, `health`, `package`.
5. Fork commit 5 — redacting structured logger + `health` command.
6. Then unblock **Phase 0's benchmark** by loading the extension and running the five tasks.

Phase 1 can proceed without further approval. The baseline benchmark cannot — see the blocking
questions raised alongside this report.
