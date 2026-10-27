# Chrome Web Store listing — draft for submission

Prepared 2026-10-23. It closes the documentation half of pending item T-09 (justify `debugger` and `<all_urls>`). The
other half, narrowing the permissions, stays open (see the end). Fill in the developer dashboard from this file, and
keep the two in step.

## Store listing

| Field | Value |
|---|---|
| Name | BrowserZap |
| Summary (≤ 132 characters) | Let your AI agent work in the Chrome you already use: exact clicks, approval before anything risky, local only. |
| Category | Developer Tools |
| Language | English |
| Homepage | https://browserzap.com |
| Support | hello@browserzap.com (or https://browserzap.com/docs) |
| Privacy policy | https://browserzap.com/privacy |

**Description**

> BrowserZap connects an AI agent you run on your own computer (Claude Code, the Codex CLI or any other Model Context
> Protocol client) to the Chrome tab you are already using, with your own logins.
>
> • Exact targeting: when a page has several look-alike buttons, BrowserZap names each by its row, card or form and
> refuses an ambiguous target instead of guessing.
> • You stay in control: submitting, sending, deleting and paying need your one-time approval in the side panel.
> BrowserZap never types into password, card or one-time-code fields, and hands CAPTCHAs and sign-ins to you.
> • Honest results: every slow or failed step says why (the server is slow, the page is still loading, the element is
> not there).
> • Record a task once and replay it from the side panel with new values.
> • Local only: the extension talks only to a companion program on your own computer (127.0.0.1) and makes no other
> network requests. No accounts, no telemetry, no analytics.
>
> BrowserZap needs its free companion program (the bridge) and an MCP-capable AI client. Setup:
> https://browserzap.com/docs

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

- [ ] Website live with `/privacy` (docs/DOMAIN_AND_HOSTING.md).
- [ ] browserzap.com verified in Google Search Console with the same Google account as the developer dashboard.
- [ ] Screenshot(s) and promo tile.
- [ ] `npm run release:check`, then zip the `extension/` folder (not the repository).
- [ ] Version in `src/manifest.json` = `package.json`.
- [ ] Expect a longer review: `debugger` and all-sites access are sensitive permissions, and a new developer account
  gets extra scrutiny (Chrome Web Store review process documentation).

## Still open (T-09, second half)

Narrowing the permissions would ease review: make `<all_urls>` an *optional* host permission requested per site when
the user first lets an agent act there. That is a product change (a permission prompt in the flow), not done yet. It
is listed in docs/STATUS.md §3.
