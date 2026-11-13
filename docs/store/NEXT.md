# Next Chrome Web Store submission — draft

> **0.9.0 was published on 2026-11-13.** The text below is that submission's draft, kept for reference; start the next
> listing here, following the tag vocabulary in `TEMPLATE.md` (only the fields that change carry a badge).

**For:** the 0.9.0 package submission (extension version `0.9.0`; same permissions as 0.8.5, protocol 4).
Keep this file current: every pull request that changes what a user sees updates it (docs/store/README.md, rule 4).

## What changes against 0.8.0's listing

| Field | Change | Why |
|---|---|---|
| Description (0.9.0) | one new line: check a page at phone and tablet sizes and at 125 % or 150 % zoom, measure one element's layout, and run built-in checks for overflow, contrast, tap targets, images without alt text and console errors | shipped in 0.9.0; no new permissions |
| Description (0.8.5) | one new line: typing now works in rich text editors (kinds of editor, **no product names**: the 2026-11-05 submission was rejected as keyword spam for listing six), hover reaches menus, a real wheel scrolls infinite lists; “verified” means the page kept the text; the agent keeps its tab and tells it what you changed | all shipped and tested in 0.8.5 |
| Description (0.9, 2026-11-07) | new lines: drag and drop (cards, lists, sliders, drawing on a whiteboard); canvas editors (documents, spreadsheets, whiteboards) can be typed in, with formatting shortcuts; selecting a phrase in an editor to format or link it; cookie and consent banners named with Reject listed first and Accept asking you; popups drawn without dialog markup found with their close button; the agent works in a background tab and brings it to the front when asked. **No product names** (rule from the 2026-11-05 rejection) | all shipped and tested in 0.9 |
| Requirements (0.9) | Windows 10 or 11, macOS or Linux (tested on all three since 0.8.6); "macOS and Linux are not supported yet" removed; canvas apps line rewritten | the old line is false since 0.8.6 |
| Description (0.9) | one new line: style fixes — CSS your agent can try on a page, for one tab or for a whole site, with Settings → Style fixes to copy, turn off or remove it | shipped in 0.9 |
| `scripting` justification (0.9) | one clause: also inserts the CSS of a saved style fix (CSS only, prepared locally, never executed) into the tab it belongs to, and again on each page load of the site it was saved for | shipped in 0.9 |
| Permissions (0.8.5) | **none added** (same set as 0.8.0) | shortens review |
| Description (0.8.5, permissions) | one new line in the approvals section: attaching a file you named no longer asks; final actions ask with Approve once, Deny or Always allow on this site; Settings → Permissions sets each kind to Allow, Ask or Block | shipped and tested in 0.8.5 (D-0.8-12) |
| `storage` justification (0.8.5) | also keeps the permission choices from Settings → Permissions | shipped in 0.8.5 |
| Options page (0.8.5) | the extension now declares `options_ui` (settings.html): not a permission, no review impact expected | Settings moved out of the side panel |
| Summary | unchanged | still accurate |
| Description | rewritten sections: the side panel, approvals, Stop/Take over, the debugging bar, setup | describes the 0.7 panel: one panel per tab, Point at page, share a tab, closing the panel hands the tab back |
| `sidePanel` justification | updated | the panel is per tab now |
| `storage` justification | updated | also keeps the ids of tabs the person shared with their agent (session storage) |
| Description (0.8.0) | adds workspaces and several agents to ONE PANEL PER TAB; new TALK TO YOUR AGENT section (chat, listening, delivery status, conversation kept per tab with 7/30-day retention); workflows unlimited during early access; the approval card wording | all shipped and tested in 0.8.0 |
| `storage` justification (0.8.0) | also keeps the tab's own chat history on this computer (gzipped, 7 days by default, never uploaded) | |
| Images (0.9) | **regenerated** 2026-11-07 (`node scripts/store-screenshots.mjs`): 1 agent in your Chrome, 2 approvals, 3 passwords stay yours, **4 drag and drop** (new), **5 cookie banners** (new); "Point at the page" and "Record and replay" left out to stay at five | the two biggest 0.9 features shown |
| Images | **regenerated** for 0.8.0: `artifacts/store/` (five 1280×800 screenshots and the promo tile) | the cursor (gold), the panel and Settings changed |
| Permissions | **none added** (same set as 0.7.0) | shortens review |

## Store listing tab

| Field | Value |
|---|---|
| Name | BrowserZap |
| Summary (≤ 132 characters) | Let your AI agent use the Chrome you already use: exact clicks, your approval before anything risky, passwords stay yours. |
| Category | Developer Tools |
| Language | English |
| Homepage | https://browserzap.com |
| Support | hello@browserzap.com (or https://browserzap.com/docs) |
| Privacy policy | https://browserzap.com/privacy |

**Description** (plain text; paste as is):

```text
BrowserZap lets the AI agent on your computer work in the Chrome you already use: your tabs, your logins, your session. No cloud browser, no copied cookies, no signing in again. It works with Claude Code, the Codex CLI, Cursor and any other app that speaks the Model Context Protocol (MCP).

Ask your agent to do something on a website and watch it happen in your own tab. Click the BrowserZap icon on that tab to open its side panel: every step appears there in plain words ("Opened the page", "Typed into Email", "Clicked Create workspace"), and the agent's cursor shows where it is acting.

ONE PANEL PER TAB
• The side panel belongs to the tab where you open it, and hides when you switch to another tab.
• The BrowserZap icon says ON only on tabs BrowserZap controls, and shows a number when a decision is waiting there.
• Want the agent to work in the tab you are on? Press "Let the agent use this tab". A tab you share stays yours: it is kept, not closed, when the agent is done.
• Close the panel and the tab is yours again: BrowserZap stops everything it was doing there and leaves the page exactly as it is.
• Open BrowserZap on another tab and your agent gets that tab too, in its own labelled tab group (up to four).
• Running two agents? Each keeps to its own tab groups, and the panel asks which agent a new tab is for.

EXACT, NOT APPROXIMATE
• Every click and every field is matched to exactly one element by its role and name. When a page has several look-alike buttons, BrowserZap names each one by its row, card or form, and refuses an ambiguous target instead of guessing.
• It types like a keyboard, at the caret, so rich text editors keep what it writes: blog and story editors, email, social posts, chat and comment boxes. It can hover menus, use shortcuts (Ctrl+B, Ctrl+K) and attach files behind an "Add an image" button without opening a file dialog.
• It drags and drops like a person: moves cards between columns, reorders lists, pulls sliders and draws on whiteboards. A drop that would delete something waits for you.
• It works in documents and whiteboards drawn on a canvas: it types whole lines, uses formatting shortcuts, clicks a point and draws, and checks the result with a screenshot.
• It selects a phrase in an editor the way you do, so the editor's own toolbar appears, and tells your agent whether the text is bold, italic or a link.
• It checks how a page looks on a phone, a tablet or at 125 % or 150 % zoom: it reports side-to-side overflow, text that is too small and tap targets that are too small, measures one element's layout, and runs built-in checks for overflow, contrast, tap targets, images without alt text and console errors.
• Style fixes: your agent can try CSS on a page, for one tab or for the whole site, and Settings → Style fixes lets you copy it, turn it off or remove it. CSS only, never JavaScript.
• Cookie banners: it names Reject and Accept, lists Reject first, and accepting tracking always waits for you. Popups with a hidden close button are found and closed.
• It works in a background tab while you use Chrome, and brings its tab to the front when you ask to watch.
• After each step it checks what actually changed, and says so plainly: the page navigated, the dialog opened, the editor kept the text, or nothing happened.
• When something goes wrong it says why: the site is slow, the page is still loading, the element is not there, or the site showed its own error page.

YOU STAY IN CONTROL
• Submitting a form, sending, deleting, posting and paying wait for you, on a card next to the button and in the side panel: Approve once, Deny, or Always allow on this site. You press it; the agent then presses the button itself. Typing, ordinary clicks and attaching a file you named go ahead.
• In BrowserZap Settings → Permissions you choose Allow, Ask or Block for each kind of final action, and see the sites you allowed. Block always wins, payments always ask, and the agent can never change these settings.
• BrowserZap never types into password, one-time-code or card fields. When the agent reaches one, the page says "Your turn". You type, press Done, and the agent carries on. What you type is never seen or logged.
• CAPTCHAs and sign-in checks are handed to you, never bypassed.
• Stop on the page and Take over in the side panel give you the tab at once. The agent cannot press either.

TALK TO YOUR AGENT
• Type to your agent in the side panel of any tab it works in. It reads your message on its next step, or answers right away when you ask it to listen to you in BrowserZap; the panel shows when it is listening.
• Each message goes to the agent working in that tab, and its reply appears there, formatted (lists, code, links).
• The panel says what happened to your message ("Sent to Claude — it reads this on its next step", or "Saved, no agent connected") and shows what the agent is doing while it works.
• The conversation stays with the tab: close the panel or restart Chrome and it is still there. It is kept on your computer, compressed, for 7 days by default (30 available), and Clear conversation removes it.
• Each tab has its own conversation: reopen a closed tab (within a day) and its chat comes back; a new tab on the same site starts fresh.

POINT AT THE PAGE
• Press Point at page, click anything, and write a note: "make this button bigger", "this total is wrong". Add a question in the message box and it goes with your notes. Your agent gets each note with the element, a screenshot of it, and on a development build the component and source file it comes from.

RECORD ONCE, REPLAY MANY TIMES
• Save a task as a workflow and run it again with new values, from your agent, the side panel or a terminal.
• Replays wait for slow sites, notice a site's error page, retry a step only when that is safe, and stop at the first step that cannot be verified.
• Free during early access, with no limit on saved workflows. Pro (planned): one workflow over many rows, unattended, with a report of anything that needs your attention.

PRIVATE BY DESIGN
• The extension talks only to the BrowserZap companion program on your own computer (127.0.0.1), over an authenticated connection. It makes no other network requests.
• No account, no telemetry, no analytics. Form values, passwords and cookies are never logged.
• What the agent reads on a page goes to the AI app you connected, under that app's terms.

SETUP (about two minutes)
Install BrowserZap from this page — Chrome keeps it updated. It needs its free companion program, installed with Node.js 22 or newer:
  npm install -g browserzap@latest
  browserzap setup
Setup registers the companion with Chrome for your user on Windows, macOS or Linux (no administrator rights) and, if you agree, adds BrowserZap to Claude Code, Codex or Cursor. Then click the BrowserZap icon on any tab: the panel says Connected. Step-by-step guide: https://browserzap.com/docs

WHY CHROME SHOWS "BrowserZap started debugging this browser"
BrowserZap uses Chrome's debugger interface to click and type in your tab the way a person would. Chrome shows that bar while BrowserZap is attached, so you always know an agent can act. BrowserZap lets go when the agent finishes, when you take over or close the panel, and after five idle minutes. Pressing Cancel on the bar stops the agent. Access to all sites is needed because you choose where the agent works; it acts only in tabs an agent session uses or you share, and only while you let it.

REQUIREMENTS AND LIMITS
• Windows 10 or 11, macOS or Linux, with Google Chrome.
• chrome:// pages and the Chrome Web Store cannot be automated.
• Content drawn on a canvas cannot be read back (the agent checks it with a screenshot); cross-origin frames may need you to do the step yourself.

Support: hello@browserzap.com · Privacy policy: https://browserzap.com/privacy
```

## Privacy practices tab — rows that change

| Permission | Justification for the reviewer |
|---|---|
| `sidePanel` | The control surface, one panel per tab: the agent's steps, approvals, hand-offs, take-over, notes on page elements and saved workflows. It is enabled only on the tab where the person opens it and on tabs an agent session works in. |
| `storage` | Local settings: the pairing token, the bridge port, the profile name, recording state, for the browser session only the ids of tabs the person shared with their agent, each tab's own side-panel conversation with the agent (compressed, kept on this computer for 7 days by default, never uploaded), and the person's permission choices (Allow, Ask or Block per kind of action, and the sites they allowed). Never synced. |

Everything else in the privacy tab stays as in [0.7.0/LISTING.md](0.7.0/LISTING.md).

## Not in this listing

Release tooling and faster tests (not user-visible). Feature folders (0.9).
