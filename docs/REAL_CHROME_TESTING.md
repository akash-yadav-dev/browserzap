# Testing BrowserZap in your own Chrome

All automated tests use Playwright's Chromium in a throwaway profile. This is how to try BrowserZap in **your everyday
Chrome**, with your profile and logins. Windows commands; run them in the project folder (`D:\projects\browserzap`).

> **Developer path only.** Users install the extension from the Chrome Web Store and the companion program from npm;
> nothing below is needed for that. This page is the maintainer's check of a **source checkout**, with `npm run build`
> and *Load unpacked*, and `browserzap setup --dev` so the helper accepts the unpacked build (ADR-013).

## 1. Build and load (once, then after every update)

```cmd
npm ci                       :: first time only
npm run build                :: writes the extension to .\extension
npx browserzap setup --dev   :: once: register the native messaging host and accept this unpacked build
```

`setup` writes the host manifest and the HKCU value and prints the extension id
(`gienkaoaimdjmcjdejjanmbkpfakmkno`). Without `--dev` the helper accepts only the Chrome Web Store
extension, and this unpacked build is refused. From a checkout without a global install, use
`node bridge-server\index.js setup --dev`.

1. Open `chrome://extensions`, switch on **Developer mode** (top right).
2. **Load unpacked** → choose `D:\projects\browserzap\extension`.
   If an older "Browsio" or "BrowserZap" card is already there from this folder, press its **reload** icon instead.
3. Pin the extension and click its icon to open the **side panel**.

## 2. Pair (once, automatic)

**The normal path has no token step.** Open the side panel; within a second or two the dot turns green and the badge
says **online**. Chrome started `com.browserzap.bridge`, the helper started the bridge, and the extension connected
with the install token it received over Chrome's native messaging channel.

This is the one step automated tests cannot prove on Windows (see TESTING.md), so check it in your own Chrome:

1. Close every MCP client and any `npm run bridge` terminal, so **no agent is running**.
2. In `chrome://extensions`, press the **reload** icon on the BrowserZap card. Open the side panel.
3. Expect **online** without any click, and no token shown anywhere. In another terminal:

   ```cmd
   npm run health
   npx browserzap doctor
   ```

   Health should say the bridge is listening and the extension attached; doctor should pass every check. The bridge
   log (`%LOCALAPPDATA%\BrowserZap\logs\bridge-YYYY-MM-DD.log`) has `hello_served` lines and **no token**.

4. **Prove the fallback hint works** (this writes and then restores your own HKCU key):

   ```cmd
   reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.browserzap.bridge" /f
   ```

   Reload the extension. The side panel should show **Not paired yet** and **Run: npx browserzap setup**; the token
   field stays under Settings. Run `npx browserzap setup` and reload again to restore the automatic path.

If the automatic path is unavailable (unsupported Chromium, locked-down machine), use the fallback:

```cmd
node bridge-server\index.js --print-token
```

Paste the token in the side panel → **Settings** → *Pairing token* → **Save**. A previously paired extension keeps
working after the rename and after upgrades.

## 3. Automatic check (5 minutes)

```cmd
npm run check:chrome
```

Keep Chrome open. The script serves local test pages, connects to your extension and runs 9 checks in a tab group of
its own: navigation, exact clicking, ambiguity refusal, duplicate-heavy pages, a slow page, form filling, password
refusal, a **submit that you approve**, and a workflow record/replay. It also records the automation signals a page sees
in your browser (`webdriver` should be `false`). Expect **9/9 checks passed**. The report is written to
`artifacts\real-chrome-check.json`.

Each instruction is also written **on the page itself** (a dark banner at the top of the fixture page), so you never
have to read the terminal while the run is going:

- at the password step, type into the ringed field and press **Done on the "Your turn" card** — do not submit the form;
- at the approval step, press **Approve once on the card next to the Submit button** (or in the side panel) — **not**
  the page's own button. The ringed button is the thing being asked about, not the thing to press.

When the check ends, its session ends: every tab still in the BrowserZap group closes, including the one on screen
(K-7). Nothing is left behind.

## 4. Try it yourself

### Without an agent (the side panel)

```cmd
npm run bridge                          :: keep this terminal open
node fixtures\server.mjs                :: optional: safe test pages on http://127.0.0.1:8788
```

1. Open a page where your task starts (for example `http://127.0.0.1:8788/form.html`).
2. Side panel → **Workflows → Record**. Do the task once as usual. Only your own clicks and typing are recorded.
3. **Stop** → review the steps → name it (e.g. `fill-registration`) → **Save workflow**.
4. **Run…** next to it → type new values → **Start**. Approve the submit step when the card appears; the run
   continues by itself. If it stops at a password field, type it in the page and press **Continue**.

### With an AI agent

```cmd
npm run config -- claude-code           :: or codex, cursor, vscode, gemini-cli, windsurf, cline, generic
```

Add the printed configuration to your client and restart it. Then ask, for example:

> Use browserzap to open http://127.0.0.1:8788/duplicates.html and click "Add to cart" on Trail Runner 17.

> Record a workflow called fill-registration: open http://127.0.0.1:8788/form.html, fill Full name with "Test Person",
> then stop recording. Then run it with the name "Second Person".

Watch the side panel for approvals, and use **Take control** in the side panel to stop the agent at any time.

## 5. See what happened

```cmd
npm run logs                            :: every call and step: target, result, timing (no typed values)
node bridge-server\index.js --license-status
```

Workflows are in `%LOCALAPPDATA%\BrowserZap\workflows\`, logs in `%LOCALAPPDATA%\BrowserZap\logs\`.

## 6. Safety while testing

- Start on the local test pages or test accounts. On real sites, BrowserZap acts **as you**.
- Anything that submits, sends, pays or deletes waits for your **Approve once**. Read the card before approving.
- Chrome's "started debugging this browser" bar is shown while BrowserZap controls a tab. That is expected.
- To stop everything: close the tab group, press **Take control** in the side panel, or close the bridge terminal.

## 7. If something is off

| Symptom | Fix |
|---|---|
| **Version mismatch: this bridge speaks protocol 2, the client sent 3** | A bridge started before the update is still running the old code. Run `npm run bridge:restart` (stops the outdated bridge, starts the current one; keep the terminal open) |
| Side panel shows **update needed** for another reason | Rebuild (`npm run build`), reload the extension, then `npm run bridge:restart` |
| Workflows says **the bridge is not running** | Run `npm run bridge` (or start your MCP client) |
| **Not paired** / **token rejected** | Section 2; `npx browserzap doctor` first, then the token fallback |
| A click "had no visible effect" on some site | That site ignores clicks in background tabs: bring the BrowserZap tab to the front and retry (TROUBLESHOOTING.md §17) |
| Anything else | `npm run health`, `npm run logs`, then TROUBLESHOOTING.md |

## 8. Two Chrome profiles, and the client that never saw the server (0.9.1)

These are the two things the automated suite cannot reach (see TESTING.md): a second real Chrome profile, and a real
MCP client's own registration.

### Two profiles

1. Install BrowserZap in the second profile from the Chrome Web Store (each profile needs its own install), open its
   side panel once so it pairs, and name each profile in **Settings → Profile name** (`work`, `personal`) — plus one or
   two **Other names** if you call one of them something else.
2. `npx browserzap profiles` — both are listed with their extension version and build (`store`/`dev`) and the bridge
   port; `--json` gives the same for an agent.
3. With both connected, ask your agent *"use my private profile"*. Expect `browser_list_profiles` first and no guess, a
   `browser_profile_probe` of the site you are asking about, **signed in** / **signed out** per profile with the signal
   that decided it, then `browser_select_profile`. The probe clicks, types and approves nothing, and its background tabs
   are gone afterwards.
4. With the session already working in one profile, ask it to switch. Expect a refusal that says how many tabs the move
   would close and asks for `rebind: true`; with `rebind: true` the old profile's session ends, its tab group is cleaned
   up (those tabs close) and the work continues in the new profile.
5. Quit Chrome in one profile. That profile moves to the `known` list with the one fix — open Chrome with that profile,
   open its side panel once to pair, or update BrowserZap there — instead of disappearing without a word.
6. Leave one profile on the 0.9.0 store build: its entry is `supported: false`, and `browser_profile_info` /
   `browser_profile_probe` answer "update BrowserZap" rather than hanging.

### The client that never saw the server

1. In a new terminal, run `npx browserzap setup`. It detects Claude Code, Codex, Cursor, Windsurf, Claude Desktop,
   Gemini CLI and a project `.mcp.json`, never writes to a file it cannot parse, says which client it skipped and why,
   and prints one line if another browser MCP server (Playwright, Chrome DevTools, browser-use, Puppeteer, Stagehand) is
   configured. Nothing else is changed.
2. `npx browserzap doctor` — the **MCP clients** section passes per client: the entry is present, the command it names
   exists, the file parses, and a 2-second initialize handshake against the configured path, with the exact file.
   `browserzap doctor --json` gives the same facts.
3. Both end with the restart rule: *"Restart your client (or start a new session): a session that started before setup
   never sees a new server."* Check it: an agent that was already running does not list the tools until it is restarted,
   and `doctor` names the client and the file instead of the client saying "MCP is not registered".
