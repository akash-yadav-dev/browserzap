# Privacy Policy — BrowserZap

**Status:** covers 0.9.3 (Chrome Web Store extension and the npm companion) · last reviewed 2026-12-27.
The public version of this policy is <https://browserzap.com/privacy>. The paths it describes are exercised by the
automated suites (877 unit/integration tests and 397 real-Chromium end-to-end tests, including checks that typed
values never reach logs, results or reports, and that a planted credential never comes back from the debugging tools).
Branded Chrome with a real profile is checked by hand before each release; see `docs/TESTING.md` → *Manual check*.

**What BrowserZap is.** A local-first bridge that lets an MCP-connected AI agent act on the browser tab
you already have open — the same Chrome profile, the same cookies, the same session. No cookie
copying and no re-login. BrowserZap is a derivative (hard fork) of *Open Browser Control* by Sumeet
Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag `v0.2.0`).

---

## 1. At a glance

- BrowserZap runs on **your** machine. There is no BrowserZap cloud service, no BrowserZap account and no
  BrowserZap server listening on the internet.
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
Chrome extension (MV3, from the Chrome Web Store)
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

## 3b. Debugging tools (0.9.1)

When you ask your agent to debug a page, it can read more of the tab it works in than it needs to click and type.
All of it goes the same way as page content (the companion on your computer, then the AI app you chose), is held in
memory per tab only, and is never logged:

| Tool | What the agent gets | What it never gets |
|---|---|---|
| `page_network`, `page_request`, `page_har` | Each request's method, address, status, timing and headers; the response body of one request the agent asks for (64 KB at most); a HAR file of the tab's requests, saved only when asked, in BrowserZap's screenshots folder | Request bodies and form posts (never read). Cookie, Set-Cookie, Authorization and other credential headers (`X-Api-Key`, `X-CSRF-Token`, …); credential query values (`?token=`, `?code=`, `?key=`), also in `Location`/`Referer` headers and `#access_token=` fragments; credential fields in a response (`access_token`, `password`, `client_secret`, …); JWTs and Bearer tokens anywhere — each replaced with `[redacted]` before it is kept |
| `page_stream` | Text of WebSocket and server-sent-event messages on the tab (a preview) | Binary message content (size and a fingerprint only); credentials inside a message, redacted as above |
| `page_storage` | Cookie names with domain, path, expiry, flags and size; localStorage and sessionStorage key names with sizes | Any cookie or storage **value**: values are not read (storage sizes are measured inside the page and never leave it) |
| `page_styles`, `page_emulate`, `page_dialog` | The CSS rules of one element; emulated conditions (dark mode, offline, a location, …) on that tab, cleared when the session ends; answering a page's alert, confirm or prompt (accepting one that deletes, pays or sends asks you first) | The text the agent types into a prompt is never echoed back or logged |

Redaction is a safety net, not a guarantee: a site can put a secret under a name BrowserZap does not recognise. Use
the debugging tools on your own apps and test accounts, and remember that what the agent reads goes to your AI app.

Captured traffic, stream messages and response bodies are dropped as soon as the agent's control of the tab ends
(session end, Stop, or taking the tab back), so a tab you keep never hands the next session what you did in it.

**Profile tools (0.9.1).** When more than one Chrome profile has BrowserZap connected:

| Tool | What the agent gets | What it never gets |
|---|---|---|
| `browser_profile_info` | For one profile: how many tabs are open, the site (host name) in front, the five sites open most, and whether an Incognito window is open | Page addresses, titles or content |
| `browser_profile_probe` | For one site, in up to 6 profiles at once: opens it in a background tab of each, reports *signed in / signed out / cannot tell* and, when the agent names something to find, only whether a link, button, heading or list item has that name and how many — then closes the tab. The address is reported without its query, and its path only for the profile chosen. Each search is listed in that profile's BrowserZap Settings, where you can keep the profile out of searches. Which profile a site was found in (site only, never what was searched) is kept on your computer for 30 days; `browserzap profiles --forget` clears it | Anything typed, clicked or approved: the probe only reads. It never opens a site outside `BROWSERZAP_ALLOWED_ORIGINS` when that is set |

Each use of either tool is written to the companion's log on your computer (the site's origin and the profile names,
never page content).

---

## 3a. Files BrowserZap writes on your machine (0.3.0)

All in the BrowserZap config directory (`%LOCALAPPDATA%\BrowserZap` on Windows, `$XDG_CONFIG_HOME/BrowserZap`
elsewhere, or `$BROWSERZAP_HOME`), written with mode `0600`:

| File | What it holds | What it never holds |
|---|---|---|
| `bridge-secret` | The pairing token | — |
| `workflows\<name>.json` | A workflow **you or your agent chose to save**: tool names, element names/labels, URLs, option labels, and `{{parameter}}` placeholders for typed text | Typed values (unless you asked to keep them as defaults with `keepValues`), passwords and other sensitive-field values, cookies, page content, screenshots, approval ids |
| `workflows\.history\<name>\vN.json` | Earlier versions of a workflow | Same as above |
| `feedback\<id>\` | Comment mode notes and the messages you typed in the side panel chat, with the page address, element names and positions, element screenshots and images you added. Ones older than 7 days are removed when you next send one (`BROWSERZAP_FEEDBACK_DAYS`); at most 50 are kept | Form values; password, card and code fields are covered in screenshots |
| `screenshots\screenshot-<time>-<id>.jpg` | A screenshot the agent asked for | Kept 7 days by default, at most 200 (`BROWSERZAP_SCREENSHOT_DAYS`) |
| `runs\…json` | New reports keep workflow and parameter names, step numbers, tools, outcomes, timing, retry counts and diagnostic codes. Batches use row numbers. Older files retain their original details. | New reports omit typed and parameter values, targets, messages, screenshot paths and batch labels |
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
types into password, one-time-code and government-ID fields only in bypass mode, which only you can turn on,
and never into card or bank fields. Typed values are not logged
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

4. **Delete all workflows, versions and reports** by removing the `workflows` and `runs` folders in the same directory. Deleting a single workflow leaves its history available for restore.

No cookies, credentials or page content are stored in any of these locations by BrowserZap.

---

## 10. Contact

Privacy questions: X (formerly Twitter) [@akashyadav_dev](https://x.com/akashyadav_dev). A dedicated
privacy email address must be added here before a Chrome Web Store submission.

---

## 11. Changes to this policy

This policy must be re-checked against the shipped `src/manifest.json`, the
bridge security model and the logging rules before any release, and again whenever a feature makes a
network request.

| Date | Change |
|---|---|
| 2026-10-22 | 0.3.0: workflows, run reports and the offline licence file (§1, §3a, §9); status updated; contact set |
| 2026-11-19 | 0.9.1: §3b — the debugging tools (network responses, live messages, HAR, storage metadata, styles, emulation, dialogs) and their credential redaction. No new destination: still only the companion on your computer and the AI app you chose |
| 2026-12-27 | 0.9.3: in bypass mode, which only you can turn on, the agent can type a password, code or ID number you gave it. It is not logged and goes nowhere but the page. Card and bank fields stay with you in both modes |
| 2026-10-28 | 0.4.0: no new data or destination. A workflow step that fails keeps a screenshot in the existing screenshots folder; a finished batch shows a desktop notification with counts only; run reports keep `{{placeholders}}`, never parameter values |
