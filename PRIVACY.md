# Privacy Policy — BrowserZap

**Status:** 0.4.0, first public release on npm (no Chrome Web Store listing yet) · last reviewed 2026-10-28.
The public version of this policy is <https://browserzap.com/privacy>. The paths it describes are exercised by the
automated suites (111 unit/integration tests and 80 real-Chromium end-to-end tests, including checks that typed
values never reach logs, results or reports). Branded Chrome with a real profile has not yet been run by the automated suite; see
`docs/TESTING.md` → *Manual check*.

**What BrowserZap is.** A local-first bridge that lets an MCP-connected AI agent act on the browser tab
you already have open — the same Chrome profile, the same cookies, the same session. No cookie
copying and no re-login. BrowserZap is a derivative (hard fork) of *Open Browser Control* by Sumeet
Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag `v0.2.0`).

---

## 1. At a glance

- BrowserZap runs on **your** machine. There is no BrowserZap cloud service, no BrowserZap account and no
  BrowserZap server listening on the internet.
- **BrowserZap Pro** is unlocked by a signed licence token that is checked **offline** on your machine.
  Activating, checking or using a licence sends nothing anywhere (§3a).
- The extension and the bridge handle data **locally** so that an agent can act on the tab you
  already have open.
- There is **no telemetry, no analytics and no external egress from the extension.**
- The extension pages load **no remote fonts, icons or styles.**
- Page data does **not** leave your machine **through BrowserZap**. It may still leave your machine
  through the AI client you chose to connect (see §8).

---

## 2. Data flow (exact)

```
MCP client (Claude Code, Codex CLI, Cursor, …)
   │ stdio  (no network listener)
   ▼
BrowserZap MCP server (local Node process)
   │ WebSocket on 127.0.0.1:9334, authenticated with a per-install pairing token
   ▼
Chrome extension (MV3, loaded unpacked)
   │ chrome.debugger API (CDP 1.3)
   ▼
The user's real, authorised tab
```

Everything in that diagram runs on the local machine. The client leg is **stdio** — not a network
socket. There is exactly **one** network listener in the whole system: the extension leg, a WebSocket
bound to `127.0.0.1:9334` and authenticated with a per-install pairing token. The bridge refuses to
start if the bound address is not loopback.

---

## 3. What the extension and bridge handle locally

All processing is local. In the course of acting on a tab, the extension and bridge may handle:

- **The active tab and the page you asked the agent to act on** — the DOM and page text needed to
  find and operate the target control, read through `chrome.debugger` (CDP 1.3).
- **Page content** — e.g. element roles, accessible names, labels and values that the agent needs to
  resolve a target and to confirm the action worked.
- **Screenshots** — only when a screenshot tool is explicitly used.
- **A per-install pairing token** — 32 random bytes, hex-encoded, stored on disk (see §9).
- **Local extension settings and state** — kept in `chrome.storage.local`.

How the browser is actually controlled: `chrome.debugger.attach({tabId}, '1.3')` plus CDP commands
(`Runtime.evaluate`, `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`). This is the same
mechanism the DevTools protocol uses on the tab you are already logged into — which is the whole
point of BrowserZap: it acts on your existing, authorised session instead of copying cookies or logging
in again.

---

## 3a. Files BrowserZap writes on your machine (0.3.0)

All in the BrowserZap config directory (`%LOCALAPPDATA%\BrowserZap` on Windows, `$XDG_CONFIG_HOME/BrowserZap`
elsewhere, or `$BROWSERZAP_HOME`), written with mode `0600`:

| File | What it holds | What it never holds |
|---|---|---|
| `bridge-secret` | The pairing token | — |
| `workflows\<name>.json` | A workflow **you or your agent chose to save**: tool names, element names/labels, URLs, option labels, and `{{parameter}}` placeholders for typed text | Typed values (unless you asked to keep them as defaults with `keepValues`), passwords and other sensitive-field values, cookies, page content, screenshots, approval ids |
| `workflows\.history\<name>\vN.json` | Earlier versions of a workflow (Pro) | Same as above |
| `license` | Your BrowserZap Pro licence token: plan, licence id, expiry | Your name, email or payment details |
| `screenshots\screenshot-<time>-<id>.jpg` | A screenshot the agent asked for | Kept 7 days by default, at most 200 (`BROWSERZAP_SCREENSHOT_DAYS`) |
| `runs\…json` (Pro) | One report per run and per batch: each step's tool, its target as the workflow names it, outcome and timing; for a failed step its message and likely cause; batch labels you chose | Parameter values, typed values |
| `workflow-history\<name>.json` | How long each step of a workflow took in its last 20 successful runs: numbers only | Values, targets, page content |
| `logs\bridge-YYYY-MM-DD.log` | The log of a bridge started in the background by an MCP client: connections, sessions, error codes. Kept 14 days | The pairing token, tool arguments, page content |
| `logs\YYYY-MM-DD.jsonl` | The session log: each tool call and workflow step, its target as named, outcome, timing, page as origin + path. Kept 14 days. `BROWSERZAP_LOG=off` disables it; `verbose` adds result summaries (which quote page text) | Typed values, parameter values, URL query strings, approval ids, page text (unless verbose), screenshots |
| `last-runs.json` | For each workflow run from the side panel: when, ok or not, where it stopped | Parameter values |

**Teach by demonstration** (side panel → Record) listens only in the tab you choose, only while recording, and only to
your own clicks, typing, choices and Enter presses. What you type stays in the extension's memory until you save. It is
written to the workflow only if you tick "Keep what I typed as default values", and never for sensitive fields.

Screenshots are taken only when the agent asks for one, and **stay on this computer**, in
`<config dir>\screenshots\` (folder readable by you only; files `0600`). They are deleted after **7 days**, and at most
200 are kept (the oldest go first). Change this with `BROWSERZAP_SCREENSHOT_DAYS` (`0` deletes them when the MCP server
exits; up to `365`). See what is there with `node bridge-server/index.js --screenshots`; add `--prune` to apply the
retention now. Releases up to 0.3.0 left screenshots in `%TEMP%\browserzap-screenshots-*` folders; those are cleaned
with the same retention. A screenshot your agent passes to a cloud model leaves the machine through that client, not
through BrowserZap.

A workflow file can contain things you typed if you saved it with `keepValues: true`. Treat such a file like
any document holding that information.

---

## 4. What is never collected, logged or sent to a model

The following are **never logged and never sent to any model**:

- Cookies, `Set-Cookie`, `Authorization` / auth headers, tokens, session identifiers
- Values typed into any field — `field_fill` logs the **field identity and outcome**, never the value
- Full page snapshots or raw HTML
- Screenshots by default
- Any value from a field the policy classes as sensitive

In addition:

- The **pairing token is never logged** and is **never rendered back into the side panel.**
- The default posture is: redact by default, minimise context, and make any expansion an explicit,
  user-visible opt-in.

These are stated as **requirements** on the implementation, not as observations of a running system.

---

## 5. No telemetry, no analytics, no third-party code in extension pages

- BrowserZap collects **no telemetry.**
- BrowserZap performs **no analytics.**
- The extension performs **no external egress.**
- The extension pages load **no third-party code.** In particular, the side panel loads **no remote
  fonts, no remote icons and no remote styles.** The upstream version loaded icon CSS from
  `unpkg.com`; that was removed in BrowserZap. There is no third-party script, style or font fetched at
  runtime by the extension's own pages.

---

## 6. Chrome's debugger infobar

Chrome shows its standard "…started debugging this browser" infobar for as long as the extension is
attached to a tab. This is **visible by design.** It is the opposite of stealth: the browser tells you
when control is active, and the infobar disappears when the extension detaches. BrowserZap does not hide,
suppress or work around this infobar.

---

## 7. What the `debugger` and `<all_urls>` permissions mean, in plain language

BrowserZap requests these Chrome permissions (from `src/manifest.json`): `debugger`, `scripting`, `tabs`,
`tabGroups`, `sidePanel`, `storage`, `notifications`, `alarms`; and `host_permissions: ["<all_urls>"]`.
Since v0.2.0 there is **no content script**: nothing is injected into pages you browse. BrowserZap's page
engine is injected only into the tab an agent session is acting on, at the moment it acts, into an
isolated world the page cannot read (`scripting`).

What the agent receives from a page: element roles and names, headings and visible text (bounded).
It never receives the **contents of form fields** — only whether a field is filled — and BrowserZap
never types into password, one-time-code, card or government-ID fields. Typed values are not logged
anywhere (the side-panel log shows `value=<N chars>`). Screenshots are taken only when the agent asks,
saved in BrowserZap's screenshots folder on your computer (7-day retention), and returned to the agent; BrowserZap
uploads nothing.

Two of those deserve plain-language honesty:

- **`debugger`** is one of the strongest permissions Chrome offers. It lets an extension drive a tab
  the way DevTools does — read the page and dispatch input. BrowserZap is justified in asking for it
  *only* by the requirement to work inside your **existing** logged-in session instead of copying
  cookies or re-logging in. Anything a debugger client can do on a tab, an extension with this
  permission can in principle do there; scope therefore has to be enforced by policy, not by the
  permission itself.
- **`<all_urls>`** means the extension can operate on any site you visit, not just one domain. It is
  broad by construction.

Narrowing these to **optional host permissions** is an **open item** — it is a direction of travel,
**not a done deal.** Today the manifest asks for the broad permissions above, unchanged from upstream.

---

## 8. Your AI client and model may be cloud-hosted — what this policy does not cover

BrowserZap is the local bridge and extension only. The **MCP client** you connect (for example Claude
Code, Codex CLI, Cursor, and the AI model behind it) is chosen by you and is governed by **its own**
data practices. This policy does **not** cover them.

Concretely: page data does **not** leave your machine **through BrowserZap**. But once the agent that
drives BrowserZap hands data to a cloud-hosted model, that data is subject to **that** provider's policy,
not this one. The same is true for a screenshot or any context the client chooses to send onward.
Read your client's and model provider's privacy terms as well as this one.

---

## 8a. Who is responsible

Everything runs on your computer: BrowserZap has no server and collects nothing, so there is no BrowserZap copy of
your data to look after. What your agent reads on a page goes to the AI app you chose, under that app's terms. **You
are responsible for what you ask the agent to do and for the data you choose to share with that AI app.**

---

## 9. How to delete your local data

BrowserZap keeps no server-side copy of anything — there is nothing to delete on a BrowserZap side. To
remove the local data:

1. **Remove the extension.** Open `chrome://extensions`, enable Developer mode, and remove (or
   disable) the unpacked BrowserZap extension. This removes the extension and its local state.
2. **Clear `chrome.storage.local`.** Removing the extension clears it; it can also be cleared from
   the extension's own controls while it is installed.
3. **Delete the bridge-secret file.** The pairing token is a 32-byte, hex-encoded secret written with
   mode `0600` at:
   - Windows: `%LOCALAPPDATA%\BrowserZap\bridge-secret`
   - otherwise: `$XDG_CONFIG_HOME/BrowserZap/bridge-secret`

   Note on Windows: the POSIX `0600` mode is **advisory** — the file inherits the user-profile ACL
   under `%LOCALAPPDATA%`. Deleting the file invalidates existing pairings; you would re-pair on next
   use by generating a fresh token.

4. **Delete workflows, run reports and the licence** (0.3.0): remove the `workflows\`, `runs\` folders and
   the `license` file in the same directory, or the whole `BrowserZap` folder. `node bridge-server/index.js
   --license-remove` removes just the licence.

No cookies, credentials or page content are stored in any of these locations by BrowserZap.

---

## 10. Contact

Privacy questions: X (formerly Twitter) [@akashyadav_dev](https://x.com/akashyadav_dev). A dedicated
privacy email address must be added here before a Chrome Web Store submission.

---

## 11. Changes to this policy

This policy is a pre-release draft. It must be re-checked against the shipped `src/manifest.json`, the
bridge security model and the logging rules before any release, and again whenever a feature makes a
network request. Planned changes that will require an update first: automatic licence refresh and any
hosted Pro feature (docs/ADR/ADR-006-free-pro-boundary.md → *Later*).

| Date | Change |
|---|---|
| 2026-10-22 | 0.3.0: workflows, run reports and the offline licence file (§1, §3a, §9); status updated; contact set |
| 2026-10-28 | 0.4.0: no new data or destination. A workflow step that fails keeps a screenshot in the existing screenshots folder; a finished batch shows a desktop notification with counts only; run reports keep `{{placeholders}}`, never parameter values |
