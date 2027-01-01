# BrowserZap

**Let the AI agent on your computer use your own Chrome — your tab, your logins — while you watch and stay in control.**

[![Watch the BrowserZap launch film: an AI agent fills in a launch form in your own Chrome and stops to ask before it submits](https://raw.githubusercontent.com/akash-yadav-dev/browserzap/main/docs/images/launch-film.webp)](https://github.com/akash-yadav-dev/browserzap/blob/main/web/public/film/browserzap-launch.mp4)

[Watch the film](https://github.com/akash-yadav-dev/browserzap/blob/main/web/public/film/browserzap-launch.mp4) (1 minute 9 seconds, with sound)

Website and docs: <https://browserzap.com/docs> · Contact: <hello@browserzap.com> · Security: <security@browserzap.com>

BrowserZap connects an MCP agent (Claude Code, Codex CLI, Cursor, …) to the Chrome you already use. There is no cloud
browser, no copied cookies and no new login: the agent works in your real tab, and you can see every step.

- **Exact, not approximate.** Every click and fill is resolved to exactly one element by its role and name. If two
  elements match, nothing happens and the agent is told which ones.
- **You approve what matters.** Submits, payments, deletions and posts wait for your approval on a card beside the button
  and in the side panel (with per-site and **Settings → Permissions** rules; payments always ask). File uploads refuse
  secret files and can require per-file approval in Settings.
- **Two modes.** In **default mode** your agent asks first, as above. In **bypass mode** it goes ahead without asking, logins
  included, except for payments and anything you blocked. Tell your agent which one to start in; bypass mode needs your yes in Chrome, and your
  agent cannot change the mode once it has started. You can always change it in Settings.
- **Your passwords stay yours.** In default mode the page asks you to type a password or one-time code yourself (**Your turn** →
  **Done**). In bypass mode the agent can type one you gave it, for example a local test login, and ID numbers too. Fields for card
  and bank details are yours to type in both modes. Nothing typed is ever logged or saved.
- **Stop at any time.** A pill on the page and a switch in the side panel take the tab back at once.
- **Comment mode.** Click what is wrong on any page, write a note, and send every note to your coding agent at once —
  with the component, source file and a screenshot of each element.
- **Debug with your agent.** It reads the page's console errors and failed network requests itself.
- **Record once, replay many.** Save a task as a workflow and run it again with new values, step by step and checked.

[Documentation index](https://github.com/akash-yadav-dev/browserzap/blob/main/docs/README.md) · [Report an issue](https://github.com/akash-yadav-dev/browserzap/issues/new/choose)

## Requirements

- Windows 10 or 11, macOS or Linux (tested on all three)
- Google Chrome (Microsoft Edge works too)
- Node.js 22 or newer; 24 recommended (<https://nodejs.org>)
- An MCP client: Claude Code, Codex CLI, Cursor or another

## Install

1. **Add the extension from the Chrome Web Store:**
   <https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe>. Chrome keeps it updated for you.

2. **Install the companion program** (the bridge and the MCP server; it needs Node.js 22 or newer):

   ```cmd
   npm install -g browserzap
   ```

3. **Run setup once:**

   ```cmd
   browserzap setup
   ```

`browserzap setup` does three things, and is safe to run again:

1. Registers a small helper with Chrome and Edge for your user only (no administrator rights), so the extension
   connects by itself and can start the companion program. There is no token to copy.
2. Finds Claude Code, Codex CLI, Cursor, Windsurf, Claude Desktop, Gemini CLI, Command Code, OpenCode and a project
   `.mcp.json`, shows the exact entry it would add for BrowserZap, and adds it only after you answer `y`.
3. Offers the **agent guide**: a short `browserzap` skill (Claude Code, Codex, OpenCode, Command Code) and a five-line
   rule in the agent's global `AGENTS.md` / `GEMINI.md`, so the agent uses your Chrome — not Playwright or a headless
   browser — when you say "my Chrome" or "BrowserZap". Only text between BrowserZap's own markers is written;
   `--no-guide` skips it and `browserzap uninstall` removes it.

The npm package ships the bridge, the native helper and the MCP server — **not** the extension. If the extension is
not installed yet, `setup` prints the store link.

Click the BrowserZap icon to open the side panel. It turns green when it is connected. Check everything with:

```cmd
browserzap doctor
```

**Restart your client (or start a new session) after setup:** a session that started before setup never sees a new
server.

Using Claude Code inside WSL? BrowserZap stays on Windows; in WSL run
`claude mcp add browserzap -- cmd.exe /c browserzap` (details: <https://browserzap.com/docs/platforms>).

### Developers

From a source checkout, `npm run build` still writes `extension/`, which you can load with **Load unpacked** in
`chrome://extensions` (turn on **Developer mode**). Run `browserzap setup --dev` so the helper accepts that build;
`setup` without `--dev` goes back to the store extension only. From a checkout without a global install, the same
command is `node bridge-server/index.js setup --dev`.

## Use it

Restart your MCP client and ask for something in the browser, for example: *"Open example.com and tell me what the
main heading says."* If Chrome is closed, the first browser request opens it.

While the agent works, a small cursor shows where it is acting, a pill at the top of the page says the agent is
working, and its tabs sit in a labelled **BrowserZap** tab group that it cleans up when it is done. Press **Stop** on
the pill, or switch control in the side panel, to take over.

Things to try:

- *"Search Wikipedia for 'Model Context Protocol' and summarise the first paragraph."*
- *"In my GitHub notifications, list the unread ones from this week."* (uses your existing login)
- *"Fill in the contact form on this page with my details, but let me approve before sending."*
- *"Open my app on localhost:3000, click Save, and tell me why it fails — check the console and the network."*
- *"Move the 'Design review' card to the Done column."* (drag and drop)
- *"In this Google Doc, add a heading 'Notes' and two paragraphs under it."* (canvas editors)
- *"Select 'next week' in this draft and make it bold."* (selecting and formatting text)
- In the side panel: **Point at page**, click a few elements, write notes, **Send**, then tell your
  agent *"Apply my BrowserZap feedback"*.

Every tool and option: <https://browserzap.com/docs/tools>.

## Troubleshooting

Start with `browserzap doctor`: every failed line says what to do.

| You see | Do this |
|---|---|
| The side panel stays grey or says *Not paired yet* | Run `browserzap setup`, then reload the extension in `chrome://extensions` |
| Doctor: *a bridge with a different pairing secret holds 127.0.0.1:9334* | `browserzap restart-bridge`, then **Reconnect** in the side panel |
| Doctor: *Launcher finds Node and the helper* fails | Node moved (a version switch with fnm, Volta or nvm): run `browserzap setup` again |
| Doctor: *Not blocked by Chrome policy* fails | Your computer is managed; ask IT to allow the helper `com.browserzap.bridge` and the extension |
| Chrome says *Disable developer mode extensions* on start-up | Only with a developer's unpacked copy: choose **Keep**. The Chrome Web Store install never shows it |
| A bar says *"BrowserZap" started debugging this browser* | Expected while an agent can act; it goes away when the agent ends, when you take over, or after 5 minutes idle |
| Your agent does not list BrowserZap's tools | Restart the agent app after `browserzap setup`. `browserzap doctor` says whether the entry is there, whether its command exists and whether the file parses. To add it by hand, `browserzap --help` prints the exact MCP configuration |
| You use more than one Chrome profile (work and personal) | Each profile needs its own BrowserZap install. Name each one in the side panel's **Settings → Profile name**, then just say "use the profile called work": the agent lists the profiles, matches your words (a part of a name works) and asks instead of guessing. "Which one am I logged into?" is answered by a read-only check of each profile |
| The agent opens Playwright or a headless browser instead | Run `browserzap setup` and accept the agent guide (`browserzap doctor` shows whether it is installed), then start a new agent session. If Playwright MCP or a browser skill is also installed, say "use BrowserZap" or "my Chrome"; to stop the agent reaching for Playwright at all, turn that server off in the agent's MCP settings |
| A step stops with *"needs you"* | The page asked for a password, a code or an approval. Do it, press **Done**, and the agent continues |
| Anything else | Email <hello@browserzap.com> with the output of `browserzap doctor` (it contains no passwords or page content) |

More: <https://browserzap.com/docs/troubleshooting>.

## Commands

| Command | What it does |
|---|---|
| `browserzap setup` | One-time setup (above). Safe to run again |
| `browserzap doctor` | Checks the helper registration, the launcher, Chrome policy, the extension id, the connection, and each MCP client's entry (add `--json` for an agent) |
| `browserzap profiles` | Lists the connected Chrome profiles and the ones that connected before but are not connected now, with the one fix for each (add `--json` for an agent) |
| `browserzap restart-bridge` | Replaces a bridge that will not pair (another install's secret or an old version) |
| `browserzap run <workflow> --params rows.csv` | Runs a saved workflow without an agent (up to 50 rows per batch) |
| `browserzap uninstall` | Removes the helper registration (and a developer's unpacked copy); keeps your data |
| `browserzap uninstall --purge` | Also removes your BrowserZap data folder (cannot be undone) |

Environment variables (allowed sites, profile, upload folder, retention, …): <https://browserzap.com/docs/configuration>.

## Update

```cmd
npm install -g browserzap@latest
browserzap setup
```

Chrome updates the extension from the Chrome Web Store by itself. Your workflows, run reports and settings are kept.
If the extension is older than the companion program, the agent's status result says so: Chrome retries on its own, or
open `chrome://extensions` and press **Update**.

## Workflows and local storage

Batch runs, background runs, version history and reports are included. Each save keeps a local copy of the workflow, including literal arguments. Use parameters for private inputs. Deleting a workflow leaves its versions available for restore.

## Contributing

[Report a bug or request a feature](https://github.com/akash-yadav-dev/browserzap/issues/new/choose). See [CONTRIBUTING.md](https://github.com/akash-yadav-dev/browserzap/blob/main/CONTRIBUTING.md) for review and testing. [Report security issues privately](https://github.com/akash-yadav-dev/browserzap/security/advisories/new).

## Privacy

BrowserZap runs on your machine. It has no cloud service, no account, no telemetry and no analytics. The bridge
listens only on `127.0.0.1` and accepts only authenticated connections. Form values, passwords and cookies are never
logged; Comment mode screenshots cover password and card fields and stay on your computer. What the agent reads on a
page goes to the AI client you connected, under that client's terms. Full policy: <https://browserzap.com/privacy>.

## Known limitations

- Runs on Windows 10/11, macOS and Linux (Chrome, or Edge on Windows), tested on all three: the same install and
  `browserzap setup` everywhere (npm installs on macOS and Linux since 0.8.6).
- `chrome://` pages and the Chrome Web Store cannot be automated.
- Canvas apps (Google Docs, whiteboards) can be typed into, clicked at a point and drawn on, but BrowserZap cannot read
  their content back: the agent checks with a screenshot.
- Cross-origin frames (some cookie banners, embedded widgets) are not inspected; the agent may need you for that step.
- The agent's tab works in the background while you use Chrome; ask your agent to show you and it brings its tab to the
  front.
- BrowserZap checks form ownership and panel links when deciding whether a click needs approval. An English
  help question in a recognized accordion can mention paying or deleting without stopping the task. Custom
  controls with missing or conflicting markup can still prompt. The card explains the possible effect.
- Payments, card fields and bank fields are recognised by their words, in English and the main other languages, and a button in the
  same form as a card field counts as a payment. Unusual words can be missed, so stay close when bypass mode is on near a checkout.

## Licence

BrowserZap is open source under GNU AGPL version 3 only. See [the licence](https://github.com/akash-yadav-dev/browserzap/blob/main/LICENSE). It includes code from
Open Browser Control, whose MIT notice is kept in `THIRD_PARTY_NOTICES.md`.
