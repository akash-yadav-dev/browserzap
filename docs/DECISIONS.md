# Decisions that are easy to undo by accident

Short records of choices that look odd out of context, or that another change could quietly reverse. Each says what
was decided, why, and what not to do. Larger design decisions stay in `docs/ADR/`. Code that depends on one of these
cites its id (e.g. `D-0.8-3`) in a comment.

## D-0.8-1 · No cap on saved workflows (2026-11-03, owner; kept by D-0.9-5)

Any number of workflows can be saved, and the website says so. The limit mechanism and `entitlements.js` were removed
when BrowserZap became open source.

- Do not reintroduce a limit: the promise is public.

## D-0.8-2 · Two-way chat ships in 0.8 and every message is addressed (2026-11-03, owner)

`chat_reply` and `feedback_wait` are ordinary tools (no `BROWSERZAP_EXPERIMENTAL`). The 2026-11-02 "chat is Pro" plan
was dropped with the rest of Pro (D-0.9-5).

- A message or note batch carries `session`: the agent session that owned the panel's tab when it was sent (null when
  no agent owned it). `feedback_get`, `feedback_list`, `feedback_wait` and the "call feedback_get" reminder only see
  this session's batches plus unaddressed ones. Do not drop the filter: with two agents connected, one would read the
  other's messages.
- A reply (`chat_reply`) is logged against the tab the person last wrote from (`session.chatTabId`), so it shows in
  that tab group's panel.
- `feedback_wait` is a bounded poll of the local folder (ADR-007), at most 300 s per call, with progress. It is not a
  push channel; do not add a socket from the MCP server to the panel for it.

## D-0.8-3 · Choosing a tab, radio or option never needs approval because of its label (2026-11-03)

`riskOf` (`src/engine/entries.ts`) returns `reversible` for `tab`, `radio`, `option` and `menuitemradio` roles and for a
`<label>` of a radio: selecting one of several choices is not an action, whatever its words ("Approve", "Delete my data").

- Checkboxes and switches are **not** exempt: "I accept the terms", "Share my data" are consents and keep the word
  rules (`scenarios.e2e.mjs` pins both sides with `fixtures/site/choices.html`).
- Buttons and links keep the word rules even when they toggle (`aria-pressed`): the page cannot prove a toggle is harmless.

## D-0.8-4 · Profile names are stored per install, on disk (2026-11-03)

`bridge-server/profile-labels.js` keeps `install id → label` in `<config dir>/profiles.json`. An unnamed profile gets
"Profile N" once and keeps it across reconnects and bridge restarts; a named install takes no number (clearing
its name gives it the next one); a rename or a clear changes only that install.

- The old counter lived in the bridge process, so every bridge restart (now automatic, B-10) renumbered profiles in
  connect order. Do not go back to an in-memory counter.
- Tests that pass their own `secret` keep names in memory unless they pass `profileLabelsFile`.

## D-0.8-5 · 0.8.0 is a public release (2026-11-03, owner)

The 2026-11-02 plan made 0.8.x internal only. 0.8.0 ships to the store and npm instead, because it carries the fix for
the panel stuck on "Connecting…" and the bridge that did not come back after an extension update — both hit every
public 0.7.0 user. Feature folders (M1–M8, `docs/design/FEATURE_MODULES.md`) move to 0.9, before 1.0.

## D-0.8-6 · The website stays on the store's version until the store publishes (2026-11-03)

`web/lib/site.ts` (`version`, `tools`) describes what users can install. It changes to 0.8.0 only after the Chrome Web
Store shows 0.8.0 Published; `npm run release:public` fails until it does, on purpose.

## D-0.8-7 · The conversation is kept per tab, compressed, and never addressed to a dead agent (2026-11-03, owner)

Two rules from the first real-Chrome chat test:

- **A message whose agent has gone is released, never stranded.** `feedback.js` `releaseOrphans()` clears the
  `session` stamp of any **undelivered** batch whose session is not live; the bridge calls it when a session ends and
  once at start (a killed bridge leaves stamps), and `feedback_submit` stores "any agent" when the named session has
  no live socket. Evidence: the owner's message `cna you respond in 1 word, ping` was stored as
  `"session": "bd327608"` seconds after that session disconnected, and every later agent ignored it.
  Do not "fix" this by removing `forSession` — with two agents connected that filter is what keeps their messages
  apart. Delivered batches keep their stamp.
- **The tab keeps its conversation.** `chrome.storage.local`, one key per tab (`bz_tx_<tabId>`), value
  `{ v, tabId, updatedAt, gz }` where `gz` is base64(gzip(JSON entries)) — `src/utils/transcript.ts` for the codec,
  `src/background/transcripts.ts` for the store. 200 entries per tab, 96 KB compressed per tab, 4 MB total, retention
  `bz_history_days` (7 by default, 30 offered, 0 = off, pruned on start and daily). Keys are tab ids, not group ids:
  the group dies with its session, the tab is what the panel is scoped to.
  - History holds what the chat shows: the person's words, `chat_reply` text and action labels. Never a form value,
    never a password, never an attachment — the redaction rules of the action log apply unchanged.
  - Local only. Nothing is uploaded; the bridge's own session log keeps lengths for replies (`session-log.js`), and
    this store belongs to the extension.
  - "Clear conversation" removes the stored transcript for that tab, not just the view.

## D-0.8-8 · A reopened panel takes its tab back, and an answer goes where the question was written (2026-11-03, owner)

From the second real-Chrome session (B-14, B-15):

- **The tab remembers its agent.** `bz_tab_owners` (`chrome.storage.local`, last 60 tabs) maps a tab to the session
  that last owned it. Closing a panel still hands the tab back to the person (ungrouped, kept) — that is K-7 and stays.
  Reopening the panel rejoins **that** agent (its group comes back, a session card appears), even when several agents
  are connected; only if that agent has gone does it fall back to the single connected one, or ask which one.
  Do not go back to "only join when exactly one agent is connected": that is what left the tab ownerless.
- **A message knows its tab.** A batch carries `tabId` besides `session`. Whoever reads it (an addressed agent, any
  agent for an unaddressed batch, or the listener) is told with `session_update { chatTabId }`, so `chat_reply` is
  shown in the tab the person wrote from. Without it a reply had `tabId: undefined` and appeared in no panel at all.
- **The panel must not claim what is not true.** "Shared with your agent" only when a session actually took the tab;
  with several agents and no history the log says "Tab shared: the next agent action can use it", and the composer
  says "Saved for your agent…" rather than "no agent is connected" when agents are connected but none owns this tab.
- **Writing to the agent from a tab joins the tab to it (B-16).** `send_message`/`comment_send` call `adoptChatTab`
  first: the tab joins the agent's session (workspace + group, the agent is told) before the message is addressed.
  A person who types in a tab's panel is asking that agent to work there; they must not have to press "Let the agent
  use this tab" as well. The agent's *active* tab does not move (D-21) — joining adds a workspace. The share button
  stays for the other case: letting the agent use the tab before asking it anything.

## D-0.8-9 · A conversation lives with its tab, and a waiting agent is woken at once (2026-11-03, owner)

From the third real-Chrome session (B-17…B-20):

- **History belongs to the tab, not the site.** A panel shows the conversation of *this* tab only. When the tab
  closes, `bz_tx_<tabId>` moves to `bz_txc_<closedAt>_<tabId>` with the tab's last address (`url`) and is shown for
  no tab id. It comes back only when **that tab** comes back: reopened (Ctrl+Shift+T — a tab created with no opener,
  already at the same address, within 24 h) or restored when Chrome starts (any age within the retention). A new
  tab that merely opens the same site — the new-tab page first, then the address — starts fresh, and so does a tab an
  agent opens (`agentTabUrls`) or a site opens (it has an opener). Chrome reuses tab ids after a restart, so on the
  first wake of each browser session (`bz_tx_boot` absent from `storage.session`) every record whose tab is not still
  there at the same address is treated as closed first. Matching is on the address without its fragment
  (`restoreKey`, `pickClosed` in `src/utils/transcript.ts`). No `sessions` permission: it would mean a new store
  review for a heuristic that already covers both restore paths. Do not key history on the URL alone — that is
  exactly the "five days ago in a brand-new tab" bug the owner reported.
- **The bridge nudges a waiting listener.** When the panel stores a message (`feedback_submit`), the bridge sends
  `{ type: 'event', event: 'feedback_new' }` to the addressed agent (or every agent for an unaddressed one), and a
  running `feedback_wait` reads it immediately. The 500 ms folder poll stays as the fallback, so an older bridge or
  MCP server still works, only slower. The event carries no content: the agent reads the batch from the folder as
  before.
- **The conversation is a conversation.** Connection plumbing (paired, connected, native host, agent connected,
  renamed, helper tabs closed) is not shown in the chat — the header already says it; problems (conflict, rejected
  token, protocol mismatch) still are. A run of agent steps shows its last two, with "N earlier steps" one click
  away; a failed step is never folded.
- **Same build everywhere.** The MCP server Command Code and Claude Code start and the native host both run
  `%APPDATA%\npm\node_modules\browserzap`. A checkout change does not reach them until that copy is reinstalled from
  the checkout (`npm pack` → `npm install -g browserzap-<v>.tgz`) and the bridge restarted (`npm run bridge:restart`).
  The extension reloaded from the checkout and an older global bridge disagree (B-17); check both before reading a
  chat bug as a code bug.

## D-0.8-10 · Text is typed through Chrome, never written into the DOM (2026-11-04, 0.8.5)

The Medium failure (B-27) was caused by `field_fill` selecting the whole contenteditable editor root and
`execCommand('insertText')` over it. That replaced Medium's block structure with one text run: the words showed, the
model could not map them, and Medium showed "Something is wrong and we cannot save your story" while BrowserZap said
`verified: true`.

- **`<input>` / `<textarea>` (text-like):** the page engine only focuses and selects the field. The value is typed by
  the service worker through CDP: per character `Input.dispatchKeyEvent rawKeyDown` (non-text) + `Input.insertText` +
  `keyUp` up to 200 characters, then one `Input.insertText` for the rest. Key listeners (search-as-you-type,
  autocompletes, masks, counters, shortcuts) therefore fire.
- **`date`, `time`, `datetime-local`, `month`, `week`, `color`, `range`:** the value setter plus `input`/`change` — the
  only path every one of those controls supports.
- **Contenteditable:** never select the editing host of a multi-block document. A trusted click places the caret; a
  single block has only its own text replaced (or is typed into when empty); a host with block-level children is
  appended at the end of its last block and reports `mode: "append"`.
- **No silent fallback.** `textContent = value` is gone. If trusted input cannot be delivered the call fails
  (`PERMISSION_REQUIRED` or `POSTCONDITION_NOT_MET`), never rewrites the page.
- **Verification is read-back.** After typing, the field is polled (no fixed sleep) until the value has stayed
  accepted for a moment. A page that reformats the same letters and digits (a phone mask, uppercase in a controlled
  input) is `verified` with `note: "reformatted by the page"`; a page that drops or rejects it is
  `POSTCONDITION_NOT_MET` ("the page did not keep the text") with `requestsStarted` in evidence. A rich editor's block
  must still exist and the block count must have survived.
- **Background tabs:** `Emulation.setFocusEmulationEnabled { enabled: true }` is sent when the debugger attaches, so
  trusted input lands in a tab that is not in front. The in-page fallback (D-14) remains only for a tab where Chrome
  refuses the debugger, and the result still says `input: "dom"`.
  Focus emulation makes a background tab report `document.visibilityState: "visible"` on purpose. Any test that needs
  to know whether a tab is in the background must ask Chrome (`chrome.tabs` `active`), not the page's
  `visibilityState` — `tests/e2e/harness.mjs` `tabActive()` does exactly that.
- **Safety unchanged:** sensitive fields are refused exactly as before, and the value is never logged, returned or put
  in evidence. Hover and wheel scrolling use the same trusted channel (`element_hover`, `browser_scroll`).

Do not reintroduce `document.execCommand('insertText')` on an editing host, a `textContent` write, or a whole-host
selection. Do not type into a field through the value setter because it is “faster”; that is the class of bug this
decision exists to prevent.

## D-0.8-11 · The agent keeps its tabs; the person's changes are reported (2026-11-04, 0.8.5)

This replaces D-21's refusal and refines K-7 for three cases the owner clarified on 2026-11-04.

- **(a) An agent's own tab stays its tab.** Once the agent has opened or used a tab, the person clicking, typing or
  navigating in it — or activating another tab of the group — does not take it away. The next page action still acts on
  the agent's tab. It must not fail with `NO_ACTIVE_TAB` because focus moved.
  On the next action after the person was active there (or the page changed on its own), the result carries
  `evidence.tabChanges`: address and title before/after, `documentChanged`, the number of fields that moved between
  filled and empty, and (with one of those) whether the page was scrolled — **never a value**; a scroll alone is not reported, since pages scroll themselves, and the note says "by the person or the page" — and tells the agent to call `page_inspect`
  before acting. BrowserZap does not undo the person's changes.
- **(b) A tab the person shared ("Let the agent use this tab") still goes back when its panel closes.** That is a
  deliberate hand-back and stays as it was (`releaseTabToPerson`).
- **(c) Opening or closing the panel on an agent-owned tab changes nothing.** The tab stays in its group and connected.
  Ending Comment mode and discarding a recording on that tab still happen (they belong to the person's panel).

Implementation: `chrome.tabs.onActivated` no longer sets `session.tabNotice` or steals `session.activeTabId`;
`panelClosed` releases only a `sharedTabs` tab (`src/background/panel-release.ts`) and otherwise only ends the person's
in-page tools; `src/background/tab-changes.ts` computes the value-free diff. Do not “fix” a stale tab by moving the
agent to whatever the person is looking at: that was the defect (D-21) this decision replaces.

## D-0.8-12 · Preparation goes ahead, a commit asks; the person can change it (2026-11-05, owner, 0.8.5)

**Decision.** Every action the engine would hold for approval belongs to one of four categories
(`src/permissions/rules.ts`): **Attach files** (preparation), **Submit and send**, **Delete**, **Payments** (commits).
By default preparation goes ahead and every commit asks: **Approve once**, **Deny**, or **Always allow on this site**.
In Settings → Permissions (`settings.html`, the extension's options page) each category is Allow, Ask or Block, and the
site allowances are listed and can be removed. Typing, ordinary clicks and reading never asked and still do not.

**Guardrails, deliberately few (owner: start simple, learn from new users):**
1. Block always wins, over a site allowance too.
2. Payments can never be allowed: only Ask or Block. Passwords, one-time codes and card numbers are never typed
   (hand-off), whatever the settings.
3. Only the person writes these settings: the settings page, the side panel, or a trusted click on the page's approval
   card (the same rule as Approve once). No MCP tool, bridge message or page script reaches them.
4. Every action allowed or blocked by a setting is logged in the panel ("Allowed by your settings") and the agent is
   told (`POLICY_BLOCKED … blocked by the user's settings`). Saved workflows use the same path (`requireApproval`).

**0.9.0 — settings apply on Save.** The Settings page keeps every choice as a draft and writes it when the person
presses **Save**; **Discard** restores the stored values. A change made elsewhere while the page is open — “Always
allow on this site” on an approval card, or another settings tab — updates the saved baseline without discarding the
draft. The safe defaults are unchanged, and a mis-click no longer changes a safety setting on its own.

**Why.** Writing a Medium story asked four times for four images the person had already named; long forms and
repetitive work (deleting dummy data on staging) need fewer prompts, while publishing and paying must still wait for
the person. Rules by button name and per-site categories were considered and left out until real users ask.

**Do not:** let an agent change permissions, add a global "allow everything" switch, or let payments be allowed.
*(Updated by D-0.10-1 below: an explicit, human-only, browser-session-scoped Bypass Mode is permitted under strict guardrails.)*

## D-0.8-13 · Merging is not releasing; publishing is a manual run, and CI minutes are spent once (2026-11-05, owner)

**Decision.**
1. A merge to `main` means the release was verified locally (RELEASE_CHECKLIST.md §1–3). It builds the store zip
   (`store-package.yml`, only when the extension or its gate changed) and nothing else.
2. The tag, the GitHub release and the npm publish happen only when the owner runs **Release** by hand
   (`release.yml`, `workflow_dispatch` on `main`, `version` + `store_published`), after the Chrome Web Store shows the
   version Published. The run takes the latest `main`, refuses a mismatch or an existing tag, creates the tag itself
   (publishing action 1) and publishes npm after the `npm-release` approval (publishing action 2). Pushing a `v*` tag
   by hand starts nothing, and nobody tags from a laptop.
3. Before Release: no open or draft PR belongs to the release (stale ones merged or closed with a reason).
4. CI runs on pull requests only (no second run after the merge), skips docs-only changes, cancels superseded runs,
   and runs macOS (10× minutes on a private repository) only by hand before a public release.

**Why.** Stale PRs (#71, #72) stayed open after their work shipped, tags were pushed from a laptop right after merges,
and the Actions minutes shared by several projects ran out: each merged PR cost about 42 billed minutes (PR run,
the same run again on `main`, the store build), docs-only PRs included.

**Do not:** rename `release.yml` or the `npm-release` environment (npm Trusted Publishing is bound to both), add
`push: tags` back, or re-add a `push: main` CI run.

## D-0.9-1 · Style fixes are CSS, bounded, and can never hide BrowserZap (2026-11-05, 0.9)

`style_apply`, `style_list` and `style_remove` let an agent try a CSS change without touching the site's code
(docs/releases/0.9-backlog.md §ST). The rules are pure (`src/styles/rules.ts`, `tests/style-fixes.test.mjs`); the
chrome half is `src/background/styles.ts`. Three guardrails, and none is to be relaxed to make a fix "just work":

1. **CSS only.** The value becomes a constructed style sheet (`document.adoptedStyleSheets`, `src/engine/style-sheets.ts`)
   and is never evaluated. There is no JavaScript path, on purpose (the AGENTS.md ground rule and the store's MV3 policy
   both say so).
2. **Bounded.** 64 KB per site in total and at most 20 fixes per site. `tab` fixes live in `chrome.storage.session`
   (one list per tab, gone with the tab) and keep the origin they were written for, so a fix made for one site never
   styles whatever else the person opens in the same tab; `site` fixes live in `chrome.storage.local` (`bz_styles`,
   per origin). Nothing leaves the computer, and the CSS text never reaches the activity log.
3. **The person's controls stay visible.** A selector naming a BrowserZap overlay host (`data-browserzap-*`) is
   refused; every overlay host pins its position, stacking and visibility inline with `!important`
   (`src/engine/overlay.ts`); and CSS that changes how `<html>` itself is shown is taken out at once and refused (the
   hosts live under it, and `[lang]` or `:not(div)` match it without naming it). Without all three, a "fix" could hide
   the Stop pill or an approval card. The host's `display` is pinned the same way after a screenshot (`restoreHost` in
   `overlay.ts` sets `block !important`; removing the property would hand it back to the page), and the selector guard
   reads the CSS as tokens (strings, comments and escapes), not as rules, so no nesting or quoting hides a name from it.

**How a fix reaches the page (changed 2026-11-05, found in the owner's Chrome).** The first build inserted fixes with
`chrome.scripting.insertCSS` as `USER` styles, which lose to every normal page rule, so `.tabs { flex-wrap: nowrap }`
did nothing on browserzap.com; `AUTHOR` styles still lost ties (Chrome cascades injected sheets before the page's); and
adding `!important` to every declaration made them win but broke what CSS authors expect (inheritance, the page's inline
styles, a deliberate `!important`). A fix is now a constructed sheet adopted by the document, as DevTools'
inspector-stylesheet is: after the page's sheets, normal cascade, unchanged CSS, CSP-proof, no debugger. Do not go back
to `insertCSS` or to added `!important`. `style_apply` reports each rule's effect so a fix that loses is visible.

A site fix is synced on every completed navigation (`chrome.tabs.onUpdated`), because Chrome cannot register
dynamically written CSS as a content script — that would need a permission (and a store review) for a mechanism this
small. Settings → Style fixes is the only place a fix is turned off or removed by the person; the service worker
follows the storage change (`restyleTabs`). No safety control depends on a style fix.

## D-0.9-2 · The settle before an action waits for the page's own documents and data only (2026-12-09, owner, perf wave 1)

Before a click, fill, select, key press or scroll, the settle (ADR-007 §Revision: settling, D-34) waits for the page's
**main frame** to have no `Document`, `XHR` or `Fetch` request in flight for 500 ms (`SETTLE_TYPES` in
`src/actions/network.ts`). Scripts, stylesheets, images, fonts and requests of embedded frames (ads, players) no longer
hold it: on busy sites they kept restarting the quiet window while the control the action needed was already usable.
A lazily loaded script that renders the control does not hold the settle either; the target wait (which runs in
parallel and polls the page) still waits for the control itself. Diagnosis (`likelyCause`) and `requestsStarted` still
see every tracked type. Do not widen the filter back to every type without a measured case: it costs every action on
a busy site. Owner decision on REVIEW-1 N-5.

## D-0.9-3 · A press the hit guard never saw is not a click without other evidence (2026-12-10, perf wave 1, V3-1)

A trusted click arms the in-page hit guard (`src/engine/hit-guard.ts`) before the press. Each click attempt arms it
under its own id, and ids only grow (time-based, so also across a service-worker restart). The page ignores an arm
with an older id, and a disarm or read with another attempt's id does nothing to the current guard, so the late aim
or disarm of a refused attempt can no longer end or replace the guard of the retry that follows it.

After the press, the guard's answer decides:

- `hit`: the press reached the target (or its label, click proxy, or an element inside it, also through a shadow
  root). The click is confirmed.
- `blocked`: the press was cancelled. Nothing was clicked, and the click is looked up again (R1-05).
- `waiting`, or no answer while the page is still there (a busy page): the concluding read asks again with the same id.
- A navigation that tears the page down while the guard is asked: the press reached something real. Confirmed.
- `none` (the guard expired, was replaced or disarmed, or never saw the press), or still not `hit` at the concluding
  read: the click counts only with other evidence that it acted. That evidence is a navigation or address change, a
  change in the target's own state, a met expectation, an opened dialog, added or removed controls in the change
  report, or a main-frame document load or writing request. A plain DOM change or a GET request is not enough, because
  a sliding drawer or a poll changes the page on its own. With evidence the result stays `ok` and carries
  `evidence.pressUnseen: true`. Without it the call fails with `POSTCONDITION_NOT_MET`, `clickDispatched: true` and
  `pressUnseen: true`. The call is not retried by itself: the press may still have arrived unguarded, so a second press
  could act twice. The agent checks with `page_inspect`. Under AU-08 a workflow repeats only a reversible step with no
  request (`click_no_effect`).

What the guard counts as the target is unchanged, so labels, click proxies, shadow roots and icons inside buttons are
still `hit`. A click at an `offset` and the in-page fallback arm no guard and are not affected.

## D-0.9-4 · The Stop pill's step-aside has a limit; the approval card's and Done's have none (2026-12-18, audit 2b)

Every trusted press the agent sends first makes our overlay parts take no pointer events near the press for about 1.2 s
(`pointerYield`, and the trap in AGENTS.md), so the agent's own click can never land on Stop, the approval card
or Done. Pressed again and again beside the pill, that made Stop unclickable for as long as the agent liked.

For the Stop pill only: once the pill has been pass-through for 2.5 s without a break, it is pressable for the next
0.6 s whatever the presses (`STOP_DEAD_MS`, `STOP_LIVE_MS` in `src/engine/indicator.ts`). A press that lands on it in
that gap presses Stop, which only ends the agent's own run: the safe way round, and the person can always stop within
about 3 s. The approval card and Done decide something for the person, so a press landing on them in a gap would let
the agent approve itself or take control back: they keep the unbounded step-aside. Do not give them a limit, and do not
add a limit to the pill's single-press window (a click is still never routed to Stop). Tests:
`tests/overlay-parts.test.mjs` ("SEC-C1 / 2b").

## D-0.9-5 · BrowserZap Pro is retired; everything is free under one licence (2026-12-23, owner)

BrowserZap runs on the person's own computer and we host no service for it, so there is nothing to charge for. Every
feature ships free under AGPL-3.0-only: batch and background runs, history, reports, and whatever comes next.

- Do not add a paid tier, licence keys, activation or a feature gate. ADR-006 records the same for the code.
- One licence file, `LICENSE`, at the root. The MIT notice of Open Browser Control stays in `THIRD_PARTY_NOTICES.md`: its
  licence requires that. Lint INV-8 checks both.
- Older ADRs, release notes, submitted store listings, reports and `docs/archive/` still mention Pro. They are records of
  their time and are not edited.

## D-0.10-1 · Human-only Bypass Mode is browser-session scoped and keeps Block, payments, passwords, Stop and risk intact (2026-12-26, owner)

By owner request, Settings → Permissions includes an explicit **Bypass mode (allow prompts)** toggle (`src/permissions/bypass.ts`,
`src/background/bypass.ts`) for unattended agent runs. It refines D-0.8-12 without breaking any public BrowserZap promise:

1. **Browser-session only (`chrome.storage.session`).** Bypass Mode automatically resets to OFF when Chrome closes, and
   also supports optional auto-reset timers (30 minutes, 2 hours).
2. **Human-only toggle.** Only `settings.html` and `sidepanel.html` (`isOwnExtensionPage(sender)`) can write
   `set_bypass_mode`. No MCP tool, bridge message or page script can enable or extend it.
3. **Hard guarantees never bypassed.**
   - **Block always wins** (`resolvePermissionDecision` checks `permissionFor` before Bypass Mode): any category set to
     `Block` stays blocked even while Bypass Mode is ON.
   - **Payments always ask (or stay blocked).** Bypass Mode has no payment bypass option.
   - **Passwords, one-time codes and card numbers are never typed by an agent.** Bypass Mode has no sensitive-field
     bypass option, so secrets cannot be typed or accidentally stored in a workflow file.
   - **Stop, risk and non-approval guards stay intact.** The Stop pill (`D-0.9-4`), Chrome Cancel, tab isolation,
     `BROWSERZAP_ALLOWED_ORIGINS`, CAPTCHA/MFA hand-off, and `upload-guard.js` local-secret blocks remain active.
     `evidence.risk` is always set on consequential actions (including `browser_press_key` text/Enter submits), so
     workflow replay (`resolvers.js`, `workflow-runner.js`) still never auto-retries consequential commits.
4. **Unmistakable visibility.** Active Bypass Mode shows an amber indicator pill on controlled pages (`BrowserZap · Bypass ON`),
   an amber `ALL` toolbar badge, a persistent side-panel warning bar with one-click **Turn off**, and `evidence.allowedByBypass: true`.

## D-0.10-2 · Bounded cancellable poll for spreadsheet cell-editor activation (2026-12-26)

Web spreadsheets (Excel Online, Google Sheets) switch from Ready mode (cell selection) to Edit mode asynchronously
after the first printable keydown, and commit/advance to the next row asynchronously after Enter. Because Excel Online
renders its grid inside a cross-origin Office iframe (`*.officeapps.live.com`) whose DOM is inaccessible to the outer
page engine, there is no observable DOM condition for Excel's inline editor readiness.

Alongside ADR-007 ("no blind fixed sleeps"): `typeTrusted` (`src/actions/input.ts`, 50 ms budget) and multi-line typing
in `doTypeText` (`src/actions/keyboard.ts`, 60 ms budget) use a bounded, cancellable `poll(..., { sleepFirst: true, signal })`
that observes the page's mutation counter: same-origin Google Sheets exits early as soon as the cell editor mutates the
DOM, cross-origin Excel Online settles within the 50–60 ms cap, and cancellation aborts immediately.
