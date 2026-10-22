# Repository Audit — Upstream Base for BrowserZap

**Audit date:** 2026-10-16
**Auditor:** implementation agent (evidence-based; every claim below cites a file, command output, or URL)
**Method:** `git clone` of upstream into `.upstream/open-browser-control` (gitignored), direct file reads, and the commands recorded in each row.

---

## 1. Upstream identification

| Fact | Value | How verified |
|---|---|---|
| Canonical repository | `https://github.com/smankoo/open-browser-control` | `git remote -v` on the clone |
| Commit audited | `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` | `git log -1 --format=%H` |
| Commit date / author | 2026-04-19 / Sumeet Singh Mankoo | `git log -1 --format=%ad%n%an` |
| Latest tag | `v0.2.0` | `git tag` |
| npm package name | `open-browser-control@0.2.0` | `package.json` |
| Fork base decision | **Pin to `4e6c262` / tag `v0.2.0`** (not `main`, which may drift) | ADR-001 |

The plan's working name "Open Browser Control" is **accurate** — it is the literal repository and product name.

### Maintenance signals (secondary sources, not yet confirmed by the maintainer)

| Signal | Value | Source |
|---|---|---|
| Stars | 21 | GitHub repo page |
| Open issues | 6, no maintainer replies | GitHub issues list |
| PR #6 (0.0.0.0 → 127.0.0.1 bind fix) | **Open, unmerged** | GitHub PR #6 |
| Test suite | **None** (no `test` script in `package.json`) | `package.json` |
| Benchmarked upstream baseline honesty | Not yet run — see `docs/BASELINE_BENCHMARK.md` | — |

**Risk call:** low-provenance fork base (single maintainer, 31 commits, 6 months idle, zero tests). Acceptable as a *starting skeleton* because the licence is permissive and the architecture is simple, but BrowserZap must budget for owning the whole codebase including the test suite that upstream lacks.

---

## 2. Tech stack (verified from files)

| Area | Finding |
|---|---|
| Language | TypeScript 5.6.x + one plain-JS runtime component (`bridge-server/*.js`) |
| Extension build | webpack 5.96 + ts-loader + copy-webpack-plugin → outputs `dist/chrome` and `dist/firefox` |
| Package manager | **npm**, `package-lock.json` committed (lockfile discipline is possible) |
| Node requirement | **Not declared.** `package.json` has no `engines` field. CI uses Node 20 (`.github/workflows/build.yml`). |
| Runtime dependency | exactly one: `ws@^8.18.0` |
| Distribution | npm `bin` entry `open-browser-control` → `bridge-server/index.js` |
| Browsers | Chrome MV3 + separate Firefox MV3 manifest (`src/firefox/manifest.json`) |
| CI | `.github/workflows/build.yml` — `ubuntu-latest`, Node 20, `npm ci`, `npm run build`, uploads `extension/` + `bridge-server/` artifacts. **No test or lint job.** |

### Layout

```
open-browser-control/
├── bridge-server/          # Node side: WebSocket bridge + MCP server
│   ├── index.js            # npm bin entry
│   ├── server.js           # WebSocket bridge (433 lines)
│   ├── mcp-server.js       # MCP stdio server + tool definitions
│   └── agent-adapter.js, example-agent.js
├── src/                    # Extension source (TypeScript)
│   ├── manifest.json       # Chrome MV3
│   ├── actions/browser-actions.ts   # CDP action implementations
│   ├── background/service-worker.ts
│   ├── bridge/websocket-bridge.ts
│   ├── content/content-script.ts
│   ├── sidepanel/          # user-facing connection UI
│   └── firefox/            # Firefox variant
└── icons/, README.md, PRIVACY.md, LICENSE, webpack.config.js
```

---

## 3. Licence

| Item | Finding |
|---|---|
| Upstream licence | **MIT**, `Copyright (c) 2026 smankoo` — read from the committed `LICENSE` file |
| Redistribution permitted | Yes, provided the copyright notice and permission notice are included |
| Copyleft / source-available trap | **None** — no GPL/AGPL/SSPL/BSL/Elastic/non-commercial terms anywhere in the tree |
| Rebranding | MIT permits it, but we must keep the upstream notice. **BrowserZap must ship a `NOTICE`/`THIRD_PARTY_NOTICES` file naming the upstream project, author and commit.** |
| Upstream name/trademark | The MIT grant covers code, not the "Open Browser Control" name or icons. Do not present BrowserZap as an official upstream product. |

See `docs/DEPENDENCY_AND_LICENSE_AUDIT.md` for the dependency tree.

---

## 4. Security model of the upstream (the important part)

### 4.1 Current-session control mechanism

Upstream drives **the user's own live tab in their normal browser profile** — it does *not* launch a separate browser. Mechanism, verified in `src/actions/browser-actions.ts`:

- `chrome.debugger.attach({ tabId }, '1.3')` — attaches the Chrome DevTools Protocol debugger to the tab
- Actions are executed as CDP commands: `Runtime.evaluate` (DOM reads, JS eval), `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`
- A content script on `<all_urls>` and a side panel provide page access and user-facing state

**Consequence:** this is exactly the "existing browser session" behaviour the product requires — no cookie copying, no re-login. It also means Chrome will display the standard **"Open Browser Control started debugging this browser"** infobar while attached. This is a visible, expected, non-stealthy behaviour and must be documented, not hidden.

### 4.2 Findings

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| SEC-01 | **Critical** | The bridge WebSocket server binds **all interfaces, not loopback**, and has **no authentication**. `new WebSocketServer({ port: PORT })` omits `host`, so Node binds `0.0.0.0`. Any process on the machine — or on the same LAN — can connect, send `session_start`, and be treated as a legitimate agent with access to `click`, `type`, `navigate`, `get_dom`, `screenshot` and `execute_js` against the user's logged-in tabs. | `bridge-server/server.js` — `const wss = new WebSocketServer({ port: PORT });` and the `session_start` auto-accept branch |
| SEC-02 | **Critical** | `execute_js` is in the accepted action allowlist end-to-end (bridge, protocol types, extension, MCP tool list), giving arbitrary JS execution in page context (and, via CDP, substantial reach beyond the page given the `debugger` permission). The plan explicitly says *"Avoid arbitrary code execution."* | `server.js` `VALID_AGENT_ACTIONS`, `src/types/protocol.ts:124`, `src/bridge/websocket-bridge.ts:16`, `mcp-server.js:318` |
| SEC-03 | **High** | Privacy documentation contradicts runtime behaviour: `PRIVACY.md` states the bridge runs on `localhost` and no data leaves the machine. The egress claim is true, but the *bind scope* claim is misleading — the listener is reachable from the network, not just locally. | `PRIVACY.md` vs `server.js`; the startup log even prints `ws://localhost:${PORT}` while binding `0.0.0.0` |
| SEC-04 | **High** | Broad static permissions: `debugger`, `tabs`, `tabGroups`, `sidePanel`, `storage`, `notifications`, `alarms`, plus `host_permissions: ["<all_urls>"]` and a `<all_urls>` content script. No `optional_host_permissions`, no `activeTab`-style narrowing. `debugger` is one of the strongest permissions Chrome offers. | `src/manifest.json` |
| SEC-05 | **Medium** | Message validation is a shallow shape/allowlist check (`type` in set, `action` in set, `id` string). There is no per-connection authorisation, no origin check, no rate limit, no size cap on inbound frames. | `isValidMessage()` in `server.js` |
| SEC-06 | **Medium** | Single global "active tab" concept with session multiplexing built on top. Concurrent controllers can contend for the same tab; there is no per-tab lock. Upstream issues #4 and #5 describe related failures ("No active tab for this session", no per-tab scoping). | `server.js` session routing; upstream issues #4/#5 |
| SEC-07 | **Low/Medium** | No integrity or signature check on the npm-published bridge; `prepare` script runs a full build on install. | `package.json` |
| SEC-08 | **Medium** | The side panel loaded its icon font from a third-party CDN: `<link rel="stylesheet" href="https://unpkg.com/@phosphor-icons/web@2.1.1/...">` in `src/sidepanel/sidepanel.html`. Opening the side panel therefore made an outbound request to unpkg.com, contradicting `PRIVACY.md`'s "No data is sent to any external server" and leaking the fact and timing of BrowserZap usage to a third party. It also weakens supply-chain posture: a compromised CDN response becomes styling inside a privileged extension page. | `src/sidepanel/sidepanel.html` lines 8–9 |
| SEC-09 | **Medium** | No per-tab action lock. Upstream's session model routes to a session-level "active tab"; two clients can interleave actions on one tab with no mutual exclusion. The plan requires a per-tab lock. | `server.js` agent routing; `src/background/service-worker.ts` `getSessionTab()` |

### 4.3 What upstream does *not* do

- No CAPTCHA/MFA bypass, no stealth, no bot-detection evasion, no headless browser launching. Its "user handoff" (`browser_request_user`) is the *opposite* of bypass — it stops and asks. This aligns with the plan's rule 8.
- No telemetry, no analytics, and no deliberate data exfiltration. Verified by reading `PRIVACY.md`, the absence of any non-local endpoint in `server.js`, **and** the removal of the one external request that did exist (SEC-08, the unpkg icon stylesheet in the side panel).

---

## 5. Windows compatibility (target platform)

| Issue | Evidence | Impact |
|---|---|---|
| `package-extension` script is Unix-only: `rm -rf extension extension-firefox && cp -r dist/chrome extension && cp -r dist/firefox extension-firefox` | `package.json` scripts | **`npm run build` fails on Windows** (cmd/PowerShell have no `rm`/`cp`) |
| `clean` script is Unix-only: `rm -rf dist extension` | `package.json` scripts | Same |
| CI runs on `ubuntu-latest` only | `.github/workflows/build.yml` | Windows build is untested upstream — we own it |
| PowerShell on this machine is blocked by group policy | `powershell` tool call returned *"This program is blocked by group policy"* | Scripts must be **cmd/`sh`-agnostic**; do not rely on `.ps1` for dev tasks. Use Node scripts or cross-platform tooling. |

**Conclusion:** Phase 1 must replace the Unix-only scripts with cross-platform equivalents before the build can be called reproducible on this machine.

---

## 6. Current setup / build / test status

| Check | Status | Evidence |
|---|---|---|
| Clone | PASS | `git clone` completed |
| `npm ci --ignore-scripts` | see Phase 0 log in `docs/PHASE_0_REPORT.md` | — |
| `npm run build` | Expected **FAIL on Windows** (Unix-only scripts) — to be confirmed with a real run | — |
| `npm test` | **Does not exist** (no `test` script) | `package.json` |
| Lint | **Does not exist** (no lint tooling in devDependencies) | `package.json` |
| Typecheck | Implicit only via `ts-loader` during webpack build; no standalone `typecheck` script | `package.json` |
| Health check | **Does not exist** | `package.json` |

---

## 7. Supported MCP clients and connection mechanism

Upstream documents "works with any MCP client" but tests none in CI. The MCP server speaks **stdio**, which is the same transport for every client below — only the config file differs.

| Client | Installed here | Config file | Shape |
|---|---|---|---|
| Claude Code | 2.1.301 | `~/.claude.json`, project `.mcp.json` | `{"command": "...", "args": [...]}` (no `type` = stdio) |
| Codex CLI | 0.159.2 | `~/.codex/config.toml` | `[mcp_servers.<name>] command=..., args=[...]` (TOML) |
| Command Code | 1.65.0 | `~/.commandcode/mcp.json`, project `.mcp.json` | `{"command": "...", "args": [...]}`; remote uses `transport` key |
| Cursor | installed | `~/.cursor/mcp.json` | `{"command": "...", "args": [...]}` |
| Gemini CLI | 0.53.0 | `~/.gemini/settings.json` | `{"mcpServers": {...}}` |
| GitHub Copilot CLI | 1.0.25 | `$COPILOT_HOME/mcp-config.json` | `{"mcpServers": {...}}` |
| Cline (VS Code ext.) | 2.14.0 | extension settings JSON | `{"mcpServers": {...}}` |

Because the leg that opens a network listener (client → bridge) is stdio, **the only network listener in the system is the extension ↔ bridge WebSocket**, and that is precisely the component with SEC-01.

**Two-client validation (Phase 6) will use Claude Code + Codex CLI**, both already installed and configured on this machine.

---

## 8. Go / no-go on the upstream base

**Gate 0 partial pass, with two hard conditions attached:**

1. **SEC-01 must be fixed before any real browsing.** BrowserZap must bind the bridge to `127.0.0.1` and add a per-install shared secret handshake. This is not optional polish; an unauthenticated control port with `execute_js` is the single largest risk in the whole product.
2. **SEC-02 must be removed from BrowserZap's tool surface.** No `execute_js` tool, no arbitrary JS path, no "eval this" escape hatch — per plan rule 6.

Everything else (MIT licence, simple architecture, single runtime dependency, real-session control via `chrome.debugger`, no egress) is compatible with the plan.

---

## 9. Unverified / open questions

| # | Question | Why it matters | How to close it |
|---|---|---|---|
| 1 | Does `chrome.debugger` attachment behave correctly on a **default-profile** Chrome 155 (this machine), including the infobar and after tab reloads? | This is the core "existing session" claim | Manual test: load unpacked extension, attach, drive a fixture page |
| 2 | Does Chrome's ≥136 hardening of `--remote-debugging-port` affect the `chrome.debugger` API path? | If it does, the whole approach needs revisiting | Covered by test 1 (the extension does not use a debug port, so we expect no impact — to be *confirmed*, not assumed) |
| 3 | Is upstream alive enough to track? | Fork strategy / security-update cadence | Open a maintainer contact attempt; otherwise treat as a hard fork pinned at `4e6c262` |
| 4 | Does the published Chrome Web Store extension match this commit? | Licence/attribution and supply-chain accuracy | Not needed for local-first MVP (we load unpacked), but must be checked before any store publication |
| 5 | Firefox 128+ path maintenance cost | Scope control | Out of scope for MVP; document as unsupported |

---

## 10. Attribution requirements for this repository

BrowserZap must carry, in `THIRD_PARTY_NOTICES.md` and in the built extension:

- The full MIT licence text of Open Browser Control
- `Copyright (c) 2026 smankoo`
- The pinned commit `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` and origin URL
- A clear statement of which files are derived from upstream and which are BrowserZap additions (required by MIT's "substantial portions" clause and by Apache-2.0 obligations on any transitive dependency we later vendor)
