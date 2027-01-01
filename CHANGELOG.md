# Changelog

## Unreleased

## 0.9.4 — internal workflow trial (2027-01-01)

Local builds only. The public version remains 0.9.3.

- Repeated clicks under Stop wait for the person’s 600 ms window before aiming. A disclosure that stays closed now reports its unchanged state.
- Verified accordion clicks can return sooner after a background POST. The next action still checks for delayed navigation.
- Opening an English help question in a recognized accordion, native disclosure or link to a heading can proceed
  without approval, even when the question mentions payments or deletion. The page and side panel explain the possible effect.
- Click and Enter checks include external form buttons and POST overrides. BrowserZap stops if a direct click target
  changes risk during the final check.
- New workflow reports keep step numbers and diagnostic codes. Target details, error messages, screenshot paths
  and custom row labels stay in the live result. Previously saved reports are unchanged.

## 0.9.3 — two modes, a new look, spreadsheet typing and safer defaults (2026-12-28)

- **Two modes, and you can ask for one.** In **default mode** your agent asks before it submits, sends, deletes or pays. In
  **bypass mode** it goes ahead, logins included, except for payments. Tell your agent which one you want: it asks for that mode before it starts
  (`browser_set_mode`), and for bypass mode BrowserZap asks you to confirm in a small window. The mode then holds for that task.
  Your agent cannot change it halfway, and a no is not asked again. The side panel always shows the mode, and its switch wins.
- **Your agent waits for you.** When a step needs your OK or says **Your turn**, the agent's call now stays open until you press
  **Approve once**, **Always allow on this site**, **Deny** or **Done**, and then goes on by itself. Before, it asked and came back
  at once, so an agent that ended its turn there never saw your click. One call waits for up to 58 seconds and the agent is told to
  keep waiting after that; if it has stopped anyway, BrowserZap tells you, and your OK still counts for five minutes.
- **"Your turn" never covers the field you have to fill.** On a small window the card moves to the top when that field is under it.
- **An OK is for one button on one page, once.** The question is now remembered with its row or section, its page and its tab. An OK
  your agent has not used yet ends when you take over the tab, when you set that kind of action to Block, or when the page changes.
- **Nothing is pressed for an agent that has gone.** When its connection drops, a call that was waiting for you is cancelled.
- **Taking over holds through a restart of the extension**, from the moment your agent is told that you have the tab.
- **Pressing the same button again is seen as a change.** A counter such as "Add one" was reported as "no page change" from the second
  press on, which could make an agent or a workflow press it once more.
- **A new look, light and dark.** The side panel, Settings and the cards on a page share the look of browserzap.com. A card is light
  on a light page and dark on a dark one. The side panel and Settings follow your browser, or pick Light or Dark yourself with the
  button in the side panel's header or in Settings → General. The toolbar icon turns light for
  a dark toolbar once you have opened the side panel or Settings.
- **A smaller approval card**, the same as on browserzap.com: what will be pressed, on which site and where, **Approve once** and
  **Deny**. **Always allow on this site** is a red, underlined link under them, because it is the one that stops the questions.
- **Bypass mode signs in for you.** The agent can type a password or a one-time code you gave it, so a test with a local login runs
  without stopping. In default mode those fields are still yours. Card and bank fields are never typed by an agent, in any mode, and
  a password typed in bypass mode is never kept in a recorded workflow.
- **Payments are recognised in more languages** (German, French, Spanish, Italian, Portuguese, Dutch, Hindi, Chinese, Japanese and
  others), and the button of a form that takes card details counts as a payment whatever it says, also when the form does not tell the
  browser that its fields are for a card. "Book now", "Start my subscription", "Cash out" and refunds count as payments too.
- **The page asks again after an earlier hand-off.** When the agent carried on without checking that you had finished one, the next
  field that needed you was refused without asking you.
- **Bypass mode for every agent, off by default.** Settings → Permissions has a switch that lets agents act without asking you each
  time. Only you can turn it on, and it ends when Chrome closes or after 30 minutes or 2 hours if you choose a timer. Anything you set to **Block** stays
  blocked, payments still ask, and card details are still yours to type. While it is on, the
  page, the toolbar badge and the side panel say so, and the side panel can turn it off.
- **Typing rows into a spreadsheet.** In Google Sheets, BrowserZap waits briefly for the cell editor to open after the first key, and
  between rows, so letters and rows are not lost. Shifted keys now send the right base character. Excel Online is recognised in the same
  way; that part is new and has not been checked on the live site yet.
- **`browser_press_key` accepts F1 to F12**, for example `F2` to edit a cell.
- **A press is judged by what it would really hit.** A click, drag or text selection asks for the button that lies under its point,
  not only for the element your agent named. Typed text stops when a line break moves on to another control.
- **`file_upload` works with more upload boxes.** A file field hidden in a tiny box is found, and a file the page takes at once is
  reported as taken instead of missing. A button that sends something is never pressed to see whether it opens a file picker.
- **Dropdown lists built with Base UI and shadcn are listed** and their options can be picked. A dropdown or switch built from a
  button is found by its label ("Pricing"), not only by the value it shows.
- **`select_option` works after a CAPTCHA is solved.** It used to leave the list unchanged.
- **Typed text and Enter that submit a form report their risk**, so a workflow never repeats such a step.
- **Style fixes refuse external addresses and `@keyframes`.** A saved fix that uses them stays in your list, switched off, with the reason.
- **`file_upload` checks the page again after you approve**, and refuses more credential files (AI client folders, Cargo, Composer and
  Maven credentials, `secrets.json` / `.yaml`, `.tfvars`) and Windows alternate data streams.
- **More credentials are redacted in network results**, including GitHub, AWS, Stripe, Slack and Google keys, one-time codes and SAML
  responses. A HAR over the size limit is left out of the result instead of being returned whole.
- **Less repeated work on large pages.** Clickable regions, open dialogs and Chrome's preferences are cached for a short time.
- **Stop and handoffs survive a worker restart even with more than 20 active sessions.** Starting another session no longer evicts the oldest saved control state.
- **Reset reports incomplete emulation cleanup.** If Chrome refuses a change, you can retry the remaining conditions. A failed zoom reset stays visible after debugger detach.
- **Background batches send their completion notice before disconnecting** when the client closes its input during a run.
- **On Windows, both uninstall commands honor `--no-registry`.** This includes the legacy `--uninstall` flag.
- **One licence file.** BrowserZap is AGPL-3.0-only. The MIT notice for the Open Browser Control code it started from is now only in
  `THIRD_PARTY_NOTICES.md`; the duplicate `LICENSE-UPSTREAM` is gone from the package and the extension.
- **The extension carries the licence texts of what it bundles** (Preact, Lucide, Tailwind CSS, webpack, the Inter font) in `licenses/`.
- **No paid plan.** BrowserZap Pro is retired: every feature is free.

- **The agent's tabs all close when its task ends.** If one of them had just been closed (by you, or by the site), Chrome stopped
  at that tab and the agent's remaining tabs stayed open. Each tab is now closed on its own.
- **`page_har` measures its size in bytes.** A capture with much Chinese, Japanese, Arabic or similar text could pass the size
  limit and then be refused by `save: true`. The oldest requests are now left out so that it can be saved.
- **Less work in the extension's background page.** Starting Chrome with many tabs read all saved conversations once per tab
  (about 0.7 s for 150 tabs); it now reads them once. Style fixes are read and checked once, not on every page load of every
  tab (a store of 8 sites with 6 fixes each took 32 ms per read, twice per navigation), and a fix saved from Settings or by the
  agent still applies at once. Ending a task clears every emulated condition together instead of one after the other, so a
  Chrome that does not answer holds the end for one time limit, not one per condition. The side panel's updates no longer
  write the comment screenshots and the log out again when only the activity line changed (4 ms down to 0.04 ms with four
  screenshots), and the panel skips a second redraw when its tab group has not changed.
  Small records the extension kept for good (a queue per tab, tab-group labels, cleared verification pages) are now dropped or capped.
- **The approval card no longer slows a busy page.** Placing the card measured every control on the page once per candidate spot (over a
  second on a page with thousands of controls, and again on every scroll). It now measures them once per placement and places at most once
  per frame; where the card goes is unchanged. A screencast that failed to start in a hidden canvas editor can also no longer be stopped
  early by the failed attempt's old timer. Snapshots read a page's text for the error-page check only when a 5xx makes it count.
- **A web page can no longer open the bridge's socket, or pair with it on a fresh install.** The bridge accepts a connection
  only for a loopback `Host` and with no `Origin` (every Node client) or a browser-extension `Origin`. A page you merely
  visit, or a rebinding host name, is refused before it can ask for the pairing token. The extension, the MCP server,
  `browserzap doctor` and the native host connect as before, and a profile that already paired re-pairs as before. Sockets
  that have not said hello are limited to 16 and to 64 KB per frame.
- **Windows helper programs run from the system folder.** `tasklist`, `taskkill`, `netstat` and `cmd.exe` (used when
  `restart-bridge` or `doctor` need them) are started by their full System32 path, as `reg` already was, so a file of that name
  in the folder the server was started in is never run. `doctor` refuses to start an MCP client command whose arguments hold
  a `%` or a quote that `cmd.exe` cannot pass safely, and says so.
- **`file_upload` refuses more secrets.** Browser profiles on macOS and Linux (Chrome, Chromium, Edge, Brave, Firefox),
  Keychains, Windows Credentials, Protect and Vault, `~/.config/gh`, `.pgpass` and `.bzkey` files join the list; BrowserZap's
  own folder is recognised through a symlink or a trailing slash. A file named `..notes.txt` inside the upload folder is no
  longer taken for one outside it.
- **A Chrome profile can only answer for its own sessions.** With two profiles connected, one profile's extension can no
  longer send a result or an event to a session that works in the other, or end that session's call.
- **A saved comment batch cannot point outside its folder, and its page URLs carry no credentials.** File names read back
  from `batch.json` must be ones BrowserZap wrote, and a `user:password@`, a token, key, session or password in a stored
  page URL (query or fragment) is replaced by `[redacted]`. Ordinary queries stay.
- **Saved files are written safely.** Comment batches and profile names are written to a temporary file and renamed, so a
  crash cannot leave half a file; profile names for ids such as `__proto__` or `constructor` are ordinary names.
- **Workflow results keep placeholders.** The summary, error and next action of a stopped run show `{{name}}` where the page
  repeated a parameter value, so the "last run" the side panel keeps holds no value. A parameter that fills a sensitive field
  (a password, a code) can no longer have a default stored in the file, and the log shows a template URL without
  `user:password@`. Step arguments nested more than 8 levels are refused.
- **`browserzap uninstall --purge` needs proof.** A folder is deleted only when it holds `bridge-secret` or
  `paired.json`; `logs/`, `runs/` or `workflows/` alone no longer count. `browserzap restart-bridge` stops a process only
  after confirming it is a BrowserZap bridge (an old or differently-keyed one still is), and leaves any other program on the
  port alone.
- **The agent's own clicks can no longer press the approval card, the hand-off "Done" or "Stop".** The card's buttons
  asked the page to take pointer events themselves, so the step-aside that protects Stop did not cover them. They now
  follow their card, and every trusted press the agent makes (a click, a drag, a text selection, a caret click, a file
  chooser) first asks the page to move all three out of the way and is refused when the page does not confirm. A card
  redrawn during that moment stays pass-through, and two clicks in a row no longer end the step-aside early.
- **After a screenshot the approval card and the hand-off prompt come back with their pinned `display`.** They used to
  lose `display: block !important`, so a page rule such as `div { display: none }` could hide them afterwards.
- **`field_fill` on a checkbox asks like a click on it.** A box named "Delete my account", or a consent such as "I accept
  the terms", needs Approve once before it is set (repeat the call with `approvalId`; `form_fill` says so too). A box that is
  already as asked changes nothing and asks nothing, and a box the page replaced while the call waited is not set.
  A recorded workflow stops at such a step and continues with `startAt` and `approvalId`.
- **Space, Shift+Space and Enter on a custom button ask when a click on it would.** `browser_press_key` with Space on a
  focused "Delete account" button, a "Delete my account" checkbox or a `role="button"` element asks first, and
  `text` containing a space is refused while such a control has the focus. Spaces in text fields, text areas and
  editors are untouched, and so is a scrollable region, a `role="application"` board or any focus stop that is not a button (a custom control counts only with a pressable role, a click handler or a pointer cursor). After an approval the focus is read again, and a key approved for one control is never pressed
  on another (STALE_SNAPSHOT). A drag re-measures its drop target after an approval too.
- **A card or panel row older than five minutes decides nothing.** "Always allow on this site" can no longer be saved from
  a stale approval.
- **Style fixes: the overlay guard cannot be slipped past.** A `;`, `{`, `}` or `/*` inside a quoted string, a CSS escape
  such as `[\64 ata-browserzap-control]`, an `@scope` prelude and a nested rule are all caught now, and `@import` is refused
  (write the rules out in the fix). CSS that only mentions the name in a string or a comment is still accepted. A tab's
  fixes are held to the same 64 KB in total as a site's, and the early-apply path checks the joined text it hands Chrome. The check reads CSS the way Chrome tokenizes it (escapes inside `url(`, a backslash before a line break in a string) and is linear in the size of the CSS; the overlay hosts also pin `clip` and `offset-path`.
- **"Re-run failed" in the side panel resumes at the failed step.** It restarted each failed set at step 1 and re-did the
  steps that had worked; it now probes the failed step's target and continues there, as the agent's `rerunFailed` does.
- **Stopping the bridge no longer waits 30 s.** Closing it started a 30 s grace timer for every agent socket it closed,
  which kept the process alive after the last one. A bridge that is running still gives a dropped agent its grace period.
- **Settings: Save no longer overwrites a change made while it is writing.** Clicking Reset (or editing a field) while a
  Save is still in progress keeps your change as an unsaved change, instead of replacing it with the values that were
  being saved.
- **A click or key press never waits past its time budget.** The watch that looks for the page's reaction used to make
  one last check up to 250 ms after the budget ran out; it now ends on the budget. On the default 1.5 s budget this
  changes almost nothing (about 30 ms) when the page reacts; a click that opens a file picker, where the page shows no reaction and the whole budget is watched, returned in 1.53 s instead of 1.71 s (median of 24 runs each); on a canvas editor (budget 300 ms plus three round trips) a reaction that lands
  more than 300 ms after the click is no longer seen by that call, so read the page again if you need it.
- **One agent can no longer stop another agent's call from failing fast.** A cancel naming another session's call is
  ignored; before, it could leave that call waiting for its own deadline after the browser extension disconnected.
- **A click no longer waits for the page to confirm it stopped intercepting the file picker.** The extension used to
  wait for that confirmation after the click's result was ready. On a page whose main thread is busy that wait was
  measured at about 0.2 s of a 0.9 s click (call time seen by the agent: 0.89 s to 0.70 s median, headless Chrome,
  three runs of ten); when the click opens a JavaScript dialog it was up to 1 s. On an idle page there is nothing to see.
  The `timings.total` in a result does not include this wait, so it does not show the change.
- **The first click or key press after the MCP server starts no longer stalls for about 0.65 s on Windows.** The
  Downloads folder is looked up in the background when the server starts (also under `browserzap run`) instead of on
  the first action.
- **Enter in a web app waits for the requests it starts.** press_key holds, like a click does, while the requests a
  submitting key (Enter, Ctrl+Enter) started are still loading, so a search submitted with Enter returns with its
  results instead of an empty list. The hold is bounded by the same 1.2 s as a click's and needs the page to change
  and then be quiet for 150 ms; ordinary keys (typing, Tab, Escape) do not hold.
- **A call that is cancelled says so.** If closing the session's tabs, the person taking over or the session ending stops a
  call that was still running, it reports CANCELLED instead of sometimes NO_ACTIVE_TAB or another error from the tab going away.
- **`browser_close_tab { all: true }` reports the same fields wherever it ends.** With an extension too old to finish the
  task, `finished`, `closed`, `kept` and the tab ids are now at the top level of the result, as the current build
  returns them (the copy in `evidence` stays).
- **The "this tab is yours" note can no longer be left on a tab.** Showing and hiding it are ordered per tab, so a hide
  sent while the page's script was still being injected no longer runs before the show.
- **One session can no longer cancel, stop or take the call id of another session's call.** Session ids may contain "-", so
  session `a` matched session `a-b`'s calls by prefix. The bridge now forwards a cancel only for the sender's own call and
  refuses a new call whose id another session's call already holds; the extension aborts calls by the session that sent
  them when a task is finished, the person takes over or a session ends. All of it needed a custom session id and the
  pairing token, so the risk was low.
- **A cancelled call that was still waiting for the extension is no longer run later.** Before, a call sent while Chrome was
  not connected and then cancelled was still delivered once the extension connected. The extension also refuses a call
  id that a running call already uses, so a duplicate id can no longer make a running call impossible to cancel.
- **Windows: `reg` is run by its full system path** (the Downloads folder lookup that now starts with the MCP server, the Chrome
  lookup and setup), so a `reg.exe` sitting in a project folder is never run in its place.
- **Taking control survives a restart of the extension's service worker.** Chrome stops an idle worker and starts a new one; it
  forgot who had control, so the agent could carry on after you pressed Stop or Take over, and a hand-off in progress
  vanished. Who has control, an open hand-off and the tabs where you pressed Cancel on Chrome's debugging bar are now kept for
  the browser session, and the first action waits for them. A new session starts with none of it.
- **An agent cannot hand itself back control.** While you have taken over, `task_pause` is refused (`USER_ACTION_REQUIRED`)
  instead of opening a prompt whose Done button gives control back. An agent's own hand-off (a refused password fill, then
  `task_pause`) works as before.
- **`browser_new_tab`, `page_emulate` and `browser_profile_probe` keep to the allowed origins.** A new tab outside
  `BROWSERZAP_ALLOWED_ORIGINS` is refused, `page_emulate` refuses a page outside them (`reset: true` still works), and a probe
  that is redirected off them reads nothing there and answers from the address alone. This needs the matching MCP server (the
  one in this release); an older MCP server sends no list, as before.
- **Credentials stay out of more of what the debugging tools show.** Five-part encrypted tokens (JWE), `Link` and `Refresh`
  headers, `name="value"` pairs with a credential name, `url(...)` in a CSS value (`page_styles`), and a token in the path of a
  request to another site are redacted; so are credentials in the address of the "the tab changed" note. Counts and limits such
  as `max_tokens` or `"tokens": 123` stay readable.
- **Comment mode and recording keep more secrets out.** A card number typed into an editable region is not in the text sent
  with a comment on its panel, the screenshot masks password fields inside a shadow root and `contenteditable="plaintext-only"`
  boxes too, and the recorder no longer keeps a copy of a sensitive field's value.
- **The Stop pill cannot be kept unclickable.** An agent that keeps pressing next to it made it pass-through for as long as it
  liked; it is now pressable for a moment after 2.5 s of unbroken presses. The approval card and Done are unchanged.
- **The approval ring follows its element when you use reduced motion**, and a page behind an open dialog no longer lists
  its headings.
- **Smaller fixes:** the side panel keeps its keepalive connection (it was lost after the first 20 s), Settings no longer
  counts as an open side panel, a run's status pill and the Cancel run button are drawn in readable colours, the panel names
  the port you set instead of 9334, an attach started during a detach is not started twice, a condition set after Chrome
  dropped the debugger is re-attached instead of reported unsupported, a zoom after a device keeps what the conditions need,
  and the Settings page is checked for remote loads like the side panel is.
- **`browser_downloads` with `waitForMs` no longer slows down on a big Downloads folder.** The wait looked at every file
  in the folder four times a second (about 280 ms per look with 3000 files, longer than the interval itself); it now reads
  only new, growing and renamed files while the folder itself is not changing (a file created, renamed or deleted makes it look at everything once). The result is the same.
- **BrowserZap's helpers start faster.** The native messaging host (started each time Chrome asks for the token), `doctor`,
  `setup` and the MCP server no longer load the whole WebSocket bridge just to read the port number: the native host loads
  in about half the time, the others 10 to 25 milliseconds sooner. The host also opens its log folder once per run
  instead of once per log line.
- **A finished side-panel or background batch where every set succeeded no longer keeps its parameter values in memory.**
  They are only held while a "Re-run failed" could still need them.

## 0.9.2 — faster, surer clicks and one-call forms (2026-12-14)

Measured in real Chrome against the 0.9.1 store build: an alert opened after a click is handled in 0.27 s (before:
about 20 s and never answered), a mistyped button name is reported in 1.2 s (before: 5 s), a slow page is usable in 1.1 s
(before: 1.8 s) and a click in a single-page app returns with the new content drawn in 1.2 s (before: 1.7 s). A click on
a page whose main thread is busy takes longer (0.9 s, before 0.3 s), because the click now checks where it lands and
waits for the result. 55 tools, protocol 4, no new permissions.

- **Pages are ready sooner.** `browser_navigate` returns once the page is usable (the DOM is loaded and the network is
  almost idle) instead of giving images and scripts up to 1.5 s more; `waitUntil: "load"` still waits for the load event.
- **A click in a web app returns with its result.** When a click starts requests (an SPA loading a panel), the click
  waits for them, at most 1.2 s, so the agent's next read already shows the new content. The wait is reported as
  `timings.requests`.
- **Alerts opened a moment after a click** no longer freeze the tab: `page_dialog` answers them in well under a second.
- **A missing target is reported fast.** When the page has stopped changing and only near matches exist (for example
  "Submit ord" next to "Submit order"), the click stops after about a second and lists the near matches, instead of
  waiting out the full 5 s.
- **Checks where every click lands.** An in-page guard checks where each press lands; a target that moves under the pointer
  is re-aimed instead of clicking what slid into its place.
- **Fill a form in one call.** `form_fill { fields: [{ target, value }], submit? }` fills text fields, checkboxes and
  native `<select>` menus in order, each through the same checks as a single fill; it stops at the first problem and
  says which fields are left. Sensitive fields still go to you.
- **Close the tab, end the task.** `browser_close_tab` on the main tab, or with `all: true`, closes the session's tab
  group and ends the task; the agent keeps its connection and profile. Before, the group stayed until the client quit.
  With an extension older than this release it answers at once instead of timing out: it closes the helper tabs that
  build can close and says the main tab stays until the extension is updated (the bridge no longer forwards an action
  the connected build would drop unanswered).
- **Right click, double click, Ctrl+click** through `element_click` (`button`, `clickCount`, `modifiers`).
- **A click is `ok` only when it is confirmed.** If the in-page check never saw the press reach the target and the
  page showed no effect, `element_click` now fails with `POSTCONDITION_NOT_MET` and `evidence.pressUnseen` instead of
  reporting a click. A late check from a refused attempt can no longer switch off the check of the retry.
- **Fewer turns.** `task_resume` waits up to 60 s with progress; the profile a client used last in a folder is chosen
  again when it is the only match; a profile probe asks as soon as two profiles match; an approval you give within
  8 s while the side panel is open answers the same call.
- **Smaller and lighter.** Large results (screenshots, HAR) are relayed
  without being parsed; downloads are watched instead of listed per click; screenshots are written asynchronously;
  profile and feedback counts arrive as events.
- **Tool schemas stay inline.** Every element target is written out in full with its own `type`; no `$ref`, which
  Continue with Gemini, Kimi, Claude Code before 2.1.131 and some Cursor calls reject or garble. Shorter parameter
  notes win back most of the bytes: the full list is 53.6 kB (main 52.9 kB).
- **Where the time goes:** results carry per-phase timings (including `prepare`, the read before an action, and `extension`, the time spent in the extension), and `browserzap --logs --timings` prints p50 / p90 per tool.
- **The side panel's "never run" pill** on a saved workflow now meets WCAG AA contrast (4.69:1, was 4.35:1).
- **Works with the 0.9.1 companion.** The extension from the store runs with `browserzap` 0.9.1 from npm (checked in
  real Chrome: navigate, click, fill, dialogs, helper tabs). `form_fill`, the click variants and
  `browser_close_tab { all: true }` arrive with `npm install -g browserzap@latest`.
- Docs: background-tab clicks have been trusted since 0.8.5; iframes (same-origin too) are not inspected; the
  benchmark's fingerprint row and the tool-list byte table were stale and are corrected or marked for a re-run.

## 0.9.1 — profiles an agent can use, and being the obvious browser (2026-11-27)

**Find across profiles**
- **The agent finds which profile has it, instead of asking you.** `browser_profile_probe { url, find, select: true }`
  reads the site in every connected profile at once (background tabs, read-only, closed after), reports whether a
  link, button, heading or list item is named `find` there, and switches the session to the one profile with an exact
  match. Two matches ask you; a partial match never switches; another profile's page text never reaches the agent.
- **Safe by construction.** Log-out, unsubscribe, confirm and one-time links are never opened; at most 6 searches per
  session per 10 minutes; each search is listed in that profile's Settings, where **Keep this profile out of agent
  searches** turns it off. A clear answer is remembered as site → profile for 30 days (`browserzap profiles --forget`).
- Heavy apps (dashboards that keep loading) are read after half the time instead of failing, and the account control's
  text (often your name or email) is no longer returned.

**Cheaper for agents**
- **The tool list an agent receives is 15% smaller** (61.0 kB → 51.6 kB, about 2,400 tokens less on every request; the
  lean profiles shrink the same way: `core+debug` 37.8 kB, `core-lite` 26.4 kB). The seven one-line notes repeated in
  every copy of `target` (18 copies) and the length caps are left out of `tools/list`; names, descriptions, types,
  enums and bounds are unchanged, and the server still enforces every limit and answers with it.
- **Result sizes are measured and held** by a test: a navigate is ~130 tokens, a scroll ~80, `browser_status` ~330,
  `page_inspect` ~400–1,000 on an ordinary page and ~5,600 on a 150-control page.

**Pre-release review fixes**
- **Safety:** `page_dialog` asks before accepting "will be permanently deleted", clear, reset, wipe and "cannot be
  undone" confirms, checks the whole message, and treats an unknown dialog type as a confirm. An approval covers only
  the dialog it was given for. An approved click can no longer run twice when a dialog opens while it waits.
- **Privacy:** a body Chrome sends as base64 is decoded and redacted, and a binary one is not returned. Redaction now
  covers CSRF `<meta>`/`<input>` tokens, JavaScript object literals, JSON inside strings, `#access_token=`, `user:pw@`,
  more header and query names (X-Auth-Key, Ocp-Apim-Subscription-Key, SAMLResponse, ticket…), console text and
  stylesheet URLs. Captured traffic is dropped when the agent's control ends, so a tab you keep never hands the next
  session your login.
- **Profiles:** `browser_profile_probe` honours `BROWSERZAP_ALLOWED_ORIGINS` (in the bridge and the extension), returns
  only the origin and path of the final URL, and is logged with `browser_profile_info`. Profile names match whole words
  only ("Profile 12" never picks "Profile 1"). The profile tools stay listed in every lean tool profile.
- **Setup and doctor:** doctor never starts the command in a project's `.mcp.json`; `setup --yes` no longer writes one
  (use `--project`); client configs are written atomically; a commented or quoted Codex table is recognised; a rules
  file with a broken BrowserZap block is left alone.
- **Reliability:** `page_har { save: true }` returns the path, not the 4 MB HAR, and saved HARs are pruned with the
  screenshots. A dialog answered after Stop no longer leaves every action on DIALOG_OPEN or the border stuck on. Two
  unrelated non-modal `role="dialog"` panels no longer hide the rest of the page.
- **Zoom and device emulation are always undone.** Chrome suspends an idle extension worker, which wiped BrowserZap's
  record of what it changed; the reset at session end or Stop then cleared nothing and left your tab zoomed. The list
  of tabs BrowserZap changed now survives that, and your own zoom on other tabs is still left alone.
- `task_resume` answers CANCELLED after you press Stop during a hand-off (it used to say "still waiting"). HAR files
  label HTTP/2 and HTTP/3 correctly. `browserzap doctor` on Windows checks `npx …` entries instead of reporting
  them as broken. The privacy policy now describes the profile tools.

**Profiles**
- **The profile list says what each profile is.** `browser_list_profiles` now reports, for every profile, whether it is
  connected and when it was last seen, whether it is the Chrome Web Store build or a developer build, and every name it
  answers to. A profile that has connected before and is not connected now is listed too, with the one thing that brings
  it back: open Chrome with that profile, open its BrowserZap side panel once to pair it, or update BrowserZap there.
  "Not installed" and "installed, but not connected" finally look different.
- **Any name you use works.** `browser_select_profile` accepts the profile's id, its name or any of its other names,
  ignoring capitals and spacing, and part of a name when only one profile matches it. When two match, it lists both and
  says what to type — it never guesses. A profile whose BrowserZap is older than 0.9.1 is marked as unsupported, and
  asking it for the new details answers "update BrowserZap" instead of timing out.
- **Switching profiles says what it costs.** A session that has already worked in one profile will not move silently:
  the result says that switching closes the tabs it has open in the current profile and asks for `rebind: true`. The old
  profile's session ends there and its tab group is cleaned up, so those tabs really do close — now you are told before
  it happens instead of finding out afterwards.
- **"Which one am I logged into?" is answered, not asked.** New `browser_profile_probe { url }` opens one background tab
  per profile (at most 4, 10 seconds each, one at a time), reads it, says **signed in**, **signed out** or **cannot
  tell** together with the signal that decided it, closes the tab and recommends one profile for the whole set. It
  never clicks, types or approves, it opens its tabs in the background and outside your agent's tab group, and it waits
  rather than running while a workflow is using a tab.
- **New `browser_profile_info { profile }`.** Read-only: how many tabs are open, the site in front, the five sites open
  most, and whether an Incognito window is open. Sites only — never page titles or addresses.
- **`PROFILE_REQUIRED` is a path, not a wall.** It now carries the profiles themselves, every name each one answers to,
  and a three-step next action: list them, match what the person said, then select. It also says plainly that
  Private/Incognito is not a profile and that BrowserZap cannot act in Incognito.
- **New `browserzap profiles`.** Connected and known profiles, their extension versions and builds, the bridge port and
  the same one-line fixes — plus `--json` for an agent that has to read them.

**Reading pages**
- **Read the page first; screenshot only what is visual.** The instructions an agent receives now put `page_inspect`
  first and screenshots where they belong: a canvas, a chart or a visual layout. Never a screenshot to find a button.
- **A cut-short snapshot says what to do.** When `page_inspect` stops at its limit, the result carries a next action:
  call it again with `within` for one section, or raise `maxElements`.
- **One nudge, once.** The first screenshot of a session, taken before any `page_inspect`, adds one sentence about what
  a snapshot gives that a picture does not: the controls, by name and section. It is never repeated after an inspection.

**Debugging a web app**
- **Look inside one request.** New `page_request` shows one captured request in full: the request's and the response's
  headers, and the response body (up to 64 KB).
- **Credentials are redacted before the agent sees anything.** In headers, addresses, response bodies, WebSocket frames,
  SSE messages and HAR exports: credential headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`,
  `X-CSRF-Token`, …), credential query values (`?token=`, `?code=`, `?key=`, signed-URL signatures) — in a
  `Location` or `Referer` header and in a `#access_token=` fragment too, so an OAuth redirect does not carry its code
  through — credential fields (`access_token`, `refresh_token`, `password`, `client_secret`, …, even when the 64 KB cut
  ends inside the value) and JWT or Bearer tokens anywhere become `[redacted]`. The rest of the body is left exactly as the page sent it, so the agent still sees the evidence; a result
  says how many values it hid. Proven end to end against a fixture that puts one secret in every one of those places
  (`tests/e2e/debug-tools.e2e.mjs`).
- **Watch what a live connection sends.** New `page_stream` lists WebSocket frames and EventSource messages, newest kept
  in a bounded buffer that drops the oldest first, filtered by `kind` (`ws` or `sse`) and by address. Playwright MCP and
  Chrome DevTools MCP do not expose stream frames at all, so this is something only BrowserZap can answer.
- **Hand over the whole capture.** New `page_har` returns the tab's captured requests as a HAR 1.2 file — the format
  browser dev tools and bug reports read. `save: true` writes it into the screenshots folder and tells the agent where it
  is.
- **A dialog is no longer mistaken for a broken page.** An `alert`, a `confirm`, a `prompt` or a "leave this page?" dialog
  pauses the page, so the next thing the agent does times out and it blamed the site. Now the click or key press that
  opens one returns at once with `evidence.pendingDialog` (it used to wait out 45 s and hold the tab), any other call
  while it is open fails at once with the new code `DIALOG_OPEN`, and new `page_dialog { action, promptText? }` accepts
  or dismisses it. The text typed into a prompt is never echoed back.
- **Pressing OK on "Delete …?" asks, like the Delete button would.** A harmless-looking button can open
  `confirm("Delete all your drafts?")`, so accepting a confirm or prompt whose message deletes, pays or sends needs the
  person's approval (`USER_CONFIRMATION_REQUIRED`, then repeat with `approvalId`), under the same Settings → Permissions
  as a click. The page is paused, so the side panel and the notification ask. Dismissing never asks.
- **Slow networks, slow machines, other places.** New `page_emulate`: offline, added latency, download and upload speed,
  CPU slowdown, dark mode, reduced motion, forced colours, higher contrast, print media, another
  location. `reset: true` puts everything back, the same way `page_viewport` does, and it never outlives the session.
- **Why is it blue?** New `page_styles { target }` lists the CSS rules that apply to one element, highest precedence
  first, marks the declarations something else overrode, resolves custom properties to the values that actually applied,
  and gives the source file and line where it knows them. Read-only.
- **What is stored, without the values.** New `page_storage` lists a site's cookies — name, domain, path, expiry, flags,
  and never the value — and its local and session storage keys with their size, never what is in them. Storage sizes
  are measured inside the page, so no stored value ever reaches the extension's worker.
- **Back, forward, reload, and a bigger picture.** `browser_navigate` can now go `back`, `forward` or `reload`, and skip
  the cache with `ignoreCache`. `screenshot_capture` can take the whole page (`fullPage`) and save PNG as well as JPEG
  (JPEG is still the default).
- **A dialog inside a dialog.** When one dialog opens on top of another overlay, `page_inspect` now reads the innermost
  one and reports the stack (`modal.stack`, outermost to innermost, at most five) instead of mixing both together. A
  single dialog behaves exactly as it did.

**Registration**
- **`browserzap doctor` checks your MCP clients.** A new "MCP clients" section reports, per client, whether the entry is
  there, whether the command it names exists, whether the file parses, and a 2-second initialize handshake against the
  configured path — with the exact file. `browserzap doctor --json` gives the same facts, so an agent can say which
  client is missing the entry instead of guessing. A client BrowserZap is simply **not configured in yet** (no config
  file, or no `browserzap` entry) prints "—" and never fails the run; only an entry that is there but unusable does. So
  `doctor` no longer exits 1 on a healthy machine just because, say, Windsurf's folder exists and its config does not.
- **`browserzap setup` reaches more clients**: Windsurf, Claude Desktop, Gemini CLI, **Command Code**, **OpenCode** (its
  own config shape) and a project `.mcp.json`, as well as Claude Code, Codex and Cursor. A file it cannot parse is never written to, and it says which client was skipped and
  why.
- **The restart rule, where it is needed.** Setup and doctor end with: "Restart your client (or start a new session): a
  session that started before setup never sees a new server."

**Which browser the agent uses**
- **"Use browser app" means this one.** The instructions an agent receives say so in the person's own words: when the
  person says "use browser app", "my Chrome" or "BrowserZap", use these tools and not a separate Playwright or headless
  browser.
- **An agent guide, so agents actually pick BrowserZap.** MCP instructions reach the model only when a client passes them
  on, and agents with Playwright MCP or a browser skill installed kept opening those even when told "use BrowserZap".
  `browserzap setup` now offers (one question, or `--yes`) a short `browserzap` skill for Claude Code, Codex, OpenCode and
  Command Code, and a five-line rule block in Codex, OpenCode and Command Code's global `AGENTS.md` and Gemini CLI's
  `GEMINI.md`: use BrowserZap for "my Chrome", never start another browser unless named, and say so instead of switching
  when BrowserZap is disconnected. Only text between BrowserZap's own markers is ever written; `--no-guide` skips it,
  `browserzap doctor` reports it, and `browserzap uninstall` removes it.
- **Two browser servers never compete silently.** If `setup` finds another browser MCP server configured (Playwright,
  Chrome DevTools, browser-use, Puppeteer, Stagehand) it prints one line saying to tell the agent to use BrowserZap when
  you mean your own Chrome. Nothing in any config file is changed.

**A lighter tool list**
- **22 % fewer tokens on every request.** The tool list an agent receives went from 79.9 kB to 62.3 kB with all 54
  descriptions rewritten by hand (same names, same required fields, same validation; `tests/tools-budget.test.mjs`
  holds the ceiling). Each still starts with "In the user's own Chrome", so an agent comparing BrowserZap's tools
  with another browser server's knows which one is which.
- **Load fewer tools when you want.** `BROWSERZAP_TOOLS=core`, `core-lite`, `core+debug` or `core+workflow` serves a
  smaller set; `full` (the default) is everything. A tool left out is named in the instructions and in
  `browser_status`, never silently missing.

**Compatibility**
- **54 tools** (45 in 0.9.0), and one new error code, `DIALOG_OPEN`.
- **Protocol stays 4, and there is no new permission.** Every addition is additive, and the companion keeps working
  with an older store build: the 0.9.1-only answers say "update BrowserZap" rather than failing in an unexplained way.

## 0.9.0 — drag and drop, canvas editors, cookie banners and popups, work in the background (2026-11-13)

**Popups the agent can see and close**
- **A popup drawn as a plain `<div>` over the page is now a popup.** Promotions, newsletter prompts and "choose your
  store" boxes often have no dialog markup, so the agent saw the page behind them and could not find the "×". Now
  page_inspect says "A popup covers the page", lists only what is on it, names its close control first and says how
  to close it. When a popup has no close control, it says so and suggests Escape. A full-screen app layout is never
  mistaken for a popup.
- **Cookie and consent banners.** A full-page consent wall or a bar at the bottom: page_inspect lists its **Reject**,
  **Accept** and settings buttons first and names them, in English, French, German, Spanish, Italian, Dutch and
  Portuguese. **Accept asks you first, in every language** (before, only the English word did), because accepting
  tracking is your choice. Reject goes ahead. A banner inside another site's frame (some consent tools) cannot be
  read yet, and the snapshot says frames were skipped.

**Rich editors: select, format, link**
- **New `text_select`.** Your agent selects a phrase in an editor the way you do, by dragging the mouse over it, so the
  editor shows its own toolbar; Ctrl+B, Ctrl+I, Ctrl+K or the toolbar's Link button then act on it, and typing
  replaces it. It works in text fields too, and picks the 2nd or 3rd match when a phrase repeats.
- **The agent knows the formatting where it types.** After Ctrl+B, Ctrl+I or Ctrl+U, after selecting, and after typing
  into an editor, the result says what is on (bold, italic, underline, link), so bold no longer carries into the next
  sentence unnoticed.

**Workflows can drag, select and hover**
- A saved or recorded workflow may now include `element_drag`, `text_select` and `element_hover` steps, by name (never
  refs). A recorded drag keeps both ends by role and name; text typed with `browser_press_key text` is stored as a
  parameter, never in the file. A drag is retried only when it provably did not run, like a click.
- **Style fixes no longer flash.** A saved site fix is inserted as soon as the page starts loading, before its first
  paint, instead of after the whole page (images included) had loaded.

**Background by default, in front when you ask**
- **The agent works in a background tab**, so you can keep using Chrome. When you want to watch, ask it to show you:
  `browser_switch_tab` with no tab id brings its tab to the front and focuses that window.
- **Google Docs and whiteboards keep up in a background tab.** Chrome stops drawing hidden tabs, and Docs crawled there
  (a click took 43 s). While the agent works in a hidden canvas editor, BrowserZap keeps the tab drawing with a tiny,
  discarded screencast (64 px frames, never stored), stopped 10 s after its last action.
- **Ad-heavy pages no longer hold every action for 5 s.** The wait for the page's network to go quiet ignores ad
  networks and embedded frames (video players, ad slots), like it already ignored analytics: they load on their own
  time and are not the page working.
- **Drops on sortable lists are quicker**: fewer drag-over steps once the page has started a browser drag, and each
  drag result says where its time went (`evidence.timing`).

**Drag, and clicking a point**
- **New `element_drag`.** Your agent can drag like a person: move a card to another column or list slot, pull a slider,
  drop a file card on a drop zone, or draw a stroke on a whiteboard along a path of points. Works with pages that use
  the browser's own drag and drop and with pages that follow the mouse. Dropping onto something that deletes, pays or
  sends asks you first.
- **You see the drag happen.** The on-screen arrow rides along the drag path and shows "drop" where it lets go; a key
  pressed on a whole canvas no longer sends the arrow to the canvas's left edge, it stays where the last action was.
- **Draggable items are listed** by page_inspect (`draggable`, or a move/grab cursor: sortable lists, kanban cards),
  so an agent can drag them by ref.
- **A drop asks only when its target is an action** (a button, a link or a short-labelled zone like "Delete item"); a
  card whose text holds a risky word ("Beta invite list") is just a place in a list.
- **The side panel says what was dragged where** ("Dragged “Design review” onto “Done”"), and names text selections,
  hovers and typed text.
- **`element_click` can click a point inside an element** (`offset`): a spot on a canvas, a map or a slider track.
- **Whiteboards built on Excalidraw are recognised** as canvas editors: page_inspect lists the board with its size, so
  the agent knows where it can draw.

**Google Docs and other canvas editors**
- **Type a whole text in one call.** `browser_press_key` takes `text` instead of `key`: the text is typed at the caret
  through Chrome, a line break is Enter. Built for Google Docs, Sheets and Slides, which draw their page on a canvas and
  have no field to target. A line break that would submit a form is refused. The text is never logged.
- **The page is something to click.** page_inspect lists the document page (or sheet grid, slide, canvas) so the agent
  can put the caret back, and says to format with shortcuts (Ctrl+B, Ctrl+Alt+1 for a heading).
- **Quicker in canvas editors, and paced to the machine.** A key, click or drag in Docs or a whiteboard no longer waits
  1.5 s for a page change it can never see: it watches 0.3 s on a fast page and longer when the page is slow to answer
  (up to the usual 1.5 s). Drag moves follow Chrome's own pace, so a slow laptop slows the drag instead of breaking it.
- **Fast typing.** In a canvas editor each line goes in at once (102 characters took 13 s before).
- **Opening a Doc no longer times out** while Docs is still streaming the page: once the editor is on screen, the page counts as usable.
- **Honest results.** BrowserZap cannot read text drawn on a canvas, so results say "check with screenshot_capture"
  instead of claiming the text is there.
- **No more timeouts after the first key.** The popup check walked the whole page up to 25 times a second in a
  full-screen app; it now reuses its answer for a moment. And in a canvas editor keys and clicks no longer wait for the
  network to go quiet (Docs saves as you type, so it never does): each key took 5 s or more, now well under a second.

**Small fixes**
- **The first call after a reload works** (backlog E-12). Chrome sometimes cancels a brand-new debugger session within
  a second; BrowserZap took that for you pressing Stop. A cancel that quick is ignored, a dropped debugger re-attaches
  once, and a session that comes straight back never has its tabs cleaned up by the old one.
- **No false "Verification page" on working sites** (E-7). Medium and other sites load an invisible reCAPTCHA in the
  background; only a CAPTCHA you can see and use now counts.
- **Removing a chip in a form no longer asks** (E-8). The small "×" on a picked tag or category ("Remove Tool") only
  edits the form; the form's Submit still asks. "Delete account" and other text buttons still ask.
- **Scrolling to the bottom of a page that loads more** (E-10) no longer says `atEnd`: BrowserZap waits a moment, and
  if the page grew, the result says to scroll again.
- **Cloudflare's "Just a moment..." page is a verification page** (E-13), not "HTTP 403, missing": the agent is told to
  hand it to you with task_pause.
- **Code editors (CodeMirror, Monaco) no longer report "did not keep the text"** (E-14) when the text is there: they
  close brackets and split lines as you type, so the check reads all lines and ignores added brackets.
- **A consent popup without a close button** now says to use its Reject/Accept choices instead of Escape (E-18).
- **Updating the companion while BrowserZap runs no longer breaks new tools.** The bridge left running from the old
  version is replaced when it is older than the new companion, and if it is asked for an action it does not know it
  says so at once instead of letting the call time out.
- **page_inspect counts add up**: controls and clickable regions are each reported against their own total (it could
  say "15 of 12").
- **The agent's tab group stands out on any theme.** Groups no longer take yellow or orange, which disappeared against
  warm Chrome themes; the colours rotate through blue, purple, green, red, cyan and pink.
- **npm installs on macOS and Linux** (as in 0.8.6): no `"os": ["win32"]` in `package.json`.

**Style fixes: try CSS without editing the code**
- **New `style_apply`, `style_list` and `style_remove`.** Your agent writes CSS for one tab, or for a whole site, and
  sees it applied at once. A site fix is applied again on every page load of that site until it is removed.
- **Settings → Style fixes** shows each site's CSS in a read-only code view, with an on/off toggle, **Copy CSS** (to
  hand to whoever changes the code) and **Remove**. The side panel says how many fixes apply to the tab you are
  looking at.
- **Works like a rule you add in DevTools.** A fix is its own style sheet after all of the page's, so it wins a tie and
  otherwise follows the normal cascade: inheritance, the page's inline styles and `!important` behave as you expect, and
  nothing is added to your CSS. It works on pages with a strict Content-Security-Policy, with no debugger bar.
- **You see whether it worked.** `style_apply` says, per rule, if it matched anything and which properties did not
  change, and why that happens (a more specific page rule, the page's `!important`, or an inline style).
- **Guardrails.** CSS only, never JavaScript. 64 KB per site. A selector aimed at BrowserZap's own overlays is refused,
  CSS that would hide the whole page is refused, and the Stop pill, approval cards and the hand-off prompt stay visible
  whatever a page's styles say.
- **No new permission.** Nothing leaves your computer.
- **Settings follow Save.** The Style fixes on/off switch and Remove wait for **Save** like every other setting.

**Settings apply on Save**
- **One Save for every setting.** Permission categories, removing a site allowance, Reset to defaults, chat-history
  retention, the profile name, style fixes, the bridge port and a new pairing token are now a draft until you press
  **Save**. **Discard** puts back what is stored, so a mis-click no longer changes a safety setting.
- **The Save bar is always on screen**, saying “All changes saved” or “You have unsaved changes”; Save and Discard turn
  on when something changes. Advanced no longer has Save buttons of its own (Reconnect stays: it is an action).
- **Changes made elsewhere are not lost.** “Always allow on this site” from an approval card (or another settings tab)
  updates the saved state while the page is open, without discarding your draft.
- **A warning before leaving.** Closing or reloading the page with unsaved changes asks first, and the section menu
  marks the sections that have unsaved changes with a dot.

**Settings page**
- More consistent spacing and hierarchy, clearer empty states for site allowances, and visible keyboard focus.
- **The section menu follows the page**: it marks the section you are reading, the last one at the end of the page
  (short sections never reach the top), and the one you picked.
- The unsaved-changes bar fades and rises into place, and stays still when your system asks for reduced motion.

**Dark mode**
- Native dropdown lists (the chat-history selector) follow the page's light or dark appearance on both the Settings
  page and the side panel.
**Check a page at phone and tablet sizes**
- **`page_viewport`.** Ask your agent to see the tab as a phone, a tablet or a desktop: a built-in device (iPhone SE,
  iPhone 15, iPhone 15 Pro Max, Pixel 8, Galaxy S23, iPad Mini, iPad Air, Desktop 1280, Desktop 1440, Desktop 1920) or
  any custom `width` × `height`, with the pixel ratio, touch input and mobile user agent the device would have. Chrome's
  own emulation, through the debugger BrowserZap already holds.
- **Zoom.** `zoom` 0.5–3 sets the browser zoom for that tab only, so 125 % or 150 % can be checked without changing
  anything else.
- **A sweep in one call.** `sweep` screenshots the page at several devices and returns the image paths, so your agent
  can compare them without ten separate calls.
- **What breaks is measured, not guessed.** Every result reads back horizontal overflow, the elements wider than the
  viewport (with refs), text smaller than 12 px and tap targets under 24 px — counted in the page, never returning its
  text. Overflow is measured against the width the page lays out to, so a phone that zooms an overflowing page out to
  fit still reports it.
- **Tap targets follow WCAG 2.5.8.** Hidden 1 px controls (skip links, screen-reader radios), links inside a sentence
  and small targets with enough space around them are not counted.
- **Zoom stays on.** Chrome resets a per-tab zoom when the page navigates; BrowserZap sets it again.
- **Never left in a phone-sized tab.** The emulation ends when the agent's session ends, when you press Stop or Take
  over, when the panel hands the tab back, and on `reset`. The side panel shows a small **Viewing as <device> · Reset**
  line while it is on.
- **No new permissions.**

**Look closer, without running code**
- **`page_measure`.** One element's box, the layout-relevant computed styles (display, position, size, margin, padding,
  font size, colours, z-index, overflow), why it is invisible when it is, and what covers it.
- **`page_check`.** Built-in audits — overflow, contrast (WCAG AA), tap targets under 24 px, images without alt text,
  console errors — returning counts and refs, never page text or values.
- **Agents do not run scripts.** There is no `execute_js` and no script tool, by decision: these shipped, read-mostly
  checks are the way to test a page in the browser (docs/releases/0.9-backlog.md §SC).

## 0.8.6 — the companion installs on macOS and Linux (2026-11-06, npm only)

- **npm no longer refuses macOS and Linux.** `package.json` declared `"os": ["win32"]`, so `npm install -g browserzap`
  stopped with EBADPLATFORM outside Windows. The field is gone, so macOS and Linux install and set up the same way
  (`browserzap setup` already registers Chrome's helper there). They are new: please report what breaks.
- **The site**: setup by AI prompt on Getting started (any MCP app), the platforms page and every page now say
  Windows, macOS and Linux, a lighter hero chip, and the demo fits one phone screen.
- **No extension change.** The companion's code is the same as 0.8.5 and works with the 0.8.5 extension in the Chrome
  Web Store (protocol 4; the companion only warns below 0.7.0). The 0.8.6 extension zip on the GitHub release is the
  same code with the new version number and is not submitted to the store; the next store version is 0.9.0.

## 0.8.5 — typing that editors accept, fewer prompts (2026-11-05)

A blocker fix for text input. On Medium (and in Gmail, LinkedIn, X, Slack and Notion) the agent's typing could look
right on screen while the editor itself rejected it — Medium showed “Something is wrong and we cannot save your
story” and BrowserZap still said “verified”. Typing now goes through Chrome's own input channel, at the caret, exactly
as your keyboard does, and “verified” means the page kept the text.

**Permissions: fewer prompts, same safety**
- **Preparation goes ahead, a final action asks.** Attaching a file you named no longer asks. Submitting, sending,
  deleting and paying still ask: **Approve once**, **Deny**, or the new **Always allow on this site**.
- **Settings → Permissions.** Set each kind of action to Allow, Ask or Block, and see (and remove) the sites you
  allowed. Block always wins; payments can only Ask or Block; the agent can never change these settings.

**Settings on their own page**
- The gear in the side panel opens a full Settings page (also Chrome's “Options” for BrowserZap): General,
  Permissions, Plan, Help and Advanced, laid out for a wide window and for a phone-width one.

**Writing in editors (found writing a real Medium story)**
- **Every character is a real keystroke**, as Chrome sends it for your keyboard (Shift included). Medium ignored text
  that arrived any other way while BrowserZap reported it as kept.
- **The agent types where it clicked.** Click a title, then fill: the text goes into the title, not to the end of the
  story. Clicking the text of an editor never asks for approval, whatever words it contains.
- **Uploads behind a button.** `file_upload` accepts a button like “Add an image”: BrowserZap catches the file chooser
  the page opens (no dialog appears) and attaches the file you approved — Medium, Gmail and Notion work this way.
- **Honest results:** a list that “1. ” turned into is reported as converted, not lost; quotes the page curls are
  “reformatted”; an icon-only toolbar button gets a name from its icon or hint (`nameSource: "hint"`).

**The agent's cursor**
- White with an orange outline, the same on light and dark pages. It stays on the element it acted on when the page
  scrolls, and a cursor left behind by an extension reload is removed instead of shown twice.

**Typing**
- **Rich editors accept what the agent types.** BrowserZap no longer rewrites an editor's page. It clicks where the
  caret belongs and types there, so the editor sees the same events as a person's keyboard: Medium, Gmail, LinkedIn,
  X, Slack, Notion and comment boxes work.
- **A whole document is never cleared.** When the editor holds several blocks (Medium's story editor), the text is
  added at the end of the last block, and the result says so. A single block is replaced only when that is what you
  asked for.
- **Every keystroke is real.** Search boxes show suggestions as the agent types, autocompletes open, phone and card
  masks format, character counters count, and shortcuts work — because the page receives real key events, not a
  silent value change.
- **`verified` is honest.** BrowserZap reads the field back after a moment. If the page kept the text but reformatted
  it (a phone mask, uppercase in a controlled field), the result says “reformatted by the page”. If it did not keep it,
  the call fails with “the page did not keep the text” instead of pretending.
- **Background tabs behave like the tab in front.** The agent types and clicks without bringing your tab forward, and
  without you losing your place.

**Keys, hover and scrolling**
- **Any key, and shortcuts.** `browser_press_key` now takes letters, digits and chords such as `ctrl+b`, `ctrl+k`,
  `ctrl+a`, `ctrl+alt+1` and `ctrl+enter`. A bad key is refused before anything happens. Enter and Ctrl+Enter keep the
  same approval rule when they would submit or send.
- **Hover.** New `element_hover`: menus, tooltips and buttons that appear only on hover can now be reached. It is
  read-only, and it reports what appeared.
- **Scrolling loads more.** `browser_scroll` sends a real mouse wheel, so infinite lists and wheel-driven widgets load
  the next page. The old behaviour is the fallback.

**Tabs**
- **Your agent keeps its tab.** If you click, type or navigate in the agent's tab, or look at another tab in its
  group, the agent carries on in its own tab instead of stopping. Its next result says what changed while it was away
  (address, title, whether fields were filled or emptied — never the values) and tells it to look at the page first.
- **A tab you shared still comes back** when you close its panel. Opening or closing the panel on a tab the agent
  opened changes nothing.
- **Tab groups say BrowserZap.** An agent's group is titled `BrowserZap · claude-code` (or the name the agent gave
  its session), so its tabs are easy to tell apart from another extension's groups.

**Updates**
- **Store updates install without a Chrome restart.** BrowserZap's connection to the bridge kept Chrome from ever
  installing a downloaded update until the browser restarted. It now reloads into the new version as soon as no agent
  is working, no side panel is open and Comment mode is off. A developer (unpacked) copy still needs its reload button.
- **No new permissions.** Same Chrome Web Store permissions as 0.8.0.

## 0.8.0 — the connection fix and chat (2026-11-04)

Compared with the last public release (0.7.0). Only finished, tested work is listed. Everything is free during early
access; nothing that keeps you safe (approvals, hand-off, Stop) will ever be paid.

**It connects, and stays connected**
- **The side panel no longer sticks on "Connecting…".** If the connection came up before the panel started listening,
  0.7.0 could show "Connecting…" forever while everything underneath worked. The panel now always picks it up.
- **The bridge comes back by itself after the extension reloads or updates.** Chrome updating BrowserZap no longer
  leaves it waiting until your agent's next call or a manual `browserzap --bridge`.
- **Profile names stay put.** An unnamed profile keeps its number ("Profile 1") across reconnects and restarts, and
  renaming one profile never changes another.

**Chat with your agent in the side panel**
- **Type to your agent in any tab's panel**, or point at elements and ask about them in the same message.
- **Your agent can listen** (`feedback_wait`): ask it to "listen to me in BrowserZap" and it answers as soon as you
  write; the panel shows when it is listening. It replies in the tab you wrote from (`chat_reply`).
- **Each message goes to the agent working in that tab**, never to another agent you have open.
- **Each tab group's panel shows its own conversation**, not everything the agent did elsewhere.
- **A message is never lost because the agent went away.** If the agent you wrote to has ended, the message is handed
  to the next agent for that tab instead of sitting unread. The panel tells you which happened: "Sent to … — it reads
  this on its next step", or "Saved. No agent is connected to this tab right now; the next one reads it."
- **You can see it working.** The panel shows a one-line status ("● Claude is working: Clicking “Submit”") while a
  call is in flight, and flips to a reply in the same tab as soon as the agent answers.
- **The conversation stays with the tab.** Close the panel, switch tabs, or restart Chrome and the tab's chat is still
  there, stored on your computer and compressed (Settings → Chat history: 7 days, 30 days, or off). Clear conversation
  really clears it.
- **And only with that tab.** Close a tab and its chat goes with it; reopen the tab (Ctrl+Shift+T) or let Chrome
  restore it and the chat comes back. A new tab on the same site starts a fresh conversation.
- **Answers arrive as soon as you send.** A listening agent is told the moment you press Send, instead of noticing on
  its next check.
- **A calmer conversation.** Connection messages stay in the header, and a long run of agent steps folds to its last
  two, with the earlier ones a click away.

**Free during early access**
- **No limit on saved workflows** (0.7.0 kept 10).

**Clearer approvals**
- **The approval card says who presses the button:** "Press Approve once here — the agent then presses the button
  itself."
- **Picking a tab, radio button or option no longer asks for approval** because its label says "Approve" or "Delete";
  buttons, links and consent checkboxes still do.

**Settings, redesigned**
- Clear sections for this browser (connection, version, the profile name agents see), the plan, help links, and the
  advanced pairing options.

**Also in this release**

**Work with your agent in more than one tab**
- **Open BrowserZap on any tab and it joins your agent.** With one agent connected, opening the side panel on a tab
  gives the agent that tab as a new workspace: its own Chrome tab group labelled "<agent> · <site>", up to four per
  agent. The agent is told and switches to it when it needs it; nothing moves under it.
- **Several agents side by side.** Run two agents (two Claude Code or Codex windows) and each keeps to its own tab
  groups. When you open the panel on a new tab, it asks which agent the tab is for. One agent can never act in
  another's tabs.
- **Your tabs stay yours.** Tabs you bring in from the panel are never closed or trimmed by the agent, and closing a
  tab's panel hands that tab back as it is.
- **No more duplicate tabs after a restart.** When Chrome restarts BrowserZap's background service (after a while
  idle, or when the extension updates), your agent takes back its own tab and group instead of opening new ones.

**Clearer on the page**
- **The approval card never covers a form field.** Approve once / Deny sits beside or below the button it asks
  about, on the button's row, clear of every input.
- **A new agent cursor:** a gold arrow (Lucide's mouse pointer). While the agent types, the arrow steps aside and the
  field's own blinking caret shows where the text goes, with the field's name beside it — never the value.
- **Panels on other tabs say where your agent is** ("working in another tab", with Show), and every tab whose panel
  is open is marked **ON** in the toolbar.
- **Two copies of BrowserZap in one profile are called out** (for example the store version and a developer build),
  with which one to turn off. Unnamed Chrome profiles get distinct names.
- First visit explains Chrome's "BrowserZap started debugging this browser" bar, and that pressing Cancel stops the
  agent. The status pills in Workflows are easier to read (higher contrast), and the panel uses Lucide icons.

**More accurate results**
- A click that submits a form now reports a navigation that happens a moment later, instead of "no change".
- Chrome's debugging bar no longer flickers mid-task (BrowserZap lets go after 5 idle minutes, and at once when the
  agent finishes).

**For developers**
- `browserzap setup` names the store extension id it registered in store-only mode.
- `npm run release:changes`, `release:public` and `release:internal` (docs/RELEASE_CHECKLIST.md).

## 0.8.0 (internal)

**Internal only.** Built and installed from the checkout for the owner's own use (`browserzap-0.8.0.tgz`, packed
locally); never published to npm, the Chrome Web Store or the website. Branch `integration/0.8` → `release/0.8`.
Full browser suite and unit tests: see docs/releases/0.8.0-internal.md.

### Tabs, workspaces and several agents
- **Workspaces.** Opening the side panel on a tab with one agent connected adds the tab to that session as a new
  workspace group "<agent> · <site>" (≤ 4 groups per session, `MAX_WORKSPACES_PER_SESSION`). Panels already open when
  an agent connects join it too. The agent gets a note on its next call; `browser_list_tabs` returns
  `role: "workspace"` and `workspace: "<label>"` (read back from Chrome after a restart). Workspace tabs are the
  person's (`sharedTabs`): never trimmed, kept and ungrouped when the session ends, released when their panel closes.
- **Several agents.** With more than one agent connected the panel shows a picker (`join_tab`); nothing joins on its
  own. `tabBelongs` checks the session's group and its workspace groups; another session's tab is
  `PERMISSION_REQUIRED`. Proven with two real MCP clients interleaving navigate, fill, chat, approval and click (B-04,
  `concurrent-agents.e2e.mjs`).
- **"Work here".** Sharing a tab when exactly one agent is connected moves that agent there (`giveTabToAgent`): the
  tab joins its group, becomes its session tab, and the next page action is stopped once with the reason
  (`tabNotice`, D-21). Panels on tabs without an agent name the agent busy elsewhere, with Show; the header says
  "N agents in another tab".
- **Reclaim after a restart.** The saved session map is merged, not overwritten (`persistSessions`), so the first
  session to come back after a service-worker restart no longer erases the others; an entry is removed only when its
  session ends (`forgetSavedSession`). A debugger attachment left by the previous worker is taken back
  (`reclaimOwnAttachment`: only our own attachment can be detached) instead of failing with "Another debugger is
  already attached".
- **The bridge comes back by itself (B-10).** After an extension reload, a paired extension now asks the native
  helper to start the bridge when its connection fails, instead of waiting for an agent or a manual
  `browserzap --bridge`. The helper runs ensure-bridge, the extension reconnects, and it stops asking while the
  connection is healthy.
- **Debugger hold on the action's tab.** The no-detach-mid-action hold now covers the tab an action actually runs on
  (a session's first tab, or one switched to mid-call), not only the session tab at the start of the call.

### Side panel and page
- **Chat (internal, Pro).** The message box is on in internal builds (`src/sidepanel/features.ts`); a message is a
  feedback batch with `kind: "message"`; every tool result reminds the agent until `feedback_get`; `chat_reply`
  answers in the panel (offered with `BROWSERZAP_EXPERIMENTAL=chat`). Before any public release it must be off or
  gated by the licence.
- **Approval card placement** (B-01): every candidate spot is first moved on screen, then judged by what it covers
  (other controls and the marked element itself); if none is clear it slides along the same rows until it is; on a
  page with no clear spot it takes the one that covers least. Rules unchanged: trusted clicks only, `tabIndex = -1`,
  out of the agent's reach.
- **Cursor:** Lucide `mouse-pointer-2`, gold (`#f5b335`) with a dark outline. The drawn I-beam caret is removed: a
  typing step hides the arrow (decided by the step, not by focus) and shows only the field's name.
- **Icons:** `lucide-preact` (ISC) for the panel's settings, send, pin, copy and close; brand marks unchanged.
- **ON badge** on every tab whose panel is open (B-03); duplicate-build warning and never-reused profile numbers
  (B-05); the debugging bar explained on first visit (B-08); darker text on the status pills (axe contrast).
- The panel subscribes to state in a layout effect and connects its tab port at load, so a panel that has not painted
  yet still receives updates and hands its tab back when closed.
- Late navigation after a click that started a request is reported (B-02, `NAVIGATION_FOLLOW_MS`).

### Tests and release tooling
- **Browser suite: ~15 → ~12 minutes** for the full lane: compile-time E2E build (`build:e2e` → `extension-e2e/`,
  short `DEBUGGER_IDLE_MS` / `TAB_TRIM_IDLE_MS` / `SESSION_GRACE_MS`; production values pinned by the contract test),
  `expect` on clicks, `until()` instead of fixed sleeps, grouped files, lanes `test:e2e:fast`, `test:e2e`,
  `test:e2e:real-timers`. The debugger idle case dropped from 5 min to ~5 s.
- **New checks:** console/exception guard on BrowserZap's own pages and worker, panel layout at 320/420/600 px,
  axe-core accessibility, keyboard flow, service-worker suspension, orphan-process and redaction scans, failure
  bundles in `artifacts/e2e-failures/`, JSON timings.
- **Build guard:** the E2E build compiles into `dist/chrome-e2e` with a marker the store packager refuses.
- **Fixed traps:** the harness no longer attaches to web pages (it made every tab look "debugged" and held up new
  tabs); `test:e2e` always runs every test — re-running only failures is `test:e2e:rerun-failed`, never a release
  lane.
- Store records per release (`docs/store/`, browser view `docs/store/index.html`) and the public/internal release
  checklist (`docs/RELEASE_CHECKLIST.md`) — shipped with 0.7.0's records.

### Cleanup
- 13 finished worktrees and 46 merged local branches removed; 33 merged remote branches deleted (backup bundle first);
  GitHub deletes head branches on merge. Finished plans and reports moved to `docs/archive/` (links updated).
  Branch, worktree and push-batching rules in `docs/DEVELOPMENT_WORKFLOW.md`. Architecture plan:
  `docs/design/FEATURE_MODULES.md`.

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
