# Opening Chrome for you — one call, no setup

**Added 2026-10-26.** If Chrome is closed when your agent makes its first browser call, BrowserZap opens it,
waits for the extension to connect, and then runs the call. You do not have to start Chrome or find the
tab yourself: one prompt is enough.

## What happens

1. A browser tool (`page_inspect`, `browser_navigate`, `element_click`, …) reaches the MCP server.
2. The server asks the bridge whether any Chrome profile with the BrowserZap extension is connected.
   If one is, nothing changes — the call runs as before.
3. Otherwise BrowserZap looks for Google Chrome and whether it is already running:
   - **Chrome is not running** → BrowserZap starts it, detached, in your desktop session, and waits
     (polling, up to `CHROME_LAUNCH_WAIT_MS` = **20 s**) for the extension to connect.
   - **Chrome is running but the extension has not connected** (disabled, not installed in that
     profile, or its service worker is still waking) → BrowserZap waits a short 3 s, then stops with
     `EXTENSION_NOT_CONNECTED` and tells the agent to ask you to enable the extension.
4. As soon as a profile connects, the original call runs — you still see exactly one call in the log.
5. If the wait expires, the call returns:

```json
{
  "ok": false,
  "state": "needs_user",
  "summary": "BrowserZap opened Google Chrome, but the BrowserZap extension did not connect within 20 s.",
  "nextAction": "Ask the user to load or enable the BrowserZap extension in Chrome (chrome://extensions) and pair it from its side panel, then repeat the call.",
  "error": { "code": "EXTENSION_NOT_CONNECTED", "message": "…" }
}
```

The wait is a bounded poll (ADR-007): it checks every ~250 ms, backing off to about 1 s, and returns the
instant a profile connects. When the client sends `_meta.progressToken`, the server also reports
*"Chrome was not running; BrowserZap opened it and is waiting for the extension to connect…"* and keeps
sending progress every 5 s, so a client that times requests out does not give up.

## What BrowserZap starts, and what it never does

It starts **your** Chrome, like a shortcut on your desktop would:

- the **default profile**, with your bookmarks, cookies, logins and extensions
- `detached`, so it keeps running when the MCP server stops
- `windowsHide: false`, so the window is visible

It never:

- passes `--remote-debugging-port` (the extension uses `chrome.debugger`; no port is needed)
- passes `--enable-automation` (no "controlled by automated software" bar)
- passes `--user-data-dir` (a temporary profile would have no logins and no extension)
- closes or restarts Chrome
- starts Chrome more than once per wait — a second call that arrives while Chrome is starting waits for
  the extension instead
- starts Chrome for a local tool: `workflow_list`, `workflow_get`, `workflow_record`, `workflow_save`,
  `workflow_delete`, `workflow_history`, `workflow_reports`, `browser_list_profiles`,
  `browser_select_profile` and `browser_set_session_name` never touch the OS
- starts Chrome when the bridge itself is unreachable, because that would not help

`browser_status` does not start Chrome either: it reports `evidence.autoLaunch` —
`{ enabled, launched, launchedAt? }` — so you can see whether auto-launch is on and whether this session
already opened Chrome.

## Turning it off, and other settings

| Variable | Default | Meaning |
|---|---|---|
| `BROWSERZAP_AUTO_LAUNCH` | on | `0` (or `false`/`off`/`no`) stops BrowserZap from opening Chrome. The agent then gets `EXTENSION_NOT_CONNECTED` and asks you to open it. |
| `BROWSERZAP_PROFILE` | none | A Chrome **profile directory** name (`Default`, `Profile 1`, …). It is passed as `--profile-directory=<name>` so Chrome opens that profile; without it Chrome opens the profile it used last. It is still also used to choose a connected profile for the session (docs/MULTI_PROFILE.md). Use the directory name, not the display name: a value with a path separator is ignored, and a name Chrome does not know makes it open (or create) a profile by that name, which may have no extension — leave the variable unset unless you renamed Chrome's profile folders. |
| `BROWSERZAP_CHROME_LAUNCH_WAIT_MS` | 20000 | How long to wait for the extension after starting Chrome (500–120000). Raise it on a very slow machine. |

Set them in the MCP client's server `env`, next to `BROWSERZAP_ALLOWED_ORIGINS`:

```json
{ "mcpServers": { "browserzap": {
  "command": "node", "args": ["<path>/bridge-server/index.js"],
  "env": { "BROWSERZAP_AUTO_LAUNCH": "0" } } } }
```

## Finding Chrome

| Platform | Where it is looked for |
|---|---|
| Windows | `HKLM` then `HKCU` → `SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe`, then `%ProgramFiles%`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%` under `Google\Chrome\Application\chrome.exe` |
| macOS | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, then `~/Applications/…` (code present; not yet run on a Mac) |
| Linux | `/usr/bin/google-chrome`, `/usr/bin/google-chrome-stable`, `/opt/google/chrome/google-chrome`, `/snap/bin/google-chrome` (code present; not yet run on Linux) |

A launch that cannot find Chrome returns `CHROME_NOT_FOUND` with a next action asking you to install it.
Detection of an already-running Chrome uses `tasklist` on Windows and `pgrep` on macOS/Linux. If that
check itself fails, Chrome is treated as not running: starting it again would only open a window in the
instance that is already there.

## Errors added for this

| Code | State | When |
|---|---|---|
| `EXTENSION_NOT_CONNECTED` | needs_user | No profile is connected and BrowserZap could not get one: auto-launch is off, Chrome was already running with the extension disabled, or the extension did not connect within the wait. `nextAction` asks the agent to have you load or enable the extension. |
| `CHROME_NOT_FOUND` | needs_user | No profile is connected and Google Chrome is not installed where it can be found. |

Both are documented in [TOOL_CONTRACT.md](TOOL_CONTRACT.md) §3.

## Tests

`tests/chrome-launcher.test.mjs` (17 discovery/decision cases, all OS calls injected) and
`tests/autolaunch.test.mjs` (7 MCP-level cases: launch → extension connects → the call runs; two calls
start Chrome once; Chrome running with no extension; launch timeout; Chrome not installed; opt-out;
local tools never launch). The MCP-level tests preload `tests/helpers/fake-chrome-launcher.cjs`, and the
shared stdio and browser harnesses default to `BROWSERZAP_AUTO_LAUNCH=0`, so **no test can start your
real Chrome**.

## Manual check

1. Install the extension from the Chrome Web Store (developer build: `npm run build`, Load unpacked, then
   `browserzap setup --dev`), and pair it (once).
2. Quit Chrome completely.
3. In Claude Code, one prompt: *"Use browserzap to open http://127.0.0.1:8788/form.html and list the form fields."*
4. Chrome opens by itself, the call completes, and `browser_status` shows
   `"autoLaunch": { "enabled": true, "launched": true, "launchedAt": "…" }`.
