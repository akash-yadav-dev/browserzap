# Support Matrix — BrowserZap

**Status:** **released.** The extension is installed from the Chrome Web Store (item
`bbnmhaonicbmljhbahimpgfafbjoijpe`, approved; the owner publishes the listing) and the companion
program from npm (`browserzap`; npm `latest` is 0.6.1, 0.7.0 is the public launch). **The supported
claim is Windows 10/11 with Google Chrome.** Last full automated run: `npm run test:e2e`, **149
tests** in Playwright's Chromium, plus the headed walkthrough; the owner's own Chrome has been
checked too (§7). Microsoft Edge and WSL work but are not claimed; **Linux is tested by the owner on a real machine (2026-11-06)**; **macOS is tested on real Macs (confirmed 2026-11-07)**.

BrowserZap is a local-first bridge that lets an MCP-connected AI agent act on the browser tab the user
already has open — same Chrome profile, same cookies, same session. It is a derivative (hard fork) of
*Open Browser Control* by Sumeet Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag
`v0.2.0`).

---

## Legend

| Status | Meaning |
|---|---|
| **Tested** | Exercised end-to-end on the reference machine, or in CI. |
| **Works, not claimed** | It runs, but it is not part of the supported configuration and may change without notice. |
| **Expected to work, untested** | Implemented, but not yet verified end-to-end in BrowserZap. |
| **Not supported** | Out of scope; no support intended. |
| **Removed** | Present upstream; deliberately removed in BrowserZap. |

---

## 1. Operating system

The supported configuration is **Windows 10 or 11, x64, with Google Chrome**. Until 0.8.5 `package.json` declared
`os: ["win32"]`, which made npm refuse other systems; 0.8.6 removed it, so npm installs on macOS and Linux.

| OS | Status | Notes |
|---|---|---|
| Windows 11 (build 26200), x64 | **Tested** | Reference machine. E2E in Playwright Chromium and the headed walkthrough; the owner's own Chrome is checked too (§7). |
| Windows 10 | **Supported** | Same code path and helper registration as Windows 11 (HKCU, no administrator rights); not separately exercised on a Windows 10 machine. |
| Microsoft Edge | **Works, not claimed** | Setup registers the helper for Edge and the extension installs from the store; auto-launch opens Chrome only. |
| WSL (agent inside WSL, bridge on Windows) | **Works, not claimed** | The interop command is checked from a WSL2 distro; a full session is untested. |
| macOS | **Tested** (since 0.8.6; owner-confirmed 2026-11-07) | `verify` runs on macOS in CI; setup writes the helper manifest under `~/Library/Application Support`; used on real Macs by testers. |
| Linux | **Tested** (owner, real machine, 2026-11-06, companion 0.8.6 + store extension 0.8.5) | Install, `browserzap setup` and the agent working in Chrome confirmed by the owner. `verify` also runs on Ubuntu in CI. Setup writes the helper manifest under `~/.config/google-chrome`; data in `~/.config/BrowserZap`. |
| Remote / hosted operation | **Not supported** | BrowserZap is local-first; there is no cloud/VPS mode. |

---

## 2. Browsers

| Browser / version | Status | Notes |
|---|---|---|
| Playwright Chromium (the E2E build) | **Tested** | Headless E2E, **149 tests** (scenarios, stress, workflows, duplicate content, slow sites, side panel, uploads, comment mode, resolver, waits) and the headed demo; this is the `--load-extension`-capable build used by the suite. |
| Chrome 155.0.8059.80 | **Tested** | The supported branded Chrome, in the owner's own profile: the 14-check real-Chrome list and Comment mode pass. Users install the extension from the Chrome Web Store. |
| Chrome < 155 | **Not supported** | Any Chrome below 155 is unsupported. |
| Microsoft Edge | **Works, not claimed** | Chromium-based, so the extension and the helper work; not part of the supported claim. |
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

Verified by `npm run test:e2e` (Playwright's Chromium, headless) and `npm run test:clients`
(Claude Code 2.1.303, Codex CLI 0.159.2). The live tools are also checked in the owner's own Chrome
(§7).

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

Fixed, task-level and versioned (protocol 4) — see [`TOOL_CONTRACT.md`](TOOL_CONTRACT.md). There is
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

## 7. Reference machine (the supported configuration)

| Item | Value |
|---|---|
| OS | Windows 11 (build 26200), x64 |
| Browser | Chrome 155.0.8059.80. Users install the extension from the Chrome Web Store; the owner's developer checkout uses an unpacked build with `browserzap setup --dev` (ADR-013) |
| Runtime | Node.js v24.14.1 (engine `node >= 22`), npm 11.11.0 |
| Bridge listener | WebSocket on `127.0.0.1:9334`, pairing-token authenticated |

> **Honesty note.** The automated suite and the demo run in Playwright's Chromium, not in the branded
> Chrome profile listed above. What is verified in the owner's real Chrome is the manual list: the
> 14 real-Chrome checks (connection, read, fill, select, ambiguity refusal, console, network, helper
> tabs, screenshot, feedback tools), Comment mode end to end, and a download. The store build in a
> clean profile is checked at launch and is not yet recorded here. Read §1–§5 as the design
> contract, and this table as what has actually been exercised.

## Editor limits (not BrowserZap's)

- **Medium:** a code block cannot sit inside a numbered list item (Medium's editor does not allow it); use inline code
  there, or end the list first. (0.9 backlog E-4.)
