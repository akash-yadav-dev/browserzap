# Chrome Web Store listing — draft for submission

> **Superseded for releases by [docs/store/](store/README.md)** (2026-11-02): each submission is recorded there
> exactly as sent (`docs/store/<version>/LISTING.md` + images), and the next listing is drafted in
> `docs/store/NEXT.md`. This file keeps the original 0.5.0 draft and the permission reasoning for history.

Prepared 2026-10-23. It closes the documentation half of pending item T-09 (justify `debugger` and `<all_urls>`). The
other half, narrowing the permissions, stays open (see the end). Fill in the developer dashboard from this file, and
keep the two in step.

## Store listing

| Field | Value |
|---|---|
| Name | BrowserZap |
| Summary (≤ 132 characters) | Let your AI agent use the Chrome you already use: exact clicks, your approval before anything risky, passwords stay yours. |
| Category | Developer Tools |
| Language | English |
| Homepage | https://browserzap.com |
| Support | hello@browserzap.com (or https://browserzap.com/docs) |
| Privacy policy | https://browserzap.com/privacy |

**Description** (plain text; paste as is: the store keeps line breaks and • bullets, not Markdown)

```text
BrowserZap lets the AI agent on your computer work in the Chrome you already use: your tabs, your logins, your session. No cloud browser, no copied cookies, no signing in again. It works with Claude Code, the Codex CLI, Cursor and any other app that speaks the Model Context Protocol (MCP).

Ask your agent to do something on a website, and you watch it happen in your own tab: a small cursor shows where it is acting, and a bar at the top of the page says the agent is working. Press Stop at any time and the tab is yours again.

EXACT, NOT APPROXIMATE
• Every click and every field is matched to exactly one element by its role and name. When a page has several look-alike buttons, BrowserZap names each one by its row, card or form, and refuses an ambiguous target instead of guessing.
• After each step it checks what actually changed, and says so plainly: the page navigated, the dialog opened, or nothing happened.
• When something goes wrong it says why: the site is slow, the page is still loading, the element is not there, or the site showed its own error page.

YOU STAY IN CONTROL
• Submitting a form, sending, deleting, posting and paying wait for your one-time approval in the side panel.
• BrowserZap never types into password, one-time-code or card fields. When the agent reaches one, the page brings the field to the front and says "Your turn". You type, press Done, and the agent carries on. What you type is never seen or logged.
• CAPTCHAs and sign-in checks are handed to you, never bypassed.
• The Stop button on the page and the switch in the side panel cannot be pressed by the agent.

RECORD ONCE, REPLAY MANY TIMES
• Save a task as a workflow and run it again with new values, from your agent, the side panel or a terminal.
• Replays wait for slow sites, notice a site's error page, and stop at the first step that cannot be verified instead of carrying on blindly.
• Free: up to 10 saved workflows. Pro (coming soon): one workflow over many rows, unattended, with a report of anything that needs your attention.

PRIVATE BY DESIGN
• The extension talks only to the BrowserZap companion program on your own computer (127.0.0.1), over an authenticated connection. It makes no other network requests.
• No account, no telemetry, no analytics. Form values, passwords and cookies are never logged.
• What the agent reads on a page goes to the AI app you connected, under that app's terms.

SETUP (about two minutes)
Install BrowserZap from this page — Chrome keeps it updated. It needs its free companion program, installed with Node.js 22 or newer:
  npm install -g browserzap
  browserzap setup
Setup registers the companion with Chrome for your Windows user (no administrator rights) and, if you agree, adds BrowserZap to Claude Code, Codex or Cursor. Open the BrowserZap side panel: it turns green when it is connected. Step-by-step guide: https://browserzap.com/docs

WHY CHROME SHOWS "BrowserZap started debugging this browser"
BrowserZap uses Chrome's debugger interface to click and type in your tab the way a person would. Chrome shows that bar the whole time control is active, so you always know when an agent can act. Access to all sites is needed because you choose where the agent works; it acts only in tabs an agent session uses, and only while you let it.

REQUIREMENTS AND LIMITS
• Windows 10 or 11 and Google Chrome. macOS and Linux are not supported yet.
• chrome:// pages and the Chrome Web Store cannot be automated.
• Canvas apps, some custom widgets and cross-origin frames may need you to do the step yourself.

Support: hello@browserzap.com · Privacy policy: https://browserzap.com/privacy
```

**Images still to make:** at least one 1280×800 screenshot (the side panel with an approval prompt next to a page the
agent works on), and a 440×280 promo tile. The 128×128 icon exists (`icons/icon128.png`).

## Privacy practices tab

**Single purpose:** Let an AI agent that the user runs on their own computer operate the user's current Chrome tab,
under the user's supervision (approvals, take-over, visible tab group).

**Permission justifications**

| Permission | Justification for the reviewer |
|---|---|
| `debugger` | The core function: driving the tab the user's agent works in, inside the user's existing logged-in session, the way DevTools does (reading the page's structure, dispatching clicks and key presses as real input). Used only on tabs an agent session acts on, only while it acts. Chrome's "started debugging this browser" bar stays visible; the user can press Cancel and BrowserZap will not re-attach on its own. |
| `scripting` | Injects BrowserZap's page engine (bundled with the extension, no remote code) into the tab being acted on, in an isolated world, to find the exact element and verify the result. There is no content script on other pages. |
| `tabs` | Read the URL and title of the tab being acted on, open tabs for the agent, and notice when the user switches or closes them. |
| `tabGroups` | Put the agent's tabs in a labelled group so the user can see what it is doing. |
| `sidePanel` | The control surface: status, approvals, take-over, workflows and the activity log. |
| `storage` | Local settings: the pairing token, the bridge port, the profile name, recording state. Never synced. |
| `notifications` | Tell the user when an agent waits for their approval or their help, and when an unattended batch finishes ("3 of 5 done, 2 need attention"; counts only). |
| `alarms` | Keep the connection to the local companion program alive when the service worker is suspended. |
| Host permission `<all_urls>` | The user decides which sites their agent works on. These are usually sites where they are already logged in, and they cannot be listed in advance. The user can restrict an agent to specific sites (`BROWSERZAP_ALLOWED_ORIGINS`). |

**Remote code:** No. All code is in the package. The extension loads no remote scripts, styles or fonts (enforced in
CI by lint invariant INV-3).

**Data usage disclosures** (answer conservatively: page data does leave the extension, to a program on the same
computer):

- Data handled: **Website content** (page structure and text needed to act on the page, sent to the companion program
  on the user's own computer and from there to the user's chosen AI agent). Not: personally identifiable information,
  health, financial and payment information (BrowserZap refuses to type into card fields), authentication information
  (it refuses password and one-time-code fields), personal communications, location, web history, user activity
  tracking.
- Certify: not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used
  or transferred to determine creditworthiness or for lending.

## Before submitting

- [x] Website live with `/privacy` (docs/DOMAIN_AND_HOSTING.md) — returns 200 (checked 2026-10-29).
- [x] Developer account (one-time $5 fee, 2-step verification) with the Google account that will own the listing — the
  item `bbnmhaonicbmljhbahimpgfafbjoijpe` was approved on 2026-10-29.
- [ ] Back up `%USERPROFILE%.browserzap-extensionkey.pem` and the licence signing key first.
- [ ] browserzap.com verified in Google Search Console with the same Google account as the developer dashboard.
- [ ] Screenshot(s) and promo tile: the plan is 3+ screenshots at 1280×800 and the 440×280 tile.
- [x] Upload `browserzap-extension-<version>.zip` (from the `store-package.yml` artifact, or `npm run build && npm run
  package:store`): `extension/` without the manifest `key`, which the store refuses. Done as **Unlisted** first — the
  published build is **0.5.0**.
- [x] Version in `src/manifest.json` = `package.json` (`npm run release:check` fails otherwise); both are **0.7.0**.
- [ ] Expect a longer review: `debugger` and all-sites access are sensitive permissions, and the first submission of a
  new developer account got extra scrutiny. Permissions are unchanged since 0.5.0, so the 0.7.0 update should be
  quicker.

## Launch record

| Item | Value |
|---|---|
| Launch version | **0.7.0**, free — the public launch (owner decision 2026-11-02) |
| Published build until launch | **0.5.0** (uploaded 2026-10-29; approved and Unlisted) |
| What is uploaded at launch | `browserzap-extension-0.7.0.zip` from the `store-package.yml` artifact, with its `.sha256` |
| Visibility change | **Unlisted → Public** in the same submission that carries 0.7.0. An Unlisted item installs from its direct link, so this is only a visibility change, not a new upload |
| Install path | The store is the **only** user install path for the extension; npm (`browserzap`) ships the bridge, the native helper and the MCP server only. `browserzap setup` prints this listing's link |
| Description | The text above is current for 0.7.0: it promises no store-only feature and no Pro, and it names the companion program as the npm install |
| Still the owner's | The listing images, the support mailbox on the listing (it must receive mail), the Public switch, and the upload itself |

## Still open (T-09, second half)

Narrowing the permissions would ease review: make `<all_urls>` an *optional* host permission requested per site when
the user first lets an agent act there. That is a product change (a permission prompt in the flow), not done yet. It
is listed in docs/STATUS.md §3.
