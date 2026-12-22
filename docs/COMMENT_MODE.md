# Comment mode — point at the page, tell the agent

**Since:** 0.5.5 (built 2026-10-29, ROADMAP_1.0.md). **Plan:** free.

The person reviewing a page clicks elements, writes what should change on each, optionally adds images, and sends
the whole batch to the connected agent at once. The agent gets, per comment: the text, the page, the element (role,
name, a BrowserZap target it can act on, DOM path, test id, classes), the component and source file when the page is
a development build, and an element screenshot.

Why: tools that hand one UI element to a coding agent are among the most downloaded developer packages of 2026
(`react-grab` 2.06 M/week, `agentation` 1.62 M/week on npm, 2026-10-29). They need a package inside the app.
Comment mode needs nothing in the app, works on any site, batches comments with screenshots, and the agent that fixes
the code can check the result in the same tab.

## Using it

1. Side panel → **Point at page** at the bottom of the panel (the panel's own tab, any http/https page).
2. The page shows *Comment mode — click an element to comment · Esc to finish*. Hover highlights the element under
   the pointer with its role and name; a click opens a card next to it. The page does not receive the click.
3. Type the note; **Save** (or Ctrl+Enter). A numbered pin marks the element. Esc closes the card; Esc again finishes.
4. At the bottom of the panel each note shows its number, element and component, an editable text box, the element
   screenshot, **Add image** (or paste an image into the text box) and a remove button.
5. **Send N notes** stores them on this computer and ends
   Comment mode. Every tool result then tells the agent a batch or message is waiting until it calls `feedback_get`.
6. **Closing the side panel ends Comment mode** on that tab: the overlay and pins go and a reload does not bring them
   back. Notes not yet sent stay in the panel.

**Internal (0.8):** a message typed in the panel's message box is a batch of one entry with `kind: "message"`, no
element, and the page the panel's tab showed (or none). The message box is off in the public 0.7.0
(`src/sidepanel/features.ts`).

The batch survives a service-worker restart (`chrome.storage.session`) and a full page navigation (the overlay is drawn
again with the existing pins). At most 30 comments per batch, 3 images per comment.

## What the agent gets — `feedback_list`, `feedback_get`

`feedback_get { id?, markDelivered?, images? }` returns the newest batch not yet delivered (or `id`), marks it
delivered (unless `markDelivered: false`), and puts the element screenshots and attached images inline as MCP image
content (≤ 12 images, ≤ 6 MB) besides their local paths:

```json
{ "batch": { "id": "fb-20261029093000-a1b2c3", "createdAt": "…", "dir": "…\\feedback\\fb-…",
  "comments": [{
    "n": 1, "text": "Header is too tall on mobile",
    "page": { "url": "http://localhost:3000/", "title": "Acme", "viewport": { "width": 1280, "height": 800 } },
    "element": { "role": "banner", "name": null, "target": { "role": "banner" }, "targetUnique": true, "tag": "header",
                 "testId": "site-header", "classes": [], "domPath": "header#site-header", "rect": { "x": 24, "y": 24, "width": 1232, "height": 48 } },
    "component": { "framework": "react", "component": "SiteHeader", "chain": ["SiteHeader", "Layout"],
                   "source": { "file": "src/components/SiteHeader.tsx", "line": 14, "column": 3 } },
    "screenshot": "…\\c1.png", "attachments": ["…\\c1-a1.png"] }] } }
```

`feedback_list { includeDelivered? }` lists batches newest first.

## Messages, replies and listening (0.8.0)

- **Type to your agent** in the side panel's message box. With notes on the page, the message goes with them in one
  batch, so the agent reads the question and the elements it is about together.
- **Each batch is addressed** to the agent that owns the panel's tab; another connected agent never receives it.
  Sent from a tab no agent owns, it goes to whichever agent reads next (docs/DECISIONS.md D-0.8-2).
- **The agent answers with `chat_reply`**, shown in the tab group the person last wrote from.
- **`feedback_wait` listens**: it returns the next batch (oldest first) as soon as it arrives, or after `waitMs`
  (≤ 300 s) says nothing came. The panel shows "<agent> is listening" meanwhile. Ask the agent to "listen to me in
  BrowserZap" and it loops: wait, act or answer, wait again.
- **One conversation at a time.** An agent conversation works one step at a time: it can serve several tab groups in
  turn, but not think about two at once. For truly parallel work run several agent sessions (several Claude Code or
  Codex windows); BrowserZap keeps their tabs and messages apart.
- **Nothing is lost when an agent goes away.** A message addressed to an agent that has ended is released to "any
  agent" (bridge side, and again when the bridge starts), so the next agent for that tab reads it. The panel says
  whether it was handed to a connected agent ("Sent to X — it reads this on its next step") or saved for later.
- **The conversation stays with the tab.** What you typed and what the agent answered are kept on this computer, one
  gzipped entry list per tab, 7 days by default (Settings → Chat history: 7 days, 30 days, or off). Close the panel
  or restart Chrome and the tab's chat comes back; Clear conversation removes it (docs/DECISIONS.md D-0.8-7).

## Component detection

Read in the page's **main world** by one fixed, bundled function (`readComponent` in
`src/background/comment-mode.ts`) through `chrome.scripting.executeScript({ world: 'MAIN' })` — no string is evaluated.
The engine marks the element with a temporary `data-browserzap-comment-target` attribute, removed right after.

| Framework | Source | Notes |
|---|---|---|
| React | `__reactFiber$…` on the DOM node → nearest function/class components, `_debugSource` | File and line in React ≤ 18 development builds; React 19 gives names only |
| Vue 3 / Vue 2 | `__vueParentComponent.type` (`name`, `__name`, `__file`) / `__vue__.$options` | `__file` in development builds |
| Svelte | `__svelte_meta.loc` | development builds |
| Angular | `ng.getComponent` / `ng.getOwningComponent` | development mode only |

Values from the page are display hints only: a page can put anything in them.

## Privacy and safety

- Nothing leaves the machine: batches are written by the local bridge to `<config dir>/feedback/<id>/` (folders 0700,
  files 0600), kept `BROWSERZAP_FEEDBACK_DAYS` days (default 7), at most 50 batches.
- Never a form value: a comment on a field carries its label and `sensitive: true` when it looks like a password,
  card, one-time code or ID field. Before the screenshot the engine covers every visible sensitive field with an opaque
  box and hides BrowserZap's own overlay.
- Only trusted input: the picker and the card act on `isTrusted` events only, so a page script cannot add a comment
  or press Save. Comment mode swallows the page's pointer and click events while it is on, so commenting never clicks
  anything on the page.
- No new permission: screenshots use `<all_urls>` + `tabs.captureVisibleTab`, component reads use `scripting`.
- Wire: a `panel_request` op (`feedback_submit`); no protocol change. An older helper answers "unknown panel request",
  and the side panel says to update it.

## Code

| File | Part |
|---|---|
| `src/engine/comment.ts` | Picker, card, pins, masking before capture (closed shadow root, `data-browserzap-comment` host) |
| `src/background/comment-mode.ts` | State, main-world component read, capture + crop, send |
| `src/sidepanel/sidepanel.{html,ts}` | Comments section |
| `bridge-server/feedback.js` | Storage, validation, retention |
| `bridge-server/panel.js` | `feedback_submit` |
| `bridge-server/mcp-feedback.js`, `tools.js` | `feedback_list`, `feedback_get`, `feedback_wait`; the unread-messages note on every result (`mcp-server.js`) and `browser_status` (`mcp-status.js`) |
| `tests/feedback.test.mjs`, `tests/e2e/comment-mode.e2e.mjs`, `fixtures/site/comment.html` | Tests |
