# Privacy Policy — Browsio

**Status:** Phase 1 in progress · Phase 0 audit complete · **nothing is released.** The extension has
**not** yet been loaded in a browser and **no end-to-end test has been run.** This policy describes
what Browsio is designed to do and what it never does; it is not a claim that any path has been
exercised end-to-end, because none has.

**What Browsio is.** A local-first bridge that lets an MCP-connected AI agent act on the browser tab
you already have open — the same Chrome profile, the same cookies, the same session. No cookie
copying and no re-login. Browsio is a derivative (hard fork) of *Open Browser Control* by Sumeet
Singh Mankoo, MIT licensed, pinned at commit `4e6c262` (tag `v0.2.0`).

---

## 1. At a glance

- Browsio runs on **your** machine. There is no Browsio cloud service, no Browsio account and no
  Browsio server listening on the internet.
- The extension and the bridge handle data **locally** so that an agent can act on the tab you
  already have open.
- There is **no telemetry, no analytics and no external egress from the extension.**
- The extension pages load **no remote fonts, icons or styles.**
- Page data does **not** leave your machine **through Browsio**. It may still leave your machine
  through the AI client you chose to connect (see §8).

---

## 2. Data flow (exact)

```
MCP client (Claude Code, Codex CLI, Cursor, …)
   │ stdio  (no network listener)
   ▼
Browsio MCP server (local Node process)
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
point of Browsio: it acts on your existing, authorised session instead of copying cookies or logging
in again.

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

- Browsio collects **no telemetry.**
- Browsio performs **no analytics.**
- The extension performs **no external egress.**
- The extension pages load **no third-party code.** In particular, the side panel loads **no remote
  fonts, no remote icons and no remote styles.** The upstream version loaded icon CSS from
  `unpkg.com`; that was removed in Browsio. There is no third-party script, style or font fetched at
  runtime by the extension's own pages.

---

## 6. Chrome's debugger infobar

Chrome shows its standard "…started debugging this browser" infobar for as long as the extension is
attached to a tab. This is **visible by design.** It is the opposite of stealth: the browser tells you
when control is active, and the infobar disappears when the extension detaches. Browsio does not hide,
suppress or work around this infobar.

---

## 7. What the `debugger` and `<all_urls>` permissions mean, in plain language

Browsio requests these Chrome permissions (from `src/manifest.json`): `debugger`, `tabs`,
`tabGroups`, `sidePanel`, `storage`, `notifications`, `alarms`; `host_permissions: ["<all_urls>"]`;
and a content script on `<all_urls>`.

Two of those deserve plain-language honesty:

- **`debugger`** is one of the strongest permissions Chrome offers. It lets an extension drive a tab
  the way DevTools does — read the page and dispatch input. Browsio is justified in asking for it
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

Browsio is the local bridge and extension only. The **MCP client** you connect (for example Claude
Code, Codex CLI, Cursor, and the AI model behind it) is chosen by you and is governed by **its own**
data practices. This policy does **not** cover them.

Concretely: page data does **not** leave your machine **through Browsio**. But once the agent that
drives Browsio hands data to a cloud-hosted model, that data is subject to **that** provider's policy,
not this one. The same is true for a screenshot or any context the client chooses to send onward.
Read your client's and model provider's privacy terms as well as this one.

---

## 9. How to delete your local data

Browsio keeps no server-side copy of anything — there is nothing to delete on a Browsio side. To
remove the local data:

1. **Remove the extension.** Open `chrome://extensions`, enable Developer mode, and remove (or
   disable) the unpacked Browsio extension. This removes the extension and its local state.
2. **Clear `chrome.storage.local`.** Removing the extension clears it; it can also be cleared from
   the extension's own controls while it is installed.
3. **Delete the bridge-secret file.** The pairing token is a 32-byte, hex-encoded secret written with
   mode `0600` at:
   - Windows: `%LOCALAPPDATA%\Browsio\bridge-secret`
   - otherwise: `$XDG_CONFIG_HOME/Browsio/bridge-secret`

   Note on Windows: the POSIX `0600` mode is **advisory** — the file inherits the user-profile ACL
   under `%LOCALAPPDATA%`. Deleting the file invalidates existing pairings; you would re-pair on next
   use by generating a fresh token.

No cookies, credentials or page content are stored in any of these locations by Browsio.

---

## 10. Contact

Privacy questions: **[PRIVACY CONTACT — placeholder, to be set before release]**

---

## 11. Changes to this policy

This policy is a pre-release draft for software that has not been released (Phase 1 in progress,
Phase 0 audit complete, extension not yet loaded, no end-to-end test run). It will be revised before
any release, and it must be re-checked against the shipped `src/manifest.json`, the bridge security
model and the logging rules before it is published.
