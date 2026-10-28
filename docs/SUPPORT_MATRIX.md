# Support Matrix — BrowserZap

**Status:** Phase 2–7 complete for the tool contract, deterministic engine and safety policy ·
**nothing is released.** Verified 2026-10-19 in Playwright's Chromium 1243 (28/28 E2E, headless)
and a headed walkthrough (13/13), plus 45 unit/integration tests. **Not yet verified in branded
Chrome with a real profile.** See [`PHASE_2_7_REPORT.md`](PHASE_2_7_REPORT.md) for the current
state and open decisions.

BrowserZap is a local-first bridge that lets an MCP-connected AI agent act on the browser tab the user
already has open — same Chrome profile, same cookies, same session. It is a derivative (hard fork) of
*Open Browser Control* by Sumeet Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag
`v0.2.0`).

---

## Legend

| Status | Meaning |
|---|---|
| **Tested** | Exercised end-to-end on the reference machine. |
| **Expected to work, untested** | Implemented, but not yet verified end-to-end in BrowserZap. |
| **Not supported** | Out of scope; no support intended. |
| **Removed** | Present upstream; deliberately removed in BrowserZap. |

---

## 1. Operating system

The only supported (and only contemplated) configuration is **Windows 11 (build 26200), x64** — the
reference machine.

| OS | Status | Notes |
|---|---|---|
| Windows 11 (build 26200), x64 | **Tested** | Reference machine. E2E in Playwright Chromium 1243 (headless) and a headed walkthrough; branded Chrome profile still pending. |
| macOS | **Not supported** | |
| Linux | **Not supported** | |
| Remote / hosted operation | **Not supported** | BrowserZap is local-first; there is no cloud/VPS mode. |

---

## 2. Browsers

| Browser / version | Status | Notes |
|---|---|---|
| Playwright Chromium 1243 | **Tested** | Headless E2E (71/71: scenarios, stress, workflows, duplicate content, slow sites, side panel) and headed demo (13/13); this is the `--load-extension`-capable build used by the suite. |
| Chrome 155.0.8059.80 | **Expected to work, untested** | The supported branded Chrome; load the extension unpacked. A real profile has not been exercised yet. |
| Chrome < 155 | **Not supported** | Any Chrome below 155 is unsupported. |
| Edge | **Not supported** | |
| Brave | **Not supported** | |
| Firefox | **Removed** | The Firefox build was removed from the fork; upstream shipped one. |
| Headless / cloud browser | **Not supported** | Out of scope by design. |

Node.js is required for the local bridge; it is not a browser concern but is listed here for
completeness (§3).

---

## 3. Node.js and npm

| Item | Status | Notes |
|---|---|---|
| Declared engine: `node >= 22` | **Tested** | The declared supported range (raised from 20 in 0.4.0). |
| Node.js **v24.14.1** | **Tested** | Installed on the reference machine; used for every run in the phase report. |
| Node 24 | **Tested** | CI (`.github/workflows/ci.yml`) runs `release:check` on it for every PR and push to `main`. |
| Node 22 | **Tested once** | Passed the full CI check on 2026-10-28; not run continuously. |
| Node 20 | **Not supported** | The test suites load TypeScript sources directly, which Node 20 cannot; the runtime itself was not checked. |
| npm **11.11.0** | **Expected to work, untested** | Installed on the reference machine. |

---

## 4. MCP clients

All of the following are **installed and intended for testing**, and are **not yet tested
end-to-end:**

| MCP client | Version | Status |
|---|---|---|
| Claude Code | 2.1.303 | **Tested** — completed the scoped click over MCP |
| Codex CLI | 0.159.2 | **Tested** — completed the scoped click over MCP |
| Command Code | 1.65.0 | Expected to work, untested |
| Cursor | (version not recorded) | Expected to work, untested |
| Gemini CLI | 0.53.0 | Expected to work, untested |
| GitHub Copilot CLI | 1.0.25 | Expected to work, untested |
| Cline | 2.14.0 | Expected to work, untested |

The bridge connects to a client over **stdio**; there is one network listener (the extension leg) on
`127.0.0.1:9334`. Each client is chosen by the user and is governed by its own data practices.

---

## 5. Page types and site situations

| Page type | Status | Notes |
|---|---|---|
| Static HTML pages | **Tested** | Fixture site, including forms, ambiguity, dynamic fields and redirects. |
| Single-page apps (SPAs) | **Expected to work, untested** | The engine handles DOM mutation and stale refs, but a full SPA has not been exercised. |
| Shadow DOM that we do not pierce | **Not supported** | Sites behind shadow DOM that the extension does not pierce are unsupported. |
| Canvas-drawn controls | **Not supported** | Controls drawn to a canvas are not accessible this way. |
| Role-less custom comboboxes | **Not supported** | Custom widgets with no accessibility role are unsupported. |
| Virtualised lists | **Not supported** | Only rendered rows exist in the DOM. |
| `chrome://` and other privileged pages | **Not supported** | `chrome.debugger` cannot attach to privileged pages. |

Unsupported page types are documented limitations; where a verification challenge is presented,
BrowserZap detects CAPTCHA/MFA pages, refuses to click, fill or press keys on them, and `task_pause` hands control to the human (it does **not** bypass
CAPTCHA/MFA).

---

## 6. Capability matrix

Verified 2026-10-19 by `npm run test:e2e` (Chromium 1243, headless) and `npm run test:clients`
(Claude Code 2.1.303, Codex CLI 0.159.2). **Not yet verified in branded Chrome with a real profile.**

| Capability | Tool(s) | Status |
|---|---|---|
| Health / status | `browser_status`, `npm run health` | **Verified** |
| Inspect current tab | `page_inspect` | **Verified** — bounded, values redacted, open shadow roots included |
| Navigate | `browser_navigate` | **Verified** — redirects and cross-origin hops reported; allowlist re-checked |
| Click | `element_click` | **Verified** — exact matching, ambiguity refused, approval for consequential clicks, postconditions. Hidden/background tabs use an in-page click on the resolved ref (`clickVia: "dom"`); visible tabs use trusted CDP input |
| Fill text / checkbox / radio | `field_fill` | **Verified** — sensitive fields refused |
| Select option (native `<select>`) | `select_option` | **Verified** |
| Wait for state | `wait_for_state` | **Verified** |
| Screenshot | `screenshot_capture` | **Verified** — brings the session tab to the front |
| Keys / scroll | `browser_press_key`, `browser_scroll` | **Verified** (Enter-submit approval) / implemented |
| Handoff to human | `task_pause`, `task_resume` | **Verified** |
| Tabs | `browser_new_tab`, `browser_list_tabs`, `browser_switch_tab` | **Verified** — session isolation |
| MCP clients | Claude Code, Codex CLI | **Verified** · Claude Desktop, Cursor, VS Code: snippets only (`npm run config`) |
| Workflow save / replay | — | **Built** (Phase 5, 0.3.0) |
| AI fallback planner | — | **Not built** (Phase 4) |

### 6.1 Full MCP tool surface

Fixed, task-level and versioned (protocol 3) — see [`TOOL_CONTRACT.md`](TOOL_CONTRACT.md). There is
**no arbitrary-code-execution tool**, and the upstream coordinate/selector click, raw typing and raw
DOM tools were removed.

### 6.2 Capability limitations

| Situation | Status |
|---|---|
| Simultaneous multi-client control of one tab | **Not supported** |
| CAPTCHA / MFA / bot-detection bypass, stealth, evasion | **Not supported** (and never will be) |
| Arbitrary code execution (`execute_js`) | **Removed** — never existed in BrowserZap |

---

## 6a. Features (0.3.0)

| Feature | Status | Notes |
|---|---|---|
| Saved workflows: record, save, list, get, run, delete | **Tested** | `tests/e2e/workflows.e2e.mjs` in Chromium; `tests/workflows*.test.mjs` |
| Pro: history/restore, bulk runs, run reports, unlimited workflows | **Tested** | Through the MCP server with a test licence key; bulk + reports also in Chromium |
| Licence activation / status / removal (CLI) | **Tested** | By hand and in `tests/entitlements.test.mjs` |
| Automatic licence refresh | **Not built** | ADR-006 *Later* |
| Workflow management in the side panel | **Built** | Library, values form, run, approve in place, record by demonstration (ADR-008) |

---

## 7. Reference machine (the only supported configuration)

| Item | Value |
|---|---|
| OS | Windows 11 (build 26200), x64 |
| Browser | Chrome 155.0.8059.80, extension loaded unpacked |
| Runtime | Node.js v24.14.1 (engine `node >= 22`), npm 11.11.0 |
| Bridge listener | WebSocket on `127.0.0.1:9334`, pairing-token authenticated |

> **Honesty note.** The suite and demo run in Playwright's Chromium 1243, not in the branded Chrome
> profile listed above. The extension has been loaded and exercised end-to-end in that Chromium
> (71/71 E2E, 13/13 headed demo, 84/84 unit/integration after Phase 9); branded Chrome 155 with a real profile
> remains the next check. Do not read §1–§5 as a claim about branded Chrome until that check is done.
