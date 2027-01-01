# BrowserZap tool contract

**Protocol version 4** · **0.9.3** · plan §6 · implemented in `bridge-server/tools.js` (schemas + validation),
`bridge-server/mcp-server.js` and `executor.js` (envelope), `src/actions/browser-actions.ts` (the dispatcher) with `src/actions/policy.ts` (policy) and `src/actions/verify.ts` (verification) and
`src/engine/page-engine.ts` (matching). `tests/contract.test.mjs` and `tests/e2e/scenarios.e2e.mjs`
pin this document down.

## 1. Tools

| Tool | What it does | Safety behaviour |
|---|---|---|
| `browser_status` | Bridge + extension health, session tab support, whether auto-launch is on and whether this session opened Chrome | No URL unless `includeTab: true`; never starts Chrome (docs/AUTO_LAUNCH.md) |
| `browser_list_profiles` | Every profile that can be selected: `id`, `label`, `browser`, `connected`, `connectedAt`, `lastSeenAt`, `selected`, `buildId` (`store`/`dev`), `extensionVersion`, `supported` (extension 0.9.1 or newer), and the names it answers to (`aliases`, `acceptedNames`); plus a top-level `known` list of profiles that connected before and are not connected now, each with the one hint that fixes it (open Chrome with that profile / open its side panel once to pair / update BrowserZap there) | Local: reads no page; never starts Chrome (docs/MULTI_PROFILE.md) |
| `browser_select_profile` | Bind the session to one profile, by `id`, `label` or `alias` — case- and space-insensitive, a unique substring accepted. Ambiguous input returns the candidates and the exact names to use. `rebind: true` moves a session that has already acted | Local. A move ends the old profile's session and cleans up its tab group, so the tabs it had there close; without `rebind` a session that has acted is refused once with `REBIND_REQUIRED` and told the count (docs/MULTI_PROFILE.md) |
| `browser_profile_info` | `{ profile }`: read-only context for one profile — `openTabCount`, `activeHost`, `topHosts` (≤ 5, with counts), `incognitoWindows` | **Local tool**: answered through the bridge for that profile, never a page action and never in the session's tab group. Hosts only — never titles or full URLs. Extension 0.9.1+; an older one answers `UNSUPPORTED` ("update BrowserZap") |
| `browser_profile_probe` | `{ url, profiles?, find?, select?, fresh? }`: read-only; one background tab per profile, all at once (≤ 6, ≤ 10 s), `signedIn` / `signedOut` / `unknown` from the kind of control that decided it, and with `find` (3–100 chars) `found: exact / partial / none` + counts from link, button, heading and list-item names only. `decision`: `select` (one exact match; `select: true` switches the session, or reports `rebindRequired`), `ask` (two or more), `report`. The page path only for the chosen profile; never page text. Refuses action URLs (logout, unsubscribe, confirm, `?code=`…) and more than 6 searches per session per 10 min (`POLICY_BLOCKED`). A clear find is remembered as site → profile for 30 days (`fresh: true` ignores it; `browserzap profiles --forget` clears it). Profiles beyond the sixth are named in `notProbed`, never silently dropped | **Local tool**: never clicks, types or approves, never moves the session or its tab group, and answers `TAB_BUSY` while a background run drives this session's tab. Extension 0.9.1+ in every profile it reads |
| `page_inspect` | Bounded semantic snapshot: interactive elements (role, accessible name, state, `context` = nearest section / form / fieldset / dialog / table row / card, `ref`), non-semantic **clickable regions** (`role: "clickable"`), headings, visible text. `within` lists one part of the page only (its controls and headings) | Never returns field values (only `filled`); ≤ 400 elements (clickable regions share that cap, ≤ 60 of them), ≤ 96 KiB of elements, ≤ 20 000 chars of text; labelled untrusted; flags verification pages; while a modal dialog is open, lists only its controls (`snapshot.modal`); a dialog open inside another overlay is read as the **innermost** one, with `snapshot.modal.stack` (outermost to innermost, at most 5) and a note, and a single modal behaves exactly as before; a snapshot cut short at a limit carries a `nextAction` (call it again with `within` for one section, or raise `maxElements`) |
| `browser_navigate` | Go to an http(s) URL and wait until it is usable. `history` (`back` / `forward` / `reload`) walks the tab's own history instead of taking a URL, and `ignoreCache` bypasses the HTTP cache for this navigation (with `history: "reload"` or with a `url`, the way a developer's hard reload is). Since perf wave 1 it returns at DOMContentLoaded plus Chrome's `networkAlmostIdle` (`loaded: "dom"`) or at the load event (`loaded: "full"`), whichever comes first; `waitUntil: "load"` waits for the load event only. An alert the page opens while it loads ends the call at once with `evidence.pendingDialog` (answer it with `page_dialog`) | Blocks other schemes and `user:pass@`; reports redirects and cross-origin hops; re-checks the origin allowlist after redirects; an HTTP 4xx/5xx page is `NAVIGATION_FAILED` with `httpStatus`; a 200 that is the site's own error page is `SITE_ERROR` (§4d) |
| `element_click` | Click exactly one element, observe what changed. `button` (`left` / `right` / `middle`), `clickCount` (1 or 2) and `modifiers` (`Alt`, `Control`, `Meta`, `Shift`) give a right click, a double click or a modified click (perf wave 1; a store extension older than 0.9.2 answers `UNSUPPORTED` rather than doing a plain left click) | Same approval and risk rules for every variant; `evidence.changes` lists the elements the click added and removed (below); refuses ambiguous / hidden / disabled / covered targets; consequential clicks need side-panel approval; optional `expect` postcondition; a click that lands on the site's own error page is `SITE_ERROR`, never "the page changed" (§4d); before acting, waits for the app to settle (§4a). Right before the press the target is measured again and an in-page guard checks where the press lands: a press that would reach anything else is cancelled and the click is looked up again, or fails with `TARGET_NOT_INTERACTABLE` ("nothing was clicked"); a page that does not answer that check within 1.5 s gets `TIMEOUT` with nothing clicked, never a blind click (perf wave 1); a press the guard never saw reach the target counts only with other evidence that it acted (a navigation, the target's state, a met expectation, a dialog, the change report, a writing request), otherwise `POSTCONDITION_NOT_MET` with `evidence.pressUnseen` (docs/DECISIONS.md D-0.9-3). The control that is asked about is the one the press would really hit: when a riskier control sits at the click point (nested in the target, or under `offset`), the approval names that one and the result carries it as `evidence.pressed` |
| `element_hover` | Move the pointer over exactly one element with a trusted `mouseMoved` and report what appeared (a menu, tooltip, or controls a row reveals on hover) | Read-only, no approval; resolves and refuses exactly like `element_click`; `evidence.appeared` lists new visible controls (role + name), `targetState` the hovered control's state (§4e) |
| `field_fill` | Replace a text field's content, or set a checkbox/radio. Text is typed through Chrome's trusted input channel at the caret (§4e) | Refuses sensitive fields; a checkbox a click on it would ask about ("Delete my account", a consent) asks the same way with `approvalId`, only when the state would change; never rewrites an editor's DOM; a multi-block rich editor is appended to, never cleared (`mode: "append"`); read back after a bounded settle: `verified`, or `verified` with `note: "reformatted by the page"`, or `POSTCONDITION_NOT_MET`; value never logged or echoed |
| `select_option` | Pick a `<select>` option by exact label or value | Ambiguous option labels are refused; selection verified |
| `form_fill` | `{ fields: [{ target, value }] (1–25), submit? }`: fill several fields in one call, in order (a checkbox that asks stops the call with `USER_CONFIRMATION_REQUIRED`; its `nextAction` names the `field_fill` to repeat with `approvalId`). Each field is a `field_fill`; a native `<select>` (refused by `field_fill`) is retried as `select_option` by label, then by value. `submit: true` presses Enter in the last field when it is a plain text field; otherwise `evidence.submitted: false` and the result says to click the submit button (perf wave 1) | **Built in the MCP server from ordinary calls**: every field goes through the same path as a live `field_fill` / `select_option` (origin allowlist, sensitive-field refusal with `USER_ACTION_REQUIRED`, approvals, recording), so it can do nothing those calls cannot. Stops at the first field that fails; the result adopts that field's error and adds `evidence.fields` (per field: tool, state, code, verified, ms — never a value), `filled`, `failedField` and `notAttempted`. A recording stores the fields as separate steps; the session log has one line per field (`via: "form_fill"`) |
| `wait_for_state` | Wait for URL / text / element appear / disappear, an element to become usable, a spinner to go, the network to go quiet, or a specific request to answer | Bounded (≤ 120 s), cancellable, no fixed sleeps; several conditions must all hold at once; a failed wait on the site's own error page says `likelyCause: "site_error"`; the resolver kinds report `notReady` (what it was waiting on) and end early with `stalled: true` when the condition has not moved for 3 s and nothing is in flight |
| `screenshot_capture` | A JPEG (the default) or a PNG (`format: "png"`) of the viewport, of the whole page (`fullPage`), or of one element | On demand only; for a canvas, a chart or visual layout (the initialize instructions say so; never to find a button); brings the session tab to the front (Chrome does not render hidden tabs); the first screenshot of a session taken before any `page_inspect` carries one sentence saying what a snapshot gives that a picture does not — once per session, never after an inspection |
| `browser_downloads` | Files the browser downloaded during this session (or since `since`): name, size, full path, `in_progress`/`complete`, from the Downloads folder (Windows known folder; `BROWSERZAP_DOWNLOAD_DIR` overrides). `waitForMs` (≤ 120 s) waits until one has arrived and none is in progress. `element_click` and `browser_press_key` add `evidence.downloads` and a summary note when they start one | Answered by the MCP server (no extension permission); lists only files that arrived after the session started or `since`; never reads file contents |
| `file_upload` | Attach one local file (absolute `path`, ≤ 50 MB) to the page's `<input type="file">`, including one styled away behind its label, a hidden input a button opens, or the chooser a button such as Medium's “Add an image” creates on click (intercepted: no dialog appears; `evidence.via: "fileChooser"`); the page's own change handler sees it | Category **Attach files** (D-0.8-12): goes ahead by default, or asks / is blocked per Settings → Permissions; when it asks, the approval names the file and its size, per file and input; the MCP server checks the path first (absolute, existing regular file, `BROWSERZAP_UPLOAD_DIR` when set); attached with the debugger's DOM.setFileInputFiles; file content is never read. `evidence.takenByPage: true` with `filesOnInput: 0` means the page took the file and emptied its field: do not attach it again. A button that would submit, send or delete is refused (`TARGET_NOT_INTERACTABLE`) instead of being pressed to look for a file chooser |
| `page_console` | Console messages of the session tab: `console.*` calls, uncaught exceptions and the browser's own messages (failed loads, CSP, deprecations), newest last; `level` (`all`/`error`/`warning`), `contains`, `limit` (≤ 200), `clear` | Read-only; the first call turns the debugger's Runtime domain on for that tab only (a signal some bot detection can notice, so never by default) and Chrome replays earlier messages; since perf wave 1 the browser's own messages (Log domain) also start with that first call (or `page_check` `console-errors`), so before it nothing is collected beyond what Chrome replays; text ≤ 500 chars, labelled untrusted; never logged |
| `page_network` | Requests the session tab made while BrowserZap was attached (every navigation attaches it): method, URL, type, status, duration, size, failure reason; `failedOnly`, `types`, `urlContains`, `limit` (≤ 200), `clear` | Read-only; headers, cookies and bodies are never read; the query string is kept for the page's own origin only (other origins: origin + path); ≤ 400 requests per tab in memory; never logged; injected long-polls/streams and telemetry beacons are left out (they are not the page working, see §4a) |
| `page_viewport` | See this tab at a built-in device (iPhone SE / 15 / 15 Pro Max, Pixel 8, Galaxy S23, iPad Mini / Air, Desktop 1280 / 1440 / 1920), a custom `width` + `height` (+ `scale`, `mobile`), a per-tab `zoom` 0.5–3, `reset: true`, or a `sweep` of up to six devices that screenshots the page once per device in one call. The result reads back horizontal overflow, the elements wider than the viewport (refs), text under 12 px and tap targets under 24 px (§4f) | Device metrics, touch input and the mobile user agent use the debugger BrowserZap already holds; zoom uses `chrome.tabs.setZoom` with per-tab scope. **No new permission.** The emulation ends when the session ends, when the person takes over (Stop / Take over / closing the panel) and on `reset`; the side panel shows "Viewing as <device> · Reset" while it is on |
| `page_measure` | One element's box, layout-relevant computed styles (display, position, width, height, margin, padding, font-size, colour, background colour, z-index, overflow), whether it is visible and the CSS reason when it is not, whether something covers it (role and name) and whether it makes a stacking context | Read-only; resolves like `element_click` (exact target, ambiguity refused); never returns the element's text content or a field value |
| `page_check` | Named built-in checks: `overflow`, `contrast` (WCAG AA), `tap-targets` (< 24 px), `images-without-alt`, `console-errors` | Read-only; counts and refs only — never page text or values. `console-errors` turns console capture on for the tab on its first call (Chrome replays earlier messages) |
| `page_request` | One captured request in detail: the request's and the response's **headers**, and the **response body** (64 KB cap). `index` (a record from `page_network`), `urlContains`, `part` (`headers` / `body` / `all`) | Read-only. `Authorization`, `Cookie` and `Set-Cookie` are **redacted**; the body stops at 64 KB, and the result says when it did. Since perf wave 1, response bodies are kept only for requests that finish after the tab's first `page_request` or `page_har`: that first call returns `bodyCaptureStarted: true` and says to repeat the action and ask again (owner decision 2026-12-09: no body buffers on any tab until asked, which saves memory on every tab the agent touches; the cost is that the first look after a failure has no body) |
| `page_stream` | WebSocket frames and EventSource messages of the session tab, from a bounded ring buffer (oldest dropped first): `kind` (`ws` / `sse`), `urlContains`, `limit` | Read-only. **Playwright MCP and Chrome DevTools MCP do not expose stream frames** — this is the one capture no other browser server can answer |
| `page_har` | HAR 1.2 of the tab's captured requests (the same request table `page_network` reads). `save: true` writes it into the screenshots folder and returns the path | Writes one local file when asked; nothing leaves the computer. Its first call also starts keeping response bodies (see `page_request`); a HAR carries only bodies `page_request` read |
| `page_dialog` | Answer a **pending** dialog — `alert`, `confirm`, `prompt` or `beforeunload`: `action` (`accept` / `dismiss`), `promptText` (the text a `prompt` is accepted with), `approvalId` | Accepting a `confirm` or `prompt` whose message deletes, pays or sends returns `USER_CONFIRMATION_REQUIRED` first, like a button with those words (answered in the side panel: the page is paused); dismissing never asks. An unhandled dialog freezes the page: nothing the agent sends runs and the next action `TIMEOUT`s. Every result that finds one carries `evidence.pendingDialog`, so a dialog is answered with this tool, never by retrying the action that timed out |
| `page_emulate` | Network throttling and emulation: `offline`, `latencyMs`, `downloadKbps`, `uploadKbps`, `cpuRate` (CPU slowdown), `mediaType`, `colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `geolocation`, `reset` (time zone and locale overrides are refused by Chrome for extensions, so they are not offered) | Same reset semantics as `page_viewport`: `reset: true` clears every override, it ends with the session, and the person taking the tab (Stop / Take over / closing the panel) ends it. **No new permission** |
| `page_styles` | `{ target }`: the CSS rules that match one element, **highest precedence first**, with the declarations that were overridden marked, custom properties resolved to the values that applied, and the source `url` and line when known | Read-only; resolves like `element_click` (exact target, ambiguity refused); returns CSS, never page text or a field value |
| `page_storage` | `{ kind, key?, limit? }` (`cookies` / `local` / `session`): cookie **metadata** (name, domain, path, expiry, flags) and storage keys **with their sizes** | Read-only, and **values are never returned**: no cookie value, no stored value; never logged |
| `browser_press_key` | One key: a named key, one printable character, or a chord (`ctrl+b`, `ctrl+alt+1`, `ctrl+enter`, `meta+shift+t`) (§4e). Or `text` (≤ 10,000 characters) instead of `key`: typed at the caret through Chrome's trusted input in one call, a line break pressed as Enter (0.9) | The grammar is validated before the page is touched (`INVALID_ARGUMENT`); Enter with or without modifiers inside a form is treated as submitting it (same approval rule); Enter on a focused button, link or `role=button`/`switch`/`menuitem` element, and Space (also with Shift) on a focused button, checkbox or switch, are gated on that control with the risk a click on it would get; the focus is read again after an approval (`STALE_SNAPSHOT` when it moved), and `text` with a space is refused (`INVALID_ARGUMENT`) while such a risky control has the focus. Space in a text field, text area, editor or canvas is typing and never asks. A submitting key (Enter with or without modifiers) holds, like a click, while the requests it started are still loading, up to 1.2 s and only when the page changed and then stayed quiet for 150 ms; other keys never hold (perf wave 2, B3). Evidence: `input` (`trusted`/`dom`) and `key`; on the in-page path also `defaultAction`. With `text`: `typedChars`, `lineBreaks`, never the text; `INVALID_ARGUMENT` for both or neither of `key`/`text` and for a line break that would submit a form; `TARGET_NOT_FOUND` when nothing has focus. The focus is read again before and after every line break: when it moved to another page, a sensitive field or a control that needs approval, typing stops with `POSTCONDITION_NOT_MET`, `typingStopped: true` and the count typed so far (type only the rest). In a canvas editor: `canvasEditor` (the app), `verified: false`, no network settle |
| `element_drag` | Drag: press on `from`, move, release at `to`, by `{dx,dy}` or along `path` (offsets inside `from`) (0.9) | Trusted mouse events; the browser's drag-and-drop events when the page starts one; a drop onto a delete/pay/send control asks first. Evidence: `drag` (`html5`/`mouse`), `points`; in a canvas editor `canvasEditor` and `verified: false` |
| `text_select` | Select a phrase in an editor or field (`target`, `text`, `occurrence`) (0.9) | Trusted mouse drag over the phrase, checked and corrected; evidence `method`, `selectedChars`, `format`; never echoes page text |
| `browser_scroll` | Bounded scroll of the page or an element | Sends a trusted wheel at the target (or viewport centre) when the debugger is attached, so wheel-driven lists load more; `scrollBy` is the fallback (`input: "dom"`); ≤ 5000 px |
| `style_apply` | Add CSS to the session tab as its own style sheet: `css`, `scope` (`tab`, the default, until the tab closes; or `site`, every page of this origin now and on later loads), optional `label`. Returns an id | CSS only, never JavaScript — nothing evaluates the value; 64 KB per site in total, 20 fixes per site; a selector naming a BrowserZap overlay host (`data-browserzap-*`, also through a quoted string, a CSS escape, `@scope` or nesting) and `@import` are refused; a tab's fixes share the same 64 KB; nothing leaves the computer (§4f) |
| `style_list` | The fixes that apply to this page: the site's and this tab's, each with id, scope, label, size in bytes and whether it is on | Metadata only; the CSS text is not returned and no page content is read |
| `style_remove` | Remove one fix by id: a tab fix from this tab, a site fix for this page's origin | Only a fix that applies to this page; a site fix is deleted, not just hidden |
| `chat_reply` | Write to the person in the side panel's chat, as the agent's own message (an answer to a message read with `feedback_get` / `feedback_wait`, or what it is about to do); shown in the tab group the person last wrote from | Shown only on this computer; the session log records its length, never the text; allowed while the person has control or a background run is going |
| `task_pause` / `task_resume` | Hand the tab to the user; wait (`waitMs`, default and max 60 s per call, with progress notifications; the MCP server waits in 20 s rounds) for them to hand back | Agent is locked out while paused; a **Your turn** prompt with **Done** is drawn on the page as well as in the side panel; resume re-observes the page and never assumes success |
| `browser_new_tab` / `browser_list_tabs` / `browser_switch_tab` / `browser_close_tab` | Tabs inside this session's tab group, plus its **workspaces** (0.8): tabs the person joined to the session by opening the side panel there, each in its own labelled group (`role: "workspace"`, `workspace: "<agent> · <site>"`). The first tab is the **main** tab; others are **helpers** (`role` in `browser_list_tabs` and `browser_new_tab`). Workspace tabs are never closed or trimmed by the session. `browser_close_tab { tabId? }` closes a helper (the current tab by default) and returns to the main tab; on the **main** tab (by `tabId`, or with no `tabId` while the main tab is current), or with `all: true`, it closes the whole session group and ends the task (perf wave 1): shared tabs, a hand-off tab the person typed in and tabs dragged out of the group are kept, ungrouped and noted, as at session end; the debugger, overlays, approvals and buffers are released. The MCP connection, session id and profile binding stay, and the next browser call starts a new group. Result: `finished: true`, `closed`, `kept` (counts) and the tab ids. While a hand-off is open (the person has the tab, `task_pause` or a refused sensitive fill), it is refused with `USER_ACTION_REQUIRED` like every other action (owner decision 2026-12-09): closing the group then could drop a page the person is still typing in; the agent waits with `task_resume`. `all: true` is sent to the extension as the `finish_task` action. Call it when the person asks to close the tab or the task is done. An extension older than that refuses the main tab (the MCP server turns that answer into `needs_user` with "update the BrowserZap extension"), and it does not know `finish_task`: such a build drops an unknown action without answering, so the bridge answers `UNSUPPORTED` at once instead of forwarding it, and the MCP server then closes the session's `helper` tabs one by one with `close_tab { tabId }` (never main, shared or workspace tabs) and returns `UNSUPPORTED` / `needs_user` with `finished: false`, `closed`, `kept` and the tab ids at the top level, as the current build reports them (a copy stays in `evidence` for older readers), and "update BrowserZap". It is never a workflow step and never recorded. At 5 tabs a new helper closes the least recently used one; after 2 min idle at most 3 remain; the session's tabs close when the task is finished (`browser_close_tab` on the main tab or with `all: true`) or the session ends (D-36, D-38) | A session cannot see, switch to or close another session's tabs, or a tab moved out of its group |
| `browser_set_session_name` | Label the Chrome tab group | Control characters stripped, ≤ 80 chars |
| `browser_set_mode` | Choose this task's mode, `mode`: `default` or `bypass`, before the first page call (0.9.3, D-0.10-3) | `default` is granted at once. `bypass` opens a small extension window that asks the person; the call waits like an approval, then answers `USER_CONFIRMATION_REQUIRED` while the question is open (repeat the same call to keep waiting). A no, or a closed window, is `PERMISSION_REQUIRED` and that agent cannot ask again. The first call that opens, reads or acts on a page fixes the mode: after it, a change is `PERMISSION_REQUIRED` in both directions. Result: `mode` and `fixed`; `browser_status` reports `session.mode` and `session.modeFixed`. The mode ends with the task, and the person's own switch always wins. Not a workflow step |
| `feedback_list` / `feedback_get` | Comment mode batches and messages the person sent from the side panel (docs/COMMENT_MODE.md): per entry `kind` (`comment`, or `message` for text typed in the message box, with no element and an optional page), the text, page, element (role, name, target, DOM path, test id), component and source file on development builds, and the element screenshot plus attached images (inline and as local paths). `feedback_get` returns the newest undelivered batch (or `id`) and marks it delivered unless `markDelivered: false`. Each batch is addressed to the agent that owned the panel's tab; a session sees only its own and unaddressed ones (docs/DECISIONS.md D-0.8-2) | Local files only; never form values; sensitive fields covered in screenshots |
| `feedback_wait` | Listen: wait up to `waitMs` (1–300 s, default 60 s) for this session's next message or note batch, then return it like `feedback_get` (oldest first); `timedOut: true` when none came. The panel shows the agent is listening meanwhile | Bounded poll of local files; progress every 5 s; a cancelled request stops at once |
| `workflow_record` | `start` / `status` / `stop` / `discard` recording of this session's successful page calls | Typed values become `{{parameters}}` and are kept only in memory unless both `BROWSERZAP_ALLOW_RECORDED_DEFAULTS=1` and `keepValues: true` permit defaults; refs become role + name; approvals are never stored |
| `workflow_save` | Save a workflow from explicit steps | Seven page tools only; no refs, no `approvalId`; no literal value for a sensitive-looking field; args validated against each tool's schema; a step may carry `waitBeforeMs` (0–30 000) and `retry { from, attempts, backoffMs, before }`, and `pace.waitBeforeMs` is the workflow default (docs/WORKFLOWS.md §4.7 — a pace the person set, never added automatically); `onFail: "skip"` marks an optional click, key, scroll or wait (§4.8) — never a fill, select or navigation |
| `workflow_list` / `workflow_get` / `workflow_delete` | Manage saved workflows | Local files only (docs/WORKFLOWS.md §6) |
| `workflow_run` | Replay a workflow (`params`, `startAt`, `approvalId`, `version`, `paramSets`, `background: true` → `runId` at once, `rerunFailed: runId`) | Every step runs through the live tool path; confined to the workflow's origins; stops at the first unverified step with `stoppedAt`; a step that finally fails leaves a local screenshot path; while a background run drives the tab, acting tools answer `TAB_BUSY`. `rerunFailed` resumes at the failed step only after a bounded `wait_for_state { actionable }` probe of its target (a failed step with no target, such as a bare key press, is not resumed in place), else at the nearest `browser_navigate`, else `RESUME_UNVERIFIED` with nothing run |
| `workflow_status` | one line on a background run (`"3/5 finished … running set 4, step 6/9"`); when finished, a compact result (counts, per set that did not complete: step, tool, target, code, cause, screenshot) and the report path; `cancel: true` stops it | Never returns parameter values; ≤ 700 bytes per set (docs/WORKFLOWS.md §5b) |
| `workflow_history` / `workflow_reports` | versions and restore; local run reports (`id` returns one report) | Reports hold no values or page text |

Browser tools are executed by the extension. `browser_status`, `browser_set_session_name`, `browser_downloads`, `feedback_*` and the `workflow_*` tools are
answered by the MCP server (`LOCAL_TOOLS` in `tools.js`); workflow steps are then sent as ordinary browser tool calls.
`browser_profile_info` and `browser_profile_probe` are local in the sense that matters: the bridge answers them for one
named profile, so they are never page actions and never move the session's tab group. The debugging tools —
`page_request`, `page_stream`, `page_har`, `page_dialog`, `page_emulate`, `page_styles` and `page_storage` — are the
opposite case: ordinary **page actions answered by the extension** in the session tab (never local tools), and
`page_request`, `page_stream`, `page_styles` and `page_storage` are read-only (`page_har` writes one local file only when
asked, `page_dialog` answers a dialog, and `page_emulate` changes how the tab is shown). **56 tools in all** (0.8.0 added
`chat_reply` and `feedback_wait`; 0.8.5 added `element_hover`; 0.9 adds
`page_viewport`, `page_measure`, `page_check`, `style_apply`, `style_list`, `style_remove`, `element_drag` and `text_select`;
0.9.1 adds `browser_profile_info` and `browser_profile_probe`, the seven debugging tools above, new fields on
`browser_list_profiles` and `browser_select_profile`, and new options on `browser_navigate` (`history`, `ignoreCache`) and
`screenshot_capture` (`fullPage`, `format`); perf wave 1 adds `form_fill`, `button`, `clickCount` and `modifiers` on `element_click`, `waitUntil` on `browser_navigate`, and `all` on `browser_close_tab`; 0.9.3 adds `browser_set_mode`). One extension action has no tool: `notify` (`INTERNAL_ACTIONS`), the "5 of 5 done" desktop
notification a finished batch sends — counts only.

**Lean tool profiles (`BROWSERZAP_TOOLS`).** The whole tool list is re-sent on **every** request, so its size is a
per-turn cost: the published list of 56 tools is ~54.2 kB (~13.6k tokens). (The 67.8 kB this section used to give was the raw `MCP_TOOLS` before the published list dropped the repeated target notes and length caps; it was stale.) A profile narrows what `tools/list` offers, by family
(`TOOL_FAMILIES` in `tools.js`). Default is `full`, so nothing changes unless someone opts in.

| `BROWSERZAP_TOOLS` | Tools | Bytes | Saves | Contains |
|---|---|---|---|---|
| `full` (default) | 56 | 54,230 | — | everything |
| `core+workflow` | 43 | 44,323 | 18% | core plus workflows |
| `core+debug` | 41 | 40,020 | 26% | core plus the debugging reads |
| `core` | 34 | 34,370 | 37% | page, styles, tabs, files, task |
| `core-lite` | 24 | 28,330 | 48% | page and task only, plus `browser_close_tab` |

Bytes are the published list (`publishedTools`, what `tools/list` sends), measured as UTF-8 bytes of `JSON.stringify` on
version 0.9.3. A tool that names the target shape more than once (`element_click`'s
`expect.target` / `targetGone`, `element_drag`'s `to`, `wait_for_state`'s `targetGone` / `actionable`) writes every
copy out inline: no `$ref`, because several hosts and model providers reject a type-less reference
(docs/MCP_COMPATIBILITY.md). That costs about 0.6 kB more than main's list, after shorter parameter notes won back
most of it; the owner's 53,000 B figure is a guide, not a limit.

Five rules make a profile safe, each pinned by `tests/tools-profiles.test.mjs`:

1. **A family is a name for a line that already existed**, not a new grouping: every one of the 56 tools belongs to
   exactly one, and the test fails if a new tool is added without one (it would otherwise vanish from `core`).
2. **No tool is ever renamed.** A saved workflow stores each step's tool **by name** on disk, so a rename would silently
   invalidate every workflow a user already has; and all the names together are under 1 kB, so prefixing them would *cost*
   bytes for no saving.
3. **`MCP_TOOLS` is never spliced.** `tests/contract.test.mjs` pins its length against this document and
   `workflow-service.js` resolves saved steps through it; the profile filters a **copy** in the `tools/list` handler.
4. **Hidden is not unreachable.** A profile controls *discovery*, not *access*: a client with a cached list, and any
   workflow whose step is hidden, keep working.
5. **Nothing disappears silently.** `page_inspect`, `browser_status`, `element_click`, `page_dialog`, `task_pause`,
   `task_resume`, `browser_close_tab`, `browser_list_profiles` and `browser_select_profile` are in **every** profile (an unhandled dialog or hand-off turns into a timeout otherwise);
   `initialize.instructions` names the hidden families and the exact fix; `browser_status` reports
   `evidence.tools: { profile, tools, hidden, hiddenFamilies, enableWith }`; and a typo in the variable falls back to
   `full` with a line on stderr rather than quietly hiding tools.

**Style fixes are not a script.** `style_apply` hands the text to the page as a constructed style sheet
(`CSSStyleSheet.replaceSync`, adopted by the document); nothing runs it as code. The pure rules (`src/styles/rules.ts`,
pinned by `tests/style-fixes.test.mjs`) enforce the cap and the overlay guard before anything reaches the page; CSS that
changes how `<html>` is shown is taken out at once and refused; and every overlay host pins its position, stacking and
visibility inline with `!important`, so a fix can never hide the Stop pill, an approval card or the hand-off prompt
(D-0.9-1).

Removed from upstream because they bypassed the safe path: coordinate/selector/first-text-match
`browser_click`, raw `browser_type`, `browser_get_dom` (returned password values), `browser_hover`,
`browser_request_user` (always timed out at the MCP layer), `execute_js` (never existed in BrowserZap).

## 2. Result envelope

Every tool returns one text block containing:

```json
{
  "ok": false,
  "traceId": "a1b2c3d4-7",
  "state": "ambiguous",
  "summary": "2 elements match name=\"Continue\" by name. Nothing was done. Use a ref from the candidates, or add role/within to narrow it.",
  "evidence": {},
  "nextAction": "Call again with one of the candidate refs, or add role/within.",
  "error": { "code": "TARGET_AMBIGUOUS", "message": "…" },
  "candidates": [
    { "ref": "e1", "role": "button", "name": "Continue", "context": "Billing account", "visible": true },
    { "ref": "e2", "role": "button", "name": "Continue", "context": "Shipping account", "visible": true }
  ],
  "page": { "url": "http://127.0.0.1:8788/ambiguous.html", "title": "Ambiguous buttons — BrowserZap" }
}
```

`state` is one of `completed · needs_user · ambiguous · failed`. MCP `isError` equals `!ok`.
`screenshot_capture` additionally returns an MCP `image` block and `screenshotPath`.

### Evidence after actions

| Field | Meaning |
|---|---|
| `navigated`, `urlChanged`, `domChanged`, `targetStateChanged` | What was observed after the action |
| `disclosureFallback`, `settleLimit` | Optional reason codes describing an unverified toggle or network activity near the settle limit. No page content. |
| `disclosureExpanded`, `navigationPending` | A verified disclosure opened or closed. Navigation is still possible. Inspect immediately or let the next action wait out the remaining window. If the page moved, re-inspect after `NAVIGATION_FAILED`. |
| `noObservableChange` | Nothing changed — the summary says the click "may have had no effect"; never reported as a plain success |
| `expectationMet` | Result of the caller's `expect` postcondition |
| `risk` | `reversible · external_side_effect · destructive · financial` |
| `verified`, `length`, `method` | Fill verification (length only — never the value) |
| `requestedUrl`, `finalUrl`, `redirected`, `crossOrigin` | Navigation outcome |
| `reResolvedStaleRef` | A stale ref was safely re-found by role + name in the same context (non-consequential actions only) |
| `changes` | `element_click` and `browser_press_key`: `{ added: [{ ref, role, name }], removed: [...], more? }`, each list capped at 12, `more` counting what did not fit. Read it before calling `page_inspect` again: often it already shows the dialog, menu or row the action produced (perf wave 1). `evidence.appeared` stays what it was (the modal a click opened; `element_hover`'s new controls) |
| `pressUnseen` | `element_click`: the press was sent but the in-page hit guard never saw it reach the target. On an `ok` result other evidence showed the click acted; on `POSTCONDITION_NOT_MET` nothing did, so check the page before clicking again (D-0.9-3) |
| `pressed` | `element_click`: `{ ref, role, name }` of the control the click really pressed, when it is not the named target (a button inside a clickable card, or the control under `offset`) |
| `typingStopped` | `browser_press_key` with `text`: the focus moved somewhere the text must not go, so only `typedChars` characters were typed |
| `timings` | Acting results: milliseconds per phase `{ settle, resolve, attach, glide, act, observe, panelWait, navigationGuard, follow, conclude, total }` and `engineCalls`. `panelWait` is part of observation while a disclosure becomes visible. `navigationGuard` is time spent on the previous action’s outstanding navigation check. `requests` (part of `observe`, element_click only) is how long a settled page was held for the click's own requests. `prepare` (the extension's tab lookup, "since you were last here" reads and tab lock before the action) and `extension` (receipt to reply in the extension) say where time outside `total` went. The session log keeps them (`browserzap --logs --timings` prints p50 / p90 per tool and phase) |
| `waitedForSettleMs` | How long the action waited for the page to settle before acting (only when it waited; a quiet page pays nothing) |
| `siteError` | `{ status, text }` — the site's own error page, when the page is showing one (§4d) |
| `fieldFilled` | `task_resume` after a sensitive hand-off: whether the field now has content — a boolean, never the value |
| `pendingDialog` | A dialog is waiting on the tab (`kind`: alert / confirm / prompt / beforeunload, and its message). Nothing the agent sends runs until `page_dialog` answers it, so a `TIMEOUT` on a page with one is this, not a slow site |

Click, fill and select results also carry `ref` and `element: { role, name, context }` (the element acted on; `role` is
omitted for `select_option`). Workflow recording uses it to replace a short-lived ref with a stable target.

### Waiting for the person (0.9.3, D-0.10-6)

A call that needs the person does not come back until they answered, or until 58 s after it started
(`BROWSERZAP_PERSON_WAIT_MS`: 0 answers at once, at most 300000). The result is then the one of the finished step, with
`evidence.waitedForPersonMs`. This holds for approvals, sensitive fields, `task_pause`, `browser_set_mode`, dialogs, uploads,
`form_fill` and a single `workflow_run`; not for batches and background runs. Without an answer the envelopes below come back:
make the same call again (with its `approvalId`), or call `task_resume`, without ending the turn. Progress notifications are sent
meanwhile, and a cancelled call stops waiting.

### The hand-off envelope

`field_fill` on a sensitive field, and `task_pause`, both return `needs_user` and never a value:

```json
{
  "ok": false,
  "state": "needs_user",
  "summary": "\"Password\" is a sensitive field (password field), so it is for the user to fill. BrowserZap types into it only in bypass mode.",
  "pauseId": "3f2c…",
  "sensitive": "password field",
  "target": { "ref": "e4", "role": "textbox", "name": "Password" },
  "error": { "code": "USER_ACTION_REQUIRED", "message": "…" },
  "nextAction": "The user has been asked to type it. Call task_resume now (waits up to 60 s per call) until they press Done, then continue."
}
```

While that hand-off is open every other action is refused with `USER_ACTION_REQUIRED` (it is the same lock as
`task_pause`). `task_resume` returns `ok` once the person presses **Done** on the page or **Hand back to AI** in the
side panel, with `evidence: { urlChanged, navigated, fieldFilled? }` — `fieldFilled` is present (true/false) when the
hand-off named a field that is still on the same document. The person is asked in four places: the page (a **Your turn**
card with **Done**, a ring around the field, and focus in it), the side panel, a Chrome notification, and this envelope.
The card says plainly what to do — type here, then press **Done**, do not submit the form — and if the page moves while
it is open (a login redirect, or the person submitting the form themselves) the card on the new document says the page
changed and offers **Done** again. Only a **trusted** click on Done counts, only from the session's own tab; the button
is out of the tab order so no agent key press can reach it. The toolbar badge shows while a hand-off waits.

`browser_status` evidence includes `recording` (workflow name or null) and
`autoLaunch: { enabled, launched, launchedAt? }` — whether BrowserZap may open Chrome itself, and whether it
did so in this session (docs/AUTO_LAUNCH.md).

## 3. Error taxonomy

| Code | State | Typical cause | What the agent should do |
|---|---|---|---|
| `INVALID_ARGUMENT` | failed | Schema violation, unknown parameter; or a call id already in use by another session's call (custom session ids only, C5) | Fix the call — nothing reached the browser |
| `PROFILE_REQUIRED` | failed | More than one Chrome profile is connected and this session has not chosen one; nothing was done. The result carries the profile objects, the names each one answers to and a three-step `nextAction` (docs/MULTI_PROFILE.md) | Follow the `nextAction`: `browser_list_profiles`, match the person's words to a `label`, an alias or a unique substring, then `browser_select_profile` — `browser_profile_probe` when they said "logged in". Private/Incognito is never a profile |
| `REBIND_REQUIRED` | failed | `browser_select_profile` asked to move a session that has already acted, without `rebind: true`. Nothing changed. Its tabs in the old profile close when the move is made, because that profile's session ends (`bindSession` → `session_end` → its tab group is cleaned up). `evidence.rebindRequired: true` | Say which tabs will close and to whom, then repeat with the same profile and `rebind: true` — or start a new session in that profile |
| `NO_ACTIVE_TAB` | failed | Session tab closed, or another tab of the session's group became active (the user clicked it, or Chrome activated it after a close). Reported **once**, nothing done (D-21) | `browser_list_tabs` + `browser_switch_tab`, or `browser_new_tab` / `browser_navigate`, then `page_inspect` |
| `UNSUPPORTED_PAGE` | failed | `about:blank`, `chrome://`, Web Store, error page | Navigate to an http(s) page |
| `PERMISSION_REQUIRED` | failed | User pressed *Cancel* on Chrome's debugging bar; tab of another session | Ask the user |
| `TARGET_NOT_FOUND` | failed | No exact match (near misses in `candidates`) | `page_inspect` or `wait_for_state` |
| `TARGET_AMBIGUOUS` | ambiguous | 2+ matches; **nothing was clicked**, and a `wait_for_state` target that is ambiguous answers at once instead of timing out | Use a candidate `ref` or add `role` / `within` |
| `TARGET_NOT_INTERACTABLE` | failed | Hidden, disabled, read-only, covered by another element | Change page state or hand off |
| `STALE_SNAPSHOT` | failed | Ref's element removed/renamed, or page reloaded | `page_inspect` again |
| `UNSUPPORTED_CONTROL` | failed | Custom combobox in `select_option`, non-text field in `field_fill` | Use clicks, or hand off |
| `UNSUPPORTED` | failed | A 0.9.1-only answer was asked of a profile whose extension is older than 0.9.1 (`profile_info`, `profile_probe`); nothing was read or opened. The profile is listed with `supported: false`. Also any action the connected build does not accept (its hello `actions` list, or the 0.9.1 set for a build that sends none), e.g. `browser_close_tab { all: true }` on the store 0.9.1 build: answered by the bridge at once, `evidence.unsupportedAction` names it | Ask the person to update BrowserZap in that Chrome profile (`chrome://extensions` → Update), then repeat the call |
| `POLICY_BLOCKED` | failed | Origin outside allowlist, blocked scheme, user denied approval, approval used for a different element, or the kind of action is set to Block in the user's Settings → Permissions | Do not retry |
| `USER_ACTION_REQUIRED` | needs_user | Sensitive field, CAPTCHA/MFA page, user has control | A sensitive field starts a hand-off: `pauseId` is returned and the person is asked in the page itself. Call `task_resume` (waits ≤ 60 s) until they press **Done**, then continue |
| `USER_CONFIRMATION_REQUIRED` | needs_user | Consequential action; `approvalId` returned | Ask the user to press **Approve once** on the page card beside the element (or in the side panel), then repeat the call with `approvalId`. The call has already waited for them (see below), so this means: not answered yet |
| `POSTCONDITION_NOT_MET` | failed | `expect` not satisfied in time, or a `requestDone` wait saw its request answer 4xx/5xx or fail | **Do not repeat consequential actions**; check with `wait_for_state` / `page_inspect` |
| `NAVIGATION_FAILED` | failed | DNS / connection / non-web final page | Check the URL |
| `SITE_ERROR` | failed | The page is the site's **own** error page (an in-app 500, "something went wrong"), usually because the app was not ready when the action ran (§4d). `evidence.siteError: { status, text }`. Waitable in the sense that a replay can clear it by going back | Wait a moment, then `browser_navigate` back and retry; a saved workflow retries from the last page-opening step on its own (docs/WORKFLOWS.md §4.7) |
| `TIMEOUT` | failed | Bounded wait expired; page unresponsive | Inspect before repeating anything |
| `CANCELLED` | failed | MCP `notifications/cancelled`, or the session's own tabs were closed (`browser_close_tab { all: true }`), the person took over the tab, or the session ended while the call was running: a call whose cancel signal is set reports `CANCELLED` whatever error its tab closing caused (perf wave 2, C2) | — |
| `TAB_BUSY` | failed | Another session holds the tab lock | Retry later |
| `DIALOG_OPEN` | failed | The page shows a JavaScript dialog (alert, confirm, prompt, "leave this page?") and is paused until it is answered; nothing was done. `evidence.pendingDialog` names it. An action that *opens* a dialog does not fail: it completes at once with `evidence.pendingDialog` (0.9.1) | `page_dialog` (`accept` / `dismiss`), then repeat the call |
| `BRIDGE_DISCONNECTED` | failed | Bridge or extension not reachable | `browser_status`, then ask the person to run `browserzap doctor` |
| `EXTENSION_NOT_CONNECTED` | needs_user | No Chrome profile with the BrowserZap extension is connected and BrowserZap could not get one (auto-launch off, Chrome already running with the extension disabled, or it did not connect within `CHROME_LAUNCH_WAIT_MS`). Nothing was done | Ask the user to load or enable the BrowserZap extension and pair it from its side panel, then repeat the call (docs/AUTO_LAUNCH.md) |
| `CHROME_NOT_FOUND` | needs_user | No profile is connected and Google Chrome is not installed where BrowserZap can find it. Nothing was done | Ask the user to install Google Chrome (or open it themselves) with the extension loaded |
| `WORKFLOW_NOT_FOUND` | failed | No saved workflow (or version) by that name | `workflow_list` / `workflow_history` |
| `RESUME_UNVERIFIED` | failed | `rerunFailed`: the page is not where the failed step expects it (the probe did not find its target) and the workflow has no earlier `browser_navigate` to start from. **Nothing was run** — no click was sent | Open the page the workflow starts on, or save it with a `browser_navigate` first, then run it from the start |
| `INTERNAL` | failed | Bug | Report it |

## 4. Targets

```json
{ "ref": "e12" }
{ "role": "button", "name": "Continue", "within": "Billing account" }
{ "label": "Email address" }
{ "href": "/about.html" }
{ "text": "e.g. 555-0100" }
```

Matching runs in tiers (ADR-003): **ref → label → href → exact accessible name → exact visible text →
text inside a clickable region → placeholder → plain visible text (`text` only).** Comparison is exact after whitespace collapsing and case folding — never substring.
Each tier stops the search: two matches in a tier are `TARGET_AMBIGUOUS` even if a weaker tier would
be unique. **Clipped names (perf wave 1):** a `name`, `text` or `within` copied from a snapshot that clipped it ends in
"…"; when at least 12 characters come before the "…", it matches by that prefix (still exactly one match, else
`TARGET_AMBIGUOUS`). A shorter one ("Save as…") must match exactly. `within` first tries the element's *nearest* labelled container, then any labelled ancestor.
Open shadow roots are searched; iframes are not, same-origin ones included (cross-origin frames are counted in
`snapshot.limits`).

### Clickable non-semantic regions

Many apps (React admin tables, account pickers) put a click handler on a plain `<tr>` or `<div>` and show
the intent with `cursor: pointer` — no role, no `<button>`, no tab stop. These are listed with
**`role: "clickable"`** and named by their visible text; the role is the same whatever the element's
implicit role would be. `clickable: true` is not a separate field — the role says it.

An element is a clickable region when all of these hold:

- it is not, does not sit inside, and does not contain an interactive control (buttons, links and fields
  are always listed as themselves — no duplicates);
- its computed `cursor` is `pointer`, or it has an inline `onclick`, or `tabindex` ≥ 0;
- its parent's computed cursor is **not** `pointer` (cursor is inherited: the outermost element of a
  pointer region is the region, so a clickable row is one target, not one per cell);
- it is visible and not disabled, and it has visible text to be named by.

Targeting: a `text` (or `name`) target also matches a clickable region whose whole text matches exactly,
and — one tier lower — a leaf inside it (`"AP-10172"` in a clickable row selects the row). The match
resolves to the region, so the click lands on it and bubbles to its handler. Uniqueness is unchanged: two
regions holding the text are `TARGET_AMBIGUOUS` with their candidates, never a guess. Modal scoping
applies, so while a dialog is open only its clickable regions count. Risk classification uses the region's
text, so a clickable "Delete" or "Pay" needs side-panel approval exactly like a button, and click
verification is the same (the summary says "no page change was observed" when nothing changed).

**Plain visible text (D-33).** Some apps give no hint at all: the handler is attached by the framework, with
no pointer cursor, `onclick` or tab stop. When nothing above matches a `text` target, it resolves to the
visible element whose own text is exactly that text (outside any control, never a header cell). If that
element is in a table row or list item that holds no control, the row is the target; otherwise the element
itself, and the click bubbles to whatever listens. These are not listed by `page_inspect` (nothing marks
them), but the result names them `role: "clickable"`. Modal scoping, `within`, uniqueness
(`TARGET_AMBIGUOUS`), risk and click verification are the same as above.

`snapshot.counts.clickable` is how many were found in scope and `counts.clickableReturned` how many are
listed; `limits.clickableTruncated` with `limits.note` says when the cap (60, and whatever `maxElements`
leaves free) hid some. Use `within` to reach the rest.

**How containers are named** (the `context` of every snapshot element and candidate, and what `within` matches):

| Container | Name |
|---|---|
| Any element with `aria-labelledby` / `aria-label` | That label |
| `section`, `article`, `aside`, `nav`, `main`, `form`, `fieldset`, `dialog`, `header`, `footer`, `li`, `table`, `tr`, ARIA region/group/dialog/form/tabpanel/navigation/listitem/row | Its own heading, `legend` or `caption` (direct child) |
| Table row (`tr`, `role=row`) without one | Its row header, else its first cell that has text and no controls (`"Edit" within "Jordan Lee"`) — 0.3.0 |
| List item / `article` without one | Its first visible text that is not, and does not hold, a control (not `<label>` text) — 0.3.0 |
| **Repeated card** — one of ≥ 2 sibling elements with the same tag and class that holds a control | Its first visible text (a div-only card's title: `"Choose plan" within "Pro"`, not "Pro Max") — 0.3.0 |

Names are compared exactly (after whitespace and case folding), so `within: "Pro"` never matches "Pro Max" and
`within: "Jordan Lee"` never matches "Jordan Leeds".

**Open modal dialogs.** While a native modal `<dialog>` or a visible `aria-modal="true"` dialog is open, only the
controls inside it are candidates and only they appear in `page_inspect` — as for a person, the page behind is out
of reach. A background "Confirm" never makes "Confirm" ambiguous (0.3.0). The page's headings behind an open modal are
left out of the snapshot too (0.9.3).

**Popups without dialog markup (0.9).** A plain layer that covers the page counts too: pinned (`position: fixed`),
over at least 85 % of the viewport in both directions, the topmost element at 60 % of nine sample points, and
holding at most half of the page's visible controls (a full-screen app shell holds nearly all of them, so it is the
page, not a popup). Rules in `src/engine/popup-rules.ts`. `snapshot.modal` is then
`{ kind: "popup", name, outside, close }`; for a real dialog `kind` is `"dialog"`. `close` is `{ ref, name }` for
the control that closes it, listed first in `elements`: a "×"-like symbol, a close word in common languages
(Close, Fermer, Cerrar, Schließen, No thanks…), a close `aria-label`/`title`, or a `close`/`dismiss` class, on
something a person can click and no bigger than a button. `close` is `null` when there is none, and `nextAction`
then suggests Escape. The page_inspect summary says "A popup covers the page… Its close control is eN".

**Drag and click-at-a-point (0.9, `src/pointer/`).** `element_drag` presses on `from`, moves, and releases: at `to`
(another element; `toOffset` aims inside it), `by` (`{ dx, dy }` px) or along `path` (2 to 200 offsets inside `from`,
for a stroke on a canvas). `fromOffset` presses on a point inside `from`. Offsets are CSS px from the element's top-left
corner; an offset outside the element is `INVALID_ARGUMENT`, one off screen `TARGET_NOT_INTERACTABLE`. Moves are
trusted `Input.dispatchMouseEvent` events in steps of at most 40 px (at least 12 per segment); a page that starts the
browser's own drag and drop gets `Input.dispatchDragEvent` dragenter/dragover/drop through `Input.setInterceptDrags`
(`evidence.drag` is `"html5"`, otherwise `"mouse"`). Dropping onto a control whose risk needs confirmation ("Delete
item", "Move to trash") asks first, like a click on it. `element_click` takes `offset` to click a point inside the
target. `evidence.timing` (`find`, `prepare`, `drag`, `watch`, ms) says where a drag spent its time.

**Selecting text (0.9, `src/selection/`).** `text_select { target, text, occurrence? }` selects the phrase inside an
editor (contenteditable) with a trusted mouse drag from just inside its first character to just inside its last, so the
editor sees a person selecting and shows its toolbar; then it checks the selection, and when the drag snapped to more
or less text it sets the exact range directly (`evidence.method`: `mouse`, `set`, or `field` for an input or textarea,
which selects with `setSelectionRange`). Matching is exact, then ignoring case and space kinds; `occurrence` picks the
n-th match. `TARGET_NOT_FOUND` when the text is not there. Evidence: `selectedChars`, `format` (`bold`, `italic`,
`underline`, `link`); never the page's text. After ctrl/meta + b, i or u, `browser_press_key` reports `format` at the
caret, and a `field_fill` into a rich editor reports it when bold/italic/underline is on.

**Background by default (0.9).** Session tabs work in the background; `browser_switch_tab` without `tabId` brings the
session tab to the front and focuses its window, for when the person asks to watch. A canvas editor in a hidden tab
is kept drawing during agent actions (`Page.startScreencast`, 64 px frames acknowledged and dropped, stopped 10 s after
the last action), because Chrome stops drawing hidden tabs. Not available inside workflows yet (the recorder does not record drags). The page's canvas surface comes with
its `width` and `height` in `snapshot.canvas.surface`.

**Cookie and consent banners (0.9).** When a block whose text is about cookies or consent (or a consent popup as a
whole) holds Reject / Accept / settings buttons (labels in EN, FR, DE, ES, IT, NL, PT; `src/engine/popup-rules.ts`),
`snapshot.consent` is `{ reject, accept, settings }`, each `{ ref, name }` or `null`, and they are listed right after
a popup's close control. Accept inside a consent banner is `external_side_effect` (asks), Reject and settings are
`reversible`.

**Canvas editors (0.9).** Google Docs, Sheets, Slides and Figma (by address and markup), or any page whose main
surface is a large `<canvas>` while keys go to a hidden input: `snapshot.canvas` is `{ app, surface }`, where
`surface` (`{ ref, name }`, listed first, role `clickable`) is the page to click to put the caret there. The note says
to type with `browser_press_key` `text` and check with `screenshot_capture`, since canvas content is not in the DOM.
`src/engine/canvas.ts`.

**Ambiguity lists up to 50 candidates** (was 8), each with its `context`, so an agent can always choose one by ref
or retry with `within`; the summary says when more than 50 matched.

A `ref` is stable while its element stays in the document with the same role and accessible name —
attribute churn (ids, `data-*`) does not invalidate it. Removal, renaming or navigation does.

## 4a. Waiting (ADR-007)

Every wait is a poll with a bound; nothing is a fixed sleep. A ready page costs no waiting.

| What | Default | Set with | Polls every | Notes |
|---|---|---|---|---|
| **Settle before a click / fill / select / key press / scroll** | quiet for **500 ms**, at most **5000 ms** | fixed (`LIMITS.SETTLE_QUIET_MS`, `SETTLE_MAX_MS`) | 100 → 250 ms | Nothing of the page's own may still be coming from the network (long-polls and streams ignored, below). The condition a person satisfies by looking, before acting on a single-page app: a person who clicks within 1–2 s of a dashboard appearing is normally fine; a replay that acts at once is not (D-34). **A quiet page costs one look at an in-memory request table — no wait, no evidence field.** Only `waitedForSettleMs` is reported, and only when it waited. The settle is part of the action's `timeoutMs` budget, not extra on top of it |
| Target of `element_click` / `field_fill` / `select_option` exists and is usable (rendered, enabled, not covered, option present) | **5000 ms** | `timeoutMs` (100–120000) | 50 → 250 ms | Only `TARGET_NOT_FOUND` / `TARGET_NOT_INTERACTABLE` are waited on; ambiguity, stale refs, policy and sensitive fields answer at once. A page too busy to answer (main thread blocked) is retried within the wait. **Early stop (perf wave 1, owner-confirmed; ADR-007 revision):** a target given by name (no `ref`) with no `timeoutMs`, still `TARGET_NOT_FOUND` with near misses listed, on a page whose DOM has not changed for 1 s and with none of its own requests in flight, fails after about 1 s instead of 5 s; pass `timeoutMs` to wait the whole bound (a control a timer renders). Evidence: `waitedForTargetMs` (only when the target needed more than the first check — a ready target costs no wait), `pageBusyMs`; failures say `(waited N ms)` |
| A click's effect, no `expect` | 1500 ms | `timeoutMs` | 40 ms | Ends once the page changed and was quiet for 150 ms; otherwise `noObservableChange` |
| Click `expect` | 5000 ms | `timeoutMs` | 40 ms | `POSTCONDITION_NOT_MET` when it does not hold |
| `wait_for_state` | as given | `timeoutMs` (≤ 120000) | 40 ms | A `target` that matches 2+ elements answers at once with `TARGET_AMBIGUOUS` (state `ambiguous`) and the candidates, as `element_click` does — waiting cannot make a match unique |
| `wait_for_state`: `actionable`, `indicatorGone`, `networkQuiet`, `requestDone` | as given | `timeoutMs` | 40 → 250 ms | The resolver vocabulary (0.6.0). `actionable`: visible, enabled, uncovered **and stable** (the same point on two consecutive checks). `indicatorGone`: no visible spinner, progress bar or "Loading…". `networkQuiet`: no tracked request in flight and 500 ms quiet; a page that repeats one request at a regular interval is learned as polling and never counts as busy. `requestDone`: a matching request answered 2xx/3xx; a 4xx/5xx or a failed request stops the wait at once with `POSTCONDITION_NOT_MET`, `evidence.requestStatus` and no further waiting |
| `browser_navigate` | 15000 ms | `timeoutMs` (≤ 120000), covering both the server's answer and the load | 25 ms | Woken by Chrome's page events, re-checked every 250 ms. `loaded: "full"` once `complete` for 60 ms; `loaded: "dom"` at DOMContentLoaded plus `networkAlmostIdle` (perf wave 1), or once the DOM has been ready for 1.5 s while something (an image, a tracker) never finishes. `waitUntil: "load"` accepts only `"full"`. A server that does not answer in time: `TIMEOUT`, `waitingFor: "server response"` |

**Evidence-based waits (0.6.0).** The four resolver kinds finish only when their condition is true, and they end
honestly: a wait whose condition has not moved for `STALL_MS` (3 s) returns `TIMEOUT` with `stalled: true`, and every
timeout says `notReady` — "3 request(s) still in flight", "is disabled.", "the request has not started yet". Something
the page is still working on is *not* a stall: a request in flight, a visible spinner, or a target that is present but
not usable yet keeps the wait alive up to `timeoutMs`. The original `urlContains` / `text` / `target` / `targetGone`
waits are unchanged and never stall: a page that reveals content on its own timer looks idle, and the caller gave the
bound.

**Requests are matched by method and path only.** `requestDone.pathContains` is matched against the request's path;
query strings, headers and bodies are never read or stored. A `*` in it stands for any characters — the recorder writes
`/api/orders/*` for `/api/orders/10172`, so a recorded expectation names the request without keeping its id.
`browser_downloads`-style folder watching is unrelated: this uses the debugger's request table for the session tab, the
same table the settle and diagnosis use.

**How long the caller waits.** The MCP server and the side-panel runner wait for each call as long as every wait in it
can take, plus 15 s, and never less than 45 s (`bridge-server/limits.js` `callDeadlineMs`). For example, a click with
`timeoutMs: 70000` may wait 70 s for its target, 20 s on an approval and 70 s for its effect. A workflow run may use
10 minutes of active time; time spent waiting for a person's approval does not count.

**A click's `timeoutMs` is its whole budget** (audit AU-32): finding the target uses part of it, and watching for the
effect gets what is left (at least 1.5 s, or 5 s with `expect`). Before, both waits got the full `timeoutMs`.

**Why it was slow, or failed (`likelyCause`).** A click, fill or select that waited 1 s or more for its target, and every
failed click, fill, select, wait or navigation, carries `evidence.likelyCause`:

| `likelyCause` | Meaning | Extra evidence |
|---|---|---|
| `server_slow` | A page or API request had been waiting for the server for over 1 s | `slowestRequest`: `{ url (origin + path), type, ageMs }` |
| `server_error` | The server answered with an HTTP error | `httpStatus`, `retryable` |
| `still_rendering` | The page shows a spinner, progress bar, `aria-busy` region or a "Loading…" status | `busyIndicator` (its text) |
| `downloading` | The page is still loading (`readyState`, or requests pending) | `readyState`, `pendingRequests` |
| `page_busy` | The page's main thread did not answer | `pageBusyMs` |
| `not_on_page` | Nothing loading, nothing in progress: the element is not on this page | `pendingRequests: 0` |
| `site_error` | The app replaced the page with its own error page (an in-app 500, "something went wrong") | `siteError: { status, text }` |
| `press_unconfirmed` | `element_click` only: the press was sent, but the in-page guard never saw it reach the element and the page showed no effect (`pressUnseen`). The element is there; check the page before clicking again, since a retry could act twice | `pressUnseen: true` |
| `unknown` | Not enough to tell (the network is visible only while the debugger is attached, which every navigation does) | |

A failure's `summary` ends with one sentence saying the same, e.g. *"Likely cause: the server is slow (still waiting
for https://shop.example/api/orders, 28 s)."* Requests are seen through the debugger's Network domain, as origin +
path only; BrowserZap makes no request of its own. A long wait is **never** cut short because the page looks idle: a
page that reveals content on its own timer looks exactly like an idle one, and the caller chose the bound.

**Requests that are not the page's own are ignored** (`src/actions/request-filter.ts`, one list). Antivirus web
protection injects its own long-poll — Kaspersky's
`gc.kes.v2.scr.kaspersky-labs.com/<guid>/<guid>/longpooling` never finishes — and extension URLs, `EventSource` /
`WebSocket` connections and any path containing `longpoll`, `longpooling`, `eventsource` or `socket` behave the same
way. None of them is the page waiting on its server, so they never become `slowestRequest`, never make
`likelyCause: "server_slow"`, and are not counted in `pendingRequests`.

**Live pages.** A node that keeps changing on its own (a ticker, carousel, clock or spinner: three bursts of changes
within 3 s), or that was already changing in the 1.5 s before the action, does not count as the page reacting to a
click. A click with no effect on such a page now reports `noObservableChange` instead of "the page changed", and does
not wait for the page to go quiet. This needs the page watched for about 1.5 s first (any earlier call does that).

**Polling cost.** Verification and `wait_for_state` poll at 40 ms, backing off to 250 ms, and drop back to 40 ms after
any change, so a click is noticed settling at once and a one-minute wait costs the page about 240 checks instead of
1,500.

**Navigation evidence.** `loaded`, `elapsedMs`, and from the page's Navigation Timing: `httpStatus`, `ttfbMs`
(first byte), `domContentLoadedMs`, `loadMs` (ms from the start of the navigation). An error status adds
`retryable`: true for 408, 425, 429, 502, 503 and 504 (wait and try again), false otherwise.

## 4b. MCP metadata

Every tool has a `title` and MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`).
`element_click`, `browser_press_key`, `workflow_run`, `workflow_delete` and `page_dialog` are marked potentially
destructive — accepting a `confirm` can submit, delete or leave the page. The seven debugging tools carry the same
annotations as their neighbours (`page_request`, `page_stream`, `page_har`, `page_styles` and `page_storage` are
read-only; `page_emulate` is not). The server negotiates MCP `2025-06-18`, `2025-03-26` and `2024-11-05`. See
MCP_COMPATIBILITY.md.

## 4c. When no extension is connected (auto-launch)

A browser tool that would reach the extension first checks the bridge's connected profiles. If none is
connected, the MCP server opens the user's own Google Chrome once (never with an automation flag, a debug port
or a temporary profile) and polls for an extension for up to `CHROME_LAUNCH_WAIT_MS` (**20 s**, in
`bridge-server/limits.js`). If Chrome is already running, it waits **3 s** instead. A call that is cancelled
during the wait stops it. Local tools (`workflow_*`, `browser_list_profiles`, `browser_select_profile`,
`browser_profile_info`, `browser_profile_probe`,
`browser_set_session_name`) and `browser_status` never start Chrome. The wait sends MCP progress when the
client supplied a `progressToken`. Failures are `EXTENSION_NOT_CONNECTED` or `CHROME_NOT_FOUND`, both
`needs_user`. `BROWSERZAP_AUTO_LAUNCH=0` turns it off. Full behaviour and opt-out: [AUTO_LAUNCH.md](AUTO_LAUNCH.md).

## 4d. A site's own error page (`SITE_ERROR`)

Sites draw fast and load their data slowly. A replay that acts the moment a control exists can be
faster than the app's API; the app then renders **its own** error page (the first real-site run hit
an h1 "500", "Error", "Looks like we have encounted an error.", a "Go Home" link), and that page
never recovers by itself. An error page is a page change, so before 0.4.0 the click was reported as
"the page changed" and the next wait failed with no useful reason.

The page engine decides, conservatively (`src/engine/site-error-rules.ts`, pure and unit-tested):

- an **h1** whose text is `404`, `500`, `502`, `503` or `504` (also "500 Internal Server Error",
  "Error 502", "HTTP 503"); an **h2** only when it spells the status out — a bare "500" in a section
  heading could be a price tier;
- or a known phrase in an h1/h2 ("something went wrong", "we have encountered an error", "internal
  server error", "service unavailable", "an unexpected error occurred", "this page isn't working",
  "page not found");
- or a known phrase anywhere in the main content **plus** a 5xx response to the page's own last
  XHR/fetch (origin + path only, from the debugger's Network domain).

A bare "500" in a price, a table cell or the body is never a signal on its own.

Results:

- `element_click`, `browser_press_key` and `browser_navigate` whose result is a site error page
  return `ok: false`, code **`SITE_ERROR`**, `likelyCause: "site_error"`, `evidence.siteError:
  { status, text }` and a `nextAction` — never a success, never "the page changed".
- A `wait_for_state` that times out on such a page returns `TIMEOUT` with `likelyCause: "site_error"`
  and the same `evidence.siteError`.
- `page_inspect` reports `snapshot.siteError` (null on an ordinary page) and says so in its summary.
- A workflow step that meets `SITE_ERROR` is recovered by repeating a group of steps
  (docs/WORKFLOWS.md §4.7).

## 4e. Input fidelity (0.8.5, F-1…F-6)

The page engine never writes text by rewriting a DOM node. Every text field is filled through Chrome's own editing
path, the same events a person's keyboard produces, so React/Vue/Angular forms, autocompletes, masks, counters and rich
editors see the change.

**Fill modes (`field_fill`).**

| Target | How it is filled | Evidence |
|---|---|---|
| `<input>` / `<textarea>` (text-like) | Focused and its text selected by the page engine; the value typed from the service worker as real keystrokes: per character one `Input.dispatchKeyEvent keyDown` carrying the text (Shift for shifted characters) and a `keyUp`, so the page sees keydown, keypress, beforeinput and input (≤ 2000 characters; a character with no US-layout key, and anything above the limit, is `Input.insertText`) | `method: "trustedTyping"`, `input: "trusted"`, `length` |
| `date`, `time`, `datetime-local`, `month`, `week`, `color`, `range` | The value setter plus `input`/`change` events (there is no caret to type at) | `method: "nativeSetter"`, `fieldKind: "special"` |
| checkbox / radio | The unchanged toggle path (a trusted click) | `input: "trusted"`/`"dom"` |
| single-block contenteditable | A trusted click places the caret; only that block's text is selected and typed over (an empty block is typed into) | `fieldKind: "rich"`, `mode: "replace"`/`"insert"`, `blockExists`, `blockCount` |
| multi-block contenteditable host (Medium, Notion) | **Never selected.** The caret goes to the end of the last block and the text is appended | `fieldKind: "rich"`, `mode: "append"`, `blockExists`, `blockCount` |

Sensitive fields are handed to the person (`USER_ACTION_REQUIRED`, with the field's kind and never a value); in bypass mode
passwords and one-time codes are typed (D-0.10-5). There
is no `textContent` fallback: if trusted input cannot be delivered, the call fails with `PERMISSION_REQUIRED` or
`POSTCONDITION_NOT_MET` instead of rewriting the page.

**Honest verification.** After typing, the field is read back through a bounded poll (no fixed sleep). An exact match is
`verified`; the same letters and digits with different presentation (a phone mask, uppercase in a controlled input,
currency separators) is `verified` with `note: "reformatted by the page"`; anything else is `POSTCONDITION_NOT_MET`
("the page did not keep the text") with `requestsStarted` saying whether the page reacted. For a rich editor the target
block must still exist and the block count must have survived. The value is compared inside the page and is never
returned.

**Background tabs.** `Emulation.setFocusEmulationEnabled` is enabled when the debugger attaches, so clicks, keys and
typing use the trusted path even when the tab is not in front; the person is not pulled to it. The in-page fallback
(D-14) remains only for a tab where Chrome refuses the debugger, and the result says `input: "dom"`.

**Key grammar (`browser_press_key`).** One named key (`Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `ArrowUp`,
`ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp`, `PageDown`, `Space`, `F1` to `F12`), exactly one printable character,
or either with modifiers joined by `+` (`ctrl`, `alt`, `shift`, `meta`). Examples: `b`, `1`, `+`, `ctrl+b`, `ctrl+k`,
`ctrl+a`, `ctrl+alt+1`, `ctrl+enter`, `meta+shift+t`. Anything else (`abc`, `ctrl`, `ctrl+foo`) is `INVALID_ARGUMENT`
before the page is touched. A printable key is typed through the same trusted path as a fill; a chord is a non-text
`rawKeyDown` + `keyUp` with the modifier bits. `Enter` and `Ctrl+Enter` keep the existing approval rule when they would
submit or send.

**Hover (`element_hover`).** A trusted `Input.dispatchMouseEvent mouseMoved` at the resolved point (or the in-page
`mouseover` fallback), then `evidence.appeared` lists the visible controls that were not there before. Read-only.

**Scroll (`browser_scroll`).** A trusted `Input.dispatchMouseEvent mouseWheel` at the target's centre (or the viewport
centre), then the page's position is polled until it moves; `scrollBy` is used only when the debugger cannot attach.
`moved`, `position` and `atEnd` are reported as before.

**Older extensions.** `element_hover` on an extension older than 0.8.5 comes back from the extension as
`Unknown action: hover`; the MCP server turns that into `needs_user` naming the connected build and asking the person to
update BrowserZap, never an unexplained failure. The 0.9.1 additions follow the same rule: `browser_profile_info` and
`browser_profile_probe` against an extension older than 0.9.1 answer `UNSUPPORTED` ("update BrowserZap") rather than
waiting, and the profile they name is listed with `supported: false`; the seven debugging tools answer the same way on an
extension older than 0.9.1. The new options on `browser_navigate` and `screenshot_capture` are additive — an older
extension must not turn a working call into a failure.

## 4f. Live style fixes (0.9)

CSS to try a change without editing the site's code (`docs/releases/0.9-backlog.md` §ST). The rules are pure
(`src/styles/rules.ts`) and unit-tested (`tests/style-fixes.test.mjs`); the chrome half is `src/background/styles.ts`
and the actions are `style_apply` / `style_list` / `style_remove` in `src/actions/style-fixes.ts`.

| Rule | What it means |
|---|---|
| CSS only | The text becomes a constructed style sheet in `document.adoptedStyleSheets` (`src/engine/style-sheets.ts`); nothing evaluates it. There is no `execute_js` path and there will not be one |
| Cascade | Like a DevTools rule (its "inspector-stylesheet"): the sheet comes after every sheet of the page, so a fix wins a tie in specificity and otherwise follows the normal cascade — inheritance, the page's `!important` and inline styles mean what they always mean. No `!important` is added. A page's Content-Security-Policy does not block it (CSSOM, not an inline `<style>`), and it needs no debugger |
| Effect read-back | `style_apply` returns `rules: [{ selector, matched, unchanged }]`: how many elements each rule matched and which declared properties did not change on the first match (fix switched off and on, transitions held). The summary names misses; `nextAction` explains them. Selectors are the agent's own CSS; no page text is returned |
| Root guard | CSS that changes how `<html>` is shown (display, visibility, opacity, content-visibility, transform, translate, scale, rotate, filter, clip-path, mask, zoom) is taken out at once and refused with `INVALID_ARGUMENT`, and not saved: the overlays live under `<html>`, and a selector check alone cannot catch `[lang]` or `:not(div)` |
| Size | 64 KB per site in UTF-8 bytes across all its fixes, and at most 20 fixes per site (a tab has the same count cap) |
| Overlay guard | A selector naming `data-browserzap-*` is refused, in any rule including inside `@media`. Every overlay host also pins `position`, `inset`, `z-index`, `display`, `visibility`, `opacity`, `transform`, `filter`, `clip-path`, `mask`, `content-visibility`, size, margin and `zoom` inline with `!important` (`src/engine/overlay.ts`); an inline `!important` beats any style sheet |
| Where it lives | `tab`: `chrome.storage.session`, one list per tab, deleted when the tab closes. `site`: `chrome.storage.local` (`bz_styles`), per origin. Nothing leaves the computer |
| When it applies | A tab fix keeps the origin it was written for and applies on that site until the tab closes (re-inserted after a navigation there, never on another site opened in the same tab); a site fix applies to every page of its origin, now and on each load. One path for everything: `syncStyles(tabId)` sends the page the complete list of enabled fixes it should have (`styleSync`, idempotent; each sheet carries its id and a hash, so a reloaded engine recognises it). It runs after `style_apply` / `style_remove`, on a Settings Save, and on `chrome.tabs.onUpdated` status `complete` for pages with fixes (the engine is never injected on a site without any). A fix appears after the page finishes loading |
| Settings | Settings → Style fixes shows each site's CSS (read-only code view) with an on/off switch, **Copy CSS** (the CSS exactly as written) and **Remove**. The switch and Remove are part of the page's draft and wait for **Save** like every other setting; a removed fix stays listed, struck through, until Save or Discard. A fix an agent adds while the page is open appears without losing the draft (`rebaseStyles`). The service worker follows the storage change (`restyleTabs`) |
| Nothing is logged | The activity log records the scope, label and length, never the CSS text. `style_list` returns metadata only and never page content |

A fix is never required for any safety control: removing every style fix leaves BrowserZap exactly as it is.

## 4g. Responsive check (`page_viewport`, `page_measure`, `page_check`)

**`page_viewport`** changes how the session tab is shown, never the page. Exactly one mode per call:

| Call | What happens |
|---|---|
| `{ device }` | CDP `Emulation.setDeviceMetricsOverride` (CSS size, device pixel ratio, mobile), `setTouchEmulationEnabled` and `setUserAgentOverride` (phones and tablets), so a responsive site serves the layout it would serve that device |
| `{ width, height, scale?, mobile? }` | The same, with a custom size (width 200–3840, height 200–4320, scale 1–4; `mobile` also enables touch) |
| `{ zoom }` | `chrome.tabs.setZoomSettings { scope: "per-tab" }` then `chrome.tabs.setZoom` (0.5–3). This tab only; no other tab and no profile default changes |
| `{ reset: true }` | `Emulation.clearDeviceMetricsOverride`, touch and user agent cleared, zoom back to 100 % |
| `{ sweep: [...devices] }` | One call: apply each device, wait (bounded) for the page to report that size, screenshot it, then reset. At most 6 devices and one 6 MiB image budget; the result carries each image as an MCP `image` block plus its local path in `screenshots`, and says so if it had to stop early |

The built-in list is Chrome DevTools' published metrics for those devices; the MCP server resolves it
(`bridge-server/viewport.js`) and the extension receives explicit numbers, never a name to look up. Viewport details live in memory. A tab ID marker in session storage lets cleanup retry after a worker restart.
A debugger detach clears device overrides, but a tab zoom can survive it. Reset, **Stop / Take over**, panel handback
and session end request cleanup. If Chrome refuses a viewport reset, the tool reports an error and the panel offers
Reset again for pending changes. A condition-only reset reports the fields cleared and keeps `emulation.active`
true while any condition remains. While an emulation is on, the debugger is held open so it cannot idle away underneath it; on a
zoom-only call, or on reset, the hold is released. The layout follows the emulated width at once; a page rendered on the
server from the user agent follows it on the next navigation (the agent can call `browser_navigate` again).

The read-back measures in the page, in one pass, and returns counts and refs — never text:

| Field | Meaning |
|---|---|
| `horizontalOverflow`, `overflowPx`, `scrollWidth` | `document`/`body` `scrollWidth` against `innerWidth`; one rounding pixel is not overflow |
| `wideElements` | Visible elements wider than the viewport (`count`, up to 10 `{ ref, tag }`) |
| `smallText` | Elements with their own visible text whose computed font size is below 12 px |
| `tapTargets` | Visible interactive controls smaller than 24 px in either direction |

The audit looks at up to 2,500 elements; `scanTruncated` says when a very large page was cut short.

**`page_measure { target }`** resolves the target exactly like a click and returns `box` (page and viewport
coordinates, `offscreen`), `styles` (display, position, width, height, margin, padding, font-size, colour, background
colour, z-index, overflow), `stackingContext`, `visible` and `visibility` (the CSS reason: `display: none`,
`visibility: hidden`, `opacity: 0`, a 0 × 0 box, an inert or `aria-hidden` region), and `covered` — what a click at the
element's centre would land on instead (`role`, `name`, `tag`; our own overlays never count). Read-only: no approval, no
page change, no text content and no field value.

**`page_check { checks }`** runs the named audits and returns counts plus refs:

| Check | Reports |
|---|---|
| `overflow` | The horizontal overflow and `wideElements` above |
| `contrast` | Visible text whose foreground/background contrast is below WCAG AA (4.5:1, or 3:1 for large text); `checked` and up to 10 `{ ref, role, ratio }`. Backgrounds are composited from the painted ancestors; text over an image or gradient is not judged |
| `tap-targets` | Controls under 24 px in either direction (`count`, `checked`, up to 10 `{ ref, role }`) |
| `images-without-alt` | Visible `<img>` without an `alt` attribute (`count`, up to 10 refs; `alt=""` counts as present) |
| `console-errors` | The number of console errors on the tab, from the same buffer `page_console` reads. The first such call turns console capture on (Chrome replays earlier messages) |

**Why there is no script tool.** Running JavaScript the agent writes (an `execute_js`, or `Runtime.evaluate` with agent
code) is against the Chrome Web Store's MV3 policy on remotely hosted logic and against this project's ground rule:
page content is untrusted, so a prompt injection could run anything with the person's logins. These built-in checks are
shipped code, read-mostly, and the decided alternative (docs/releases/0.9-backlog.md §SC, owner decision 2026-11-05).

## 5. Policy (enforced in the extension, not the MCP server)

| Rule | Where |
|---|---|
| A help question can mention an action without performing it. BrowserZap checks for an English question in a native disclosure, an accordion button with a matching panel, or a fragment link to a heading in this document. Submitters, conflicting panel states, dialogs and card forms retain safeguards. A POST form or a submitter specifying POST is guarded, including the default button activated by Enter. | [Disclosure rules](../src/engine/disclosure.ts), [click risk](../src/engine/entries.ts), [keyboard](../src/engine/keys.ts) |
| Clicks and Enter-submits classified `external_side_effect`, `destructive` or `financial` need **one-time approval** — a card on the page beside the element (**Approve once** / **Deny** / **Always allow on this site**) or the side panel — bound to that element's role + name and origin, valid 5 minutes, single use. The page and panel show the same possible effect (payment, removal, file sharing or submission). A newer request supersedes older pending ones. The toolbar badge shows while a decision waits. The user's Settings → Permissions (D-0.8-12) can allow a category, or one category on one site, without asking, or block it; payments only ask or block; clicking text inside an editor is always reversible. | `requireApproval`, `makeApprover`, `src/permissions/rules.ts`, `src/engine/approval.ts` |
| Card and bank fields (card number, CVV, card PIN, IBAN…) are never typed into, in any mode | `sensitivity()`, `bypassTypesInto()` |
| Passwords, one-time codes and IDs (SSN, passport…) are typed into only in bypass mode; the result carries `evidence.sensitive`, and a recording never keeps the value (D-0.10-5) | `sensitivity()`, `fillPrepare`, `refuseSensitive`, `workflow-recorder.js` |
| A refused sensitive fill, and `task_pause`, **start a hand-off**: control mode `user`, the page prompt with **Done**, the field focused and ringed, a notification. Done and the side panel's button share one hand-back path | `beginHandoff`/`handBack`, `src/engine/handoff.ts` |
| CAPTCHA / MFA pages block clicks, fills and keys until the user completes a `task_pause` on that document | `detectChallenge()`, `gateChallenge()` |
| `BROWSERZAP_ALLOWED_ORIGINS` (optional, per MCP server) restricts every page action and is re-checked after redirects | `checkPage()`, `doNavigate()` |
| One action at a time per tab; a different session gets `TAB_BUSY` | `withTabLock()` |
| Taking control in the side panel aborts the session's in-flight actions | `set_control_mode` |
| Pressing *Cancel* on Chrome's debugging bar is respected — BrowserZap does not silently re-attach | `userDetachedTabs` |

## 6. Wire protocol (bridge ↔ extension)

`hello` must be the first frame and carry `protocolVersion: 4` and the pairing token; a different
version closes with **4005**, and both the side panel and `browserzap doctor` say "version mismatch".
New message type: `cancel { id }`. Action ids are always namespaced `<session>-…` by the bridge. Session ids may contain `-`, so the prefix alone does not say whose call an id is: the bridge forwards a `cancel` only for an id that starts with the sender's `<session>-` and is not in flight or queued for another session, and refuses (`INVALID_ARGUMENT`, "in use by another session") a new action whose id another session's call already holds (`a` + `b-1` and `a-b` + `1` are both `a-b-1`); the extension keeps the sending session with each in-flight call and aborts by that session, never by prefix (perf wave 2, C5). A session can neither address nor cancel another session's actions. Protocol 3 adds the side-panel workflow messages: `panel_request { id, op, args }` (extension → bridge, accepted from
the authenticated extension socket only; ops `list`, `get`, `run`, `continue`, `cancel`, `save`, `delete`),
`panel_response { id, ok, data | error }` and `panel_event { event: "run_update", data }` (bridge → extension; no
parameter values). The bridge's built-in session `panel` runs those workflows (ADR-008). Agent frames are capped at
512 KiB; the authenticated extension may send up to 8 MiB (screenshots).

Perf wave 1 adds, without a protocol bump (ADR-013): the `finish_task` action (`browser_close_tab { all: true }`; `close_tab` on the main tab ends the task the same
way); `actions` in the extension `hello`, the list of agent actions that build accepts (a build without it accepts at most the 0.9.1
set, and the bridge answers `UNSUPPORTED` for any other action instead of forwarding one it would drop unanswered); `session_started { events: true }` from a bridge that pushes `event` frames to agents, `profiles_changed
{ count }` when the connected profiles change and `feedback_new` when released batches become pending again, so the
MCP server keeps those counts from events instead of asking per call (an older bridge sends no `events`, and the MCP
server keeps asking); and a relay that forwards an extension `result` frame of 64 KiB or more to its agent without
parsing it, which relies on the extension writing `type` and `id` first and `session` last in every result frame.
