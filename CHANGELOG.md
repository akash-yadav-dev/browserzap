# Changelog

## 0.8.0 (internal)

- **One agent, several tab groups (workspaces).** Opening the BrowserZap panel on a tab, with one agent connected,
  adds that tab to the agent's session as a new workspace: its own Chrome tab group labelled "<agent> · <site>", up to
  4 groups per agent. The agent is told and switches to it with `browser_switch_tab`; `browser_list_tabs` marks it
  `role: "workspace"` with its label. Workspace tabs are the person's: never trimmed, kept when the agent ends, and
  handed back when their panel closes.
- **Several agents at once.** With more than one agent connected, the panel asks which agent a tab is for. Each agent
  sees and acts only in its own groups; another agent's workspace is refused (`PERMISSION_REQUIRED`).
- **Sharing a tab with the one agent at work moves it there** ("Work here"): the agent is told once, then works there;
  its own tab stays. Panels on other tabs name an agent busy elsewhere, with Show.

**Internal only.** Built and installed from the checkout for the owner's own use; never published to npm, the
Chrome Web Store or the website. The next public release is 1.0.0.

- **The on-page Approve once / Deny card never covers a form field** (B-01). It goes beside or below the marked
  element when the space above is taken, choosing the first spot that covers no other input or control (and, on a
  very tight page, the spot that covers the least). Every safety rule is unchanged: trusted clicks only, out of the
  tab order, out of the agent's reach, and `approveStepAside` still moves it out of the way of an agent's own click.
- **A click that started a request keeps watching for a late navigation** (B-02). A form POST in a background tab
  can move the page just after the visible change settles; the result now reports `navigated: true` after a short
  bounded follow (`NAVIGATION_FOLLOW_MS`, a poll, never a sleep) instead of understating what happened.
- **Every tab whose side panel is open is marked ON in the toolbar, even before an agent connects** (B-03). The mark
  is the per-tab badge, not a tab group: no tab is moved or grouped, and a group stays the session's own.
- **Two sessions in two tabs stay apart** (B-04). An end-to-end test drives two real MCP clients concurrently,
  interleaving navigate, fill, chat, approval and click in two tabs; every call, page, approval and side panel stays
  in its own tab.
- **Two copies of the extension are called out** (B-05). Two different extension ids connected at once (the store
  build and a developer build) make the panel warn and say to turn one off in `chrome://extensions`. Unnamed
  profiles now get a number that is never reused, so two "Profile 2"s cannot exist.
- **Chrome's "started debugging this browser" bar is explained on first visit** (B-08): what it is, and that
  pressing **Cancel** on it stops the agent.

## 0.7.0 — public launch

BrowserZap is public: free, and installed from the Chrome Web Store.

- **The extension comes from the Chrome Web Store:**
  <https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe>. Chrome keeps it updated. There is no
  folder to load and no Developer mode.
- **The npm package no longer includes the extension.** `npm install -g browserzap` brings the bridge, the native
  messaging helper and the MCP server — not `extension/`. `browserzap setup` prints the store link when the extension
  is missing, and `--extension` (a developer option) now says so instead of installing nothing.
- **The helper accepts only the store extension by default.** `browserzap setup --dev` adds a developer's unpacked
  build to the allowed ids and remembers the choice; a plain `setup` goes back to store-only and says so.
- **`browserzap doctor` works on an npm install** with no bundled extension: it names the store id and passes.
- **The bridge knows which extension it is talking to.** `hello` carries the extension's version, `browser_status`
  shows it, and a store build older than the bridge gets a notice — never a refused connection. Chrome updates the
  extension on its own; to update now, open `chrome://extensions` and press **Update**.
- **A new side panel, built to be understood on first sight** (Preact, still compiled locally with Tailwind):
  - **Chat** shows what the agent does in this tab as a conversation, and a first-visit guide in three steps with
    prompts to copy. **Workflows** holds saved tasks. The Comment tab is gone: **Point at page** at the bottom of the
    panel does the same.
  - **Notes reach the agent sooner.** Every tool result now tells the agent that notes are waiting until it calls
    `feedback_get` (it used to be `browser_status` only).
  - **Take over / Hand back** replaces the Collab/AI/User switch. Approvals and "Your turn" hand-offs sit at the
    bottom, always in reach; a decision waiting in another tab says so with a **Show** button.
  - A half-typed hand-off note is no longer wiped while the agent works, and the conversation stops jumping to the
    bottom while you read further up.
- **Give your agent the tab you are on.** **Let the agent use this tab** in that tab's panel: the agent's next request
  works there instead of opening a new tab, and an agent already working sees it in `browser_list_tabs` (role
  `shared-available`) and can `browser_switch_tab` to it. An agent never takes a tab nobody shared. A shared tab stays
  yours: when the session ends it is kept, not closed.
- **Chrome's "BrowserZap started debugging this browser" bar no longer flickers between steps.** BrowserZap now lets go
  of a tab after 5 minutes without an agent action (was 60 s), and still at once when the session ends, when you take
  over, hand off or close the panel.
- **The panel says "Connecting…" while Chrome wakes BrowserZap up**, instead of "offline".
- **The side panel belongs to one tab.** It opens where you click the toolbar icon (and is available on the agent's
  tabs) and hides when you switch to another tab. The toolbar badge reads **ON** only on tabs BrowserZap controls, or
  the number of decisions waiting there.
- **Closing the side panel hands the tab back.** Comment mode ends (it used to come back on every reload), a recording
  is dropped, and an agent working there lets go of the tab: it leaves the group, stays open as it is, its overlays go
  and the debugger detaches. The agent's next page action is told the person took the tab back.
- **An existing upload is detected** (#65): `file_upload` reports the file already on the input instead of asking for
  a second approval, and tells the agent to ask before replacing it.
- **Comment screenshots show context** (#66): each element crop now includes the surrounding page instead of a tight
  cut-out.
- No new tools and no new permission; the protocol stays 4, and approvals, hand-off and Stop stay free.

## 0.6.1 (2026-10-30)

The changes from three real-Chrome runs in the owner's own browser (docs/archive/REVIEW_LATER.md, K-7…K-10). Checked in the
owner's Chrome: `npm run check:chrome` 9/9, approval through the page card, the test tab closed at session end.

- **No more tabs left behind.** The tab group is the contract: while the agent is connected its tabs stay open in the
  BrowserZap group, and when the session ends **every tab still in that group closes — including the one on screen**.
  Before this the active tab of the focused window was kept and ungrouped, so every run left a duplicate tab and
  repeated runs piled them up (K-7). A tab you drag **out of** the group is yours and stays open. The one other
  exception is a hand-off you were actually typing in (or a page that moved while it was open): that page is kept,
  ungrouped, and closed never.
- **A note instead of silence.** On a tab kept that way, a short dismissal note says *"The agent finished — this tab is
  yours."* It goes on its own after a few seconds (K-10).
- **Approve on the page.** A consequential action now draws an **Approve once** / **Deny** card beside the element it
  marks, so the side panel never has to be opened by hand — Chrome will not open it on its own, which is why the ringed
  button looked like the thing to press (K-8). The card, like the Stop pill and Done, acts only on a real click, is out
  of the tab order and out of the agent's reach (it steps aside when the agent's own click is due to land there), and
  the extension re-checks the approval is still pending for that session and tab. The toolbar icon is badged while a
  decision or a hand-off waits, and cleared after. The side panel's **Approve once** still works.
- **The "Your turn" card says what happens next.** It now reads *type here, then press Done — don't submit the form; the
  agent continues after you press Done*. If the page moves while the hand-off is open (a login redirect, or you submit
  the form yourself), the card on the new page says the page changed and **Done** still hands control back (K-9).
- `npm run check:chrome` puts every instruction on the page it is about, not only in the terminal, and says explicitly
  to press **Approve once** on the card next to the button — or in the side panel — and not the page's own button.

## 0.6.0 (2026-10-30)

A replay now waits for what the step is actually blocked on, and retries that step instead of going back.

- **The resolver engine.** When a step fails, or a click lands but changes nothing, BrowserZap works out what it is
  waiting for — a slow request, a spinner, a target that is not usable yet, a target that has not appeared — waits for
  exactly that, then retries the **same step**. Up to twice per step and 45 seconds of waiting, inside the run's own
  limit. A failed step is never replayed from step 1 unless that is where it failed.
- **Clicks are still never repeated blindly.** A consequential click (submit, pay, delete, or one that needed your
  approval) is never retried. A click is retried only when it provably did not happen, or when it was reversible,
  changed nothing at all **and started no request**. A click that started a request is never clicked again.
- **New wait conditions:** an element is usable (visible, enabled, uncovered and not moving), a spinner or "Loading…"
  is gone, the page's network is quiet, or a specific request has answered. A 4xx/5xx answers at once instead of
  waiting. A dashboard that refreshes itself every few seconds no longer looks busy forever, and analytics traffic is
  ignored.
- **Learns each step.** After three runs a step's wait budget comes from what it usually needs; a blocker it hit in
  at least 60 % of its **last 10 runs** is waited for *before* acting, and one that stops happening stops being waited
  for, so a site that was fixed is not slowed down; a wait that never helps is skipped there. You can override with
  `patience` (`fast`/`normal`/`patient`) or `maxWaitMs` on a step. The saved workflow is never changed automatically;
  hints appear in the run result.
- **Remembers what a step produced.** The recorder saves the dialog that appeared, the request the step started
  (method plus a path with ids replaced by `*`) and how long the page took to settle. On replay a step is done when
  that is there, waiting at most the settle the recording measured (or your `maxWaitMs`) — a bounded check that ends
  as soon as the evidence appears, never a pause. Never a value, a query string or page text.
- **Re-run failed resumes at the step that failed** when the page has not moved since the last verified step;
  otherwise at the nearest earlier page load. It first checks, with a short bounded wait, that the failed step's
  target is really on the page now — a page that moved goes back to the page load, and a workflow with no page load
  of its own fails that set with `RESUME_UNVERIFIED` rather than acting on a page nobody checked. The batch summary
  says how many sets resumed.
- No new tools and no new permission: still 34 tools, and the bridge stays loopback-only and authenticated.

## 0.5.5 (2026-10-30)

Comment mode, debugging tools, files, Edge and WSL, a much better doctor, and the Chrome Web Store build. Known items to review are listed in docs/archive/REVIEW_LATER.md (upload approval visibility, a file the person picks themselves, a download re-test, wider Comment screenshots, a calmer side panel).

- No more stuck file dialogs: when the agent clicks a page's "Choose file" control, no Windows file picker opens; the result says the page asked for a file and to use `file_upload`. Your own clicks open the picker as usual. If Chrome is set to ask where to save each download, `browserzap doctor` and `browser_downloads` say so and how to turn it off (an extension cannot skip that dialog).
- Messages for people who installed from npm: the side panel, the extension and the agent no longer point to source-only commands (`npm run health`, `npm run bridge:restart`, …) but to `browserzap doctor`, `browserzap restart-bridge`, `browserzap --print-token`. When a bridge from another install holds the port, the side panel now says so and shows the fix instead of staying grey.
- Agents are told about Comment mode, console/network, downloads and uploads when they connect.
- The helper accepts the Chrome Web Store build of the extension (id bbnmhaonicbmljhbahimpgfafbjoijpe) as well as the unpacked one; setup and the README point to the store listing first (in review).
- Fixed: with `BROWSERZAP_PROFILE` set to a profile name such as "Work", auto-launch asked Chrome for a profile folder of that name, which made Chrome create a new, empty profile. It now opens the matching profile (looked up in Chrome's profile list), or Chrome's last profile when there is no match.
- **Downloads**: a click that starts a download now says so ("It started a download: invoice.pdf"), and the new `browser_downloads` tool lists what was downloaded during the session — name, size, full path, still downloading or complete — and can wait for a download to finish. No new extension permission; set `BROWSERZAP_DOWNLOAD_DIR` if Chrome saves somewhere other than your Downloads folder.
- **`file_upload`**: your agent can attach a file from your computer to a site's "Choose file" input, including the common kind hidden behind a styled button. You approve that exact file (name and size) in the side panel every time; `BROWSERZAP_UPLOAD_DIR` can limit uploads to one folder.
- A screenshot of an element with no visible box now says so instead of failing with an internal error.
- **WSL**: use BrowserZap from Claude Code running inside WSL. The agent starts the Windows helper through interop (claude mcp add browserzap -- cmd.exe /c browserzap); setup prints the line when the machine has WSL, and starting BrowserZap inside WSL explains what to do instead (docs/WSL.md).
- **Microsoft Edge**: `browserzap setup` registers the helper for Edge as well as Chrome (Windows registry; the Edge folders on macOS and Linux), and `browserzap doctor` checks it. Edge installs Chrome Web Store extensions and loads the same unpacked folder with the same id. Not yet tested in a real Edge; auto-launch still opens Chrome.
- **Comment mode** (free): in the side panel press **Comment on this page**, click elements, write what should change, add images, and send every note to your agent at once. The agent reads them with the new `feedback_get` tool: the element, its component and source file on development builds (React, Vue, Svelte, Angular) and a screenshot with password and card fields covered. Saved only on your computer (docs/COMMENT_MODE.md).
- `browserzap doctor` now explains three silent ways the side panel stays grey: the helper launcher points at a Node that is gone (after switching Node with fnm, Volta or nvm), a Chrome enterprise policy blocks the helper or the extension, or a bridge with a different pairing secret holds the port. New `browserzap restart-bridge` replaces that bridge.
- **`page_console` and `page_network`** (free): your agent can read the page's console messages (logs, warnings, errors, uncaught exceptions, failed loads) and its requests (status, timing, size, failures) while it debugs your app. Headers, cookies and bodies are never read; other sites' URLs lose their query string.
- The extension zip on each GitHub release is ready for the Chrome Web Store: it leaves out the manifest `key`, which the store refuses (`npm run package:store` builds it locally).
- The helper can let in a second extension id, for the Chrome Web Store build, next to the Load-unpacked one; `browserzap doctor` checks both once it is set.

## 0.5.0 (2026-10-29)

- Chrome's "BrowserZap started debugging this browser" bar now goes away: when the agent ends, when you take the tab (Stop or a hand-off), and after the agent has not used the tab for a minute. It comes back only while the agent works (D-35).
- No more piles of tabs. An agent works in one main tab and closes the helper tabs it opens for side trips (new tool `browser_close_tab`); tabs a site opens from the agent's tab count as helpers. At most 5 tabs while it works, 3 once it is idle, and **none** after the agent ends or its connection is lost for 30 s. A tab you are looking at, or drag out of the BrowserZap group, is never closed (D-36, D-38).

## 0.4.0 — first public release (2026-10-28)

The first version published on npm (`npm install -g browserzap`, then `browserzap setup`).

**What you get (free)**

- Your AI agent (Claude Code, Codex CLI, Cursor or another MCP client) works in your own Chrome tab, with your logins.
  Every click and fill targets exactly one element; ambiguity stops the step and says why.
- Approvals for submits, payments, deletions and posts; the agent never types passwords, one-time codes or card
  numbers. You take over at any time with **Stop**.
- One-command setup: the helper is registered for your Windows user, the extension connects with no token, and your
  MCP clients are configured after you say yes. If Chrome is closed, the first browser request opens it.
- Saved workflows (up to 10 on the free plan): record a task once, replay it with new values, every step re-checked.
  Replay waits for slow sites, recognises a site's own error page, can pause before a step, and retries a group of
  steps once the page has settled.
- `browserzap run <workflow> --params row.csv` runs a saved workflow from a terminal without an agent.
- Tested on real sites (Wikipedia, GitHub, DuckDuckGo, httpbin): names keep a counter badge as its own word
  ("Issues 94"), and a chart drawn as progress bars is no longer mistaken for a page that is still loading.
- When a replay has to retry from inside a dialog that has since closed, it reopens the dialog instead, and a failed
  run reports the step that first failed.

**Pro (coming soon)**: one workflow over many rows, unattended, with a report of what needs attention; background
runs; re-run failed; workflow history and run reports. Safety controls are never part of Pro.

**Limitations**

- Windows 10/11 only; Google Chrome only. macOS and Linux are not supported yet.
- The extension is loaded with *Load unpacked* from the folder `browserzap setup` prints, until the Chrome Web Store
  listing is approved.
- Node.js 22 or newer is required (24 recommended).
- `chrome://` pages and the Web Store cannot be automated. Canvas apps, some custom widgets and cross-origin frames may
  need you to do the step.
- In a background tab, clicks are made inside the page; a site that requires a real user click needs the tab in front.
- Risk detection is heuristic; approvals exist for that reason.
