# Testing BrowserZap in your own Chrome

All automated tests use Playwright's Chromium in a throwaway profile. This is how to try BrowserZap in **your everyday
Chrome**, with your profile and logins. Windows commands; run them in the project folder (`D:\projects\Browsio`).

## 1. Build and load (once, then after every update)

```cmd
npm ci                 :: first time only
npm run build          :: writes the extension to .\extension
```

1. Open `chrome://extensions`, switch on **Developer mode** (top right).
2. **Load unpacked** → choose `D:\projects\Browsio\extension`.
   If an older "Browsio" or "BrowserZap" card is already there from this folder, press its **reload** icon instead.
3. Pin the extension and click its icon to open the **side panel**.

## 2. Pair (once)

Your pairing token was kept through the rename, so a previously paired extension stays paired. If the side panel says
**Not paired** or **token rejected**:

```cmd
npm run bridge -- --print-token
```

Paste the token in the side panel → **Settings** → *Pairing token* → **Save**.

## 3. Automatic check (5 minutes)

```cmd
npm run check:chrome
```

Keep Chrome open. The script serves local test pages, connects to your extension and runs 9 checks in a tab group of
its own: navigation, exact clicking, ambiguity refusal, duplicate-heavy pages, a slow page, form filling, password
refusal, a **submit that you approve** in the side panel ("Approve once"), and a workflow record/replay. It also
records the automation signals a page sees in your browser (`webdriver` should be `false`). Expect **9/9 checks
passed**. The report is written to `artifacts\real-chrome-check.json`.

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
| **Not paired** / **token rejected** | Section 2 |
| A click "had no visible effect" on some site | That site ignores clicks in background tabs: bring the BrowserZap tab to the front and retry (TROUBLESHOOTING.md §17) |
| Anything else | `npm run health`, `npm run logs`, then TROUBLESHOOTING.md |
