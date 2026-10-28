# BrowserZap

**Let the AI agent on your computer use your own Chrome — your tab, your logins — while you watch and stay in control.**

Website: <https://browserzap.com> · Contact: <hello@browserzap.com> · Security: <security@browserzap.com>

BrowserZap connects an MCP agent (Claude Code, Codex CLI, Cursor, …) to the Chrome you already use. There is no cloud
browser, no copied cookies and no new login: the agent works in your real tab, and you can see every step.

- **Exact, not approximate.** Every click and fill is resolved to exactly one element by its role and name. If two
  elements match, nothing happens and the agent is told which ones.
- **You approve what matters.** Submits, payments, deletions and posts wait for **Approve once** in the side panel.
- **Your passwords stay yours.** The agent never types a password, one-time code or card number. The page asks you
  to (**Your turn** → **Done**), and what you type is never logged.
- **Stop at any time.** A pill on the page and a switch in the side panel take the tab back at once.
- **Record once, replay many.** Save a task as a workflow and run it again with new values, step by step and checked.

## Requirements

- Windows 10 or 11 (macOS and Linux are not supported yet)
- Google Chrome
- Node.js 22 or newer; 24 recommended (<https://nodejs.org>)
- An MCP client: Claude Code, Codex CLI, Cursor or another

## Install

```cmd
npm install -g browserzap
browserzap setup
```

`browserzap setup` does three things:

1. Registers a small helper with Chrome for your Windows user only (no administrator rights), so the extension
   connects by itself. There is no token to copy.
2. Copies the BrowserZap extension to `%USERPROFILE%\BrowserZap\extension` and prints that path.
3. Finds Claude Code, Codex CLI and Cursor, shows the exact entry it would add for BrowserZap, and adds it only after
   you answer `y`.

Then load the extension (Chrome does not allow this step to be automated):

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the folder `setup` printed.
3. Click the BrowserZap icon to open the side panel. It turns green when it is connected.

A Chrome Web Store listing is on its way; until then the extension is loaded from the package as above.

Check everything with:

```cmd
browserzap doctor
```

## Use it

Restart your MCP client and ask for something in the browser, for example: *"Open example.com and tell me what the
main heading says."* If Chrome is closed, the first browser request opens it.

While the agent works, a small cursor shows where it is acting, and a pill at the top of the page says the agent is
working. Press **Stop** on the pill, or switch control in the side panel, to take over.

Things to try:

- *"Search Wikipedia for 'Model Context Protocol' and summarise the first paragraph."*
- *"In my GitHub notifications, list the unread ones from this week."* (uses your existing login)
- *"Fill in the contact form on this page with my details, but let me approve before sending."*
- *"Record a workflow called `export-report` while I show you how to download last month's report."*

## Troubleshooting

| You see | Do this |
|---|---|
| The side panel stays grey or says *Not paired yet* | Run `browserzap setup`, then press the reload icon on the BrowserZap card in `chrome://extensions`. `browserzap doctor` says which part is missing |
| Chrome says *Disable developer mode extensions* on start-up | Expected while the extension is loaded unpacked. Choose **Keep**; the Chrome Web Store version will not show it |
| A bar says *"BrowserZap" started debugging this browser* | Expected: Chrome shows it whenever an agent can act. Press **Stop** in the page to end control |
| Your agent does not list BrowserZap's tools | Restart the agent app after `browserzap setup`. To add it by hand, `browserzap --help` prints the exact MCP configuration |
| A step stops with *"needs you"* | The page asked for a password, a code or an approval. Do it in the page, press **Done**, and the agent continues |
| Anything else | Run `browserzap doctor` and email <hello@browserzap.com> with its output (it contains no passwords or page content) |

## Commands

| Command | What it does |
|---|---|
| `browserzap setup` | One-time setup (above). Safe to run again |
| `browserzap doctor` | Checks the helper registration, the extension id and the connection |
| `browserzap run <workflow> --params rows.csv` | Runs a saved workflow without an agent (one row on the free plan) |
| `browserzap uninstall` | Removes the helper registration and the extension copy; keeps your data |
| `browserzap uninstall --purge` | Also removes your BrowserZap data folder (cannot be undone) |

## Update

```cmd
npm install -g browserzap@latest
browserzap setup
```

Then press the reload icon on the BrowserZap card in `chrome://extensions`. Your workflows, run reports and settings
are kept.

## Free and Pro

The free plan includes every browser tool and every safety control, plus up to 10 saved workflows. BrowserZap Pro
(running a workflow over many rows, workflow history, run reports) is coming soon. Safety controls are never paid
features.

## Privacy

BrowserZap runs on your machine. It has no cloud service, no account, no telemetry and no analytics. The bridge
listens only on `127.0.0.1` and accepts only authenticated connections. Form values, passwords and cookies are never
logged. What the agent reads on a page goes to the AI client you connected, under that client's terms. Full policy:
<https://browserzap.com/privacy>.

## Known limitations

- Windows only so far; Chrome only.
- `chrome://` pages and the Chrome Web Store cannot be automated.
- Canvas apps, some custom widgets and cross-origin frames may need you to do the step.
- In a background tab, clicks are made inside the page; a site that requires a real user click needs the tab in front.
- Risk detection is heuristic. Approvals are there for that reason.

## Licence

BrowserZap is proprietary software, free to use on the free plan. See `LICENSE`. It includes code from
Open Browser Control (MIT); see `LICENSE-UPSTREAM` and `THIRD_PARTY_NOTICES.md`.
