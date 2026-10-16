# Support Matrix — Browsio

**Status:** Phase 1 in progress · Phase 0 audit complete · **nothing is released.** The extension has
**not** yet been loaded in a browser and **no end-to-end test has been run.** Consequently, **no row
below is "Tested."** The honest status for almost everything is *"Expected to work, untested"* —
i.e. implemented upstream but **not yet verified in Browsio.**

Browsio is a local-first bridge that lets an MCP-connected AI agent act on the browser tab the user
already has open — same Chrome profile, same cookies, same session. It is a derivative (hard fork) of
*Open Browser Control* by Sumeet Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag
`v0.2.0`).

---

## Legend

| Status | Meaning |
|---|---|
| **Tested** | Exercised end-to-end on the reference machine. **(No row qualifies today — nothing has been run end-to-end.)** |
| **Expected to work, untested** | Implemented, but not yet verified end-to-end in Browsio. |
| **Not supported** | Out of scope; no support intended. |
| **Removed** | Present upstream; deliberately removed in Browsio. |

---

## 1. Operating system

The only supported (and only contemplated) configuration is **Windows 11 (build 26200), x64** — the
reference machine.

| OS | Status | Notes |
|---|---|---|
| Windows 11 (build 26200), x64 | **Expected to work, untested** | The reference machine and the only supported platform. End-to-end not yet run. |
| macOS | **Not supported** | |
| Linux | **Not supported** | |
| Remote / hosted operation | **Not supported** | Browsio is local-first; there is no cloud/VPS mode. |

---

## 2. Browsers

| Browser / version | Status | Notes |
|---|---|---|
| Chrome 155.0.8059.80 | **Expected to work, untested** | The only supported Chrome; extension is loaded **unpacked** via `chrome://extensions` → Developer mode → Load unpacked. End-to-end not yet run. |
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
| Declared engine: `node >= 20` | **Expected to work, untested** | The declared supported range. |
| Node.js **v24.14.1** | **Expected to work, untested** | Installed on the reference machine; intended for testing. |
| Node 20 | **Expected to work, untested** | Used by CI. |
| npm **11.11.0** | **Expected to work, untested** | Installed on the reference machine. |

---

## 4. MCP clients

All of the following are **installed and intended for testing**, and are **not yet tested
end-to-end:**

| MCP client | Version | Status |
|---|---|---|
| Claude Code | 2.1.301 | Expected to work, untested |
| Codex CLI | 0.159.2 | Expected to work, untested |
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
| Static HTML pages | **Expected to work, untested** | Not yet verified end-to-end. |
| Single-page apps (SPAs) | **Expected to work, untested** | Not yet verified end-to-end. |
| Shadow DOM that we do not pierce | **Not supported** | Sites behind shadow DOM that the extension does not pierce are unsupported. |
| Canvas-drawn controls | **Not supported** | Controls drawn to a canvas are not accessible this way. |
| Role-less custom comboboxes | **Not supported** | Custom widgets with no accessibility role are unsupported. |
| Virtualised lists | **Not supported** | Only rendered rows exist in the DOM. |
| `chrome://` and other privileged pages | **Not supported** | `chrome.debugger` cannot attach to privileged pages. |

Unsupported page types are documented limitations; where a verification challenge is presented,
Browsio's `browser_request_user` tool stops and hands control to the human (it does **not** bypass
CAPTCHA/MFA).

---

## 6. Capability matrix

Every capability row is the same honest status today: **implemented upstream, not yet verified in
Browsio.**

| Capability | Tool(s) | Status |
|---|---|---|
| Inspect current tab (DOM / page info) | `browser_get_dom`, `browser_get_page_info` | **Implemented upstream, not yet verified in Browsio** |
| Navigate | `browser_navigate` | **Implemented upstream, not yet verified in Browsio** |
| Click | `browser_click` | **Implemented upstream, not yet verified in Browsio** |
| Fill / type | `browser_type` | **Implemented upstream, not yet verified in Browsio** |
| Select option | `browser_select_option` | **Implemented upstream, not yet verified in Browsio** |
| Wait | `browser_wait` | **Implemented upstream, not yet verified in Browsio** |
| Screenshot | `browser_screenshot` | **Implemented upstream, not yet verified in Browsio** |
| Handoff to human | `browser_request_user` | **Implemented upstream, not yet verified in Browsio** |

### 6.1 Full MCP tool surface

These are the MCP tools that exist (names unchanged from upstream). The tool surface is fixed; there
is **no arbitrary-code-execution tool.**

`browser_screenshot`, `browser_click`, `browser_type`, `browser_navigate`, `browser_scroll`,
`browser_get_dom`, `browser_get_page_info`, `browser_wait`, `browser_keypress`,
`browser_request_user`, `browser_new_tab`, `browser_list_tabs`, `browser_switch_tab`,
`browser_hover`, `browser_select_option`, `browser_new_tab_group`, `browser_set_session_name`.

A **versioned, task-level tool contract with a standard result envelope** is planned for **Phase 2**
and **does not exist yet.**

### 6.2 Capability limitations

| Situation | Status |
|---|---|
| Simultaneous multi-client control of one tab | **Not supported** |
| CAPTCHA / MFA / bot-detection bypass, stealth, evasion | **Not supported** (and never will be) |
| Arbitrary code execution (`execute_js`) | **Removed** — never existed in Browsio |

---

## 7. Reference machine (the only supported configuration)

| Item | Value |
|---|---|
| OS | Windows 11 (build 26200), x64 |
| Browser | Chrome 155.0.8059.80, extension loaded unpacked |
| Runtime | Node.js v24.14.1 (engine `node >= 20`), npm 11.11.0 |
| Bridge listener | WebSocket on `127.0.0.1:9334`, pairing-token authenticated |

> **Honesty note.** The brief calls this "the only tested configuration." It is the single
> configuration the project targets and was audited against; but because the extension has not been
> loaded and no end-to-end test has been run, it is listed as **"Expected to work, untested"** rather
> than "Tested." Nothing above should be read as a claim that any of it works end-to-end.
