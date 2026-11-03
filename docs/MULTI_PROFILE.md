# Several Chrome profiles at once

**Since protocol 4 (2026-10-23).** If you use more than one Chrome profile (for example a work account and a
personal one), each profile has its own copy of the BrowserZap extension, with its own tabs, logins and storage.
All of them can now connect to the same bridge at the same time, and an agent chooses which account it acts in.

Before protocol 4 the bridge accepted one browser profile at a time and refused the second with close code `4002`.

## Set it up

1. In **each** Chrome profile: install BrowserZap from the Chrome Web Store. Every profile needs its own install.
   (Developer path only: `chrome://extensions` → Developer mode → **Load unpacked** → the checkout's `extension/`
   folder, after `browserzap setup --dev`.)
2. In each profile's BrowserZap side panel: paste the same pairing token (`npm run bridge -- --print-token`).
3. In each side panel, open **Settings → Profile name** and name it, e.g. `Work` and `Personal`. Without a name
   they are called `Profile 1`, `Profile 2`, …; a number is never reused while the bridge runs, so two connected
   profiles cannot both be `Profile 2`.

If the store build and a developer build of the extension are both running (two different extension ids), the side
panel warns and says to turn one off in `chrome://extensions`: they can both answer, so clicks and approvals could
otherwise go to the other one.

`npm run health` lists the connected profiles. The side panel shows *"This profile: Work. 2 Chrome profiles are
connected"*.

## How an agent chooses

| Connected profiles | What happens |
|---|---|
| One | The session acts there, as before. Nothing to choose. |
| More than one, none chosen | Page actions fail with **`PROFILE_REQUIRED`** and nothing is done in either browser. The result lists the profiles. BrowserZap never guesses which account to use. |
| More than one, one chosen | The session acts only in the chosen profile. |

Tools:

- `browser_list_profiles`: the connected profiles (`id`, `label`, `browser`, `connectedAt`, `selected`).
- `browser_select_profile { "profile": "Work" }`: choose by name (case-insensitive) or id. It holds for the session.
- `browser_status`: also lists `evidence.profiles`, and answers `PROFILE_REQUIRED` while the choice is open.

To pin an MCP client to one account, set `BROWSERZAP_PROFILE` in its config:

```json
{ "mcpServers": { "browserzap-work": { "command": "node", "args": ["<path>/bridge-server/index.js"],
  "env": { "BROWSERZAP_PROFILE": "Work" } } } }
```

Two clients (or two sessions) can each work in a different profile at the same time.

## Rules that keep accounts apart

- A session is bound to **one** profile. It never moves by itself: when a second profile connects later, a session
  that was acting in the first stays there. If its profile disconnects, its actions wait for that profile to come
  back (up to 25 s), and are never sent to another one.
- A session's tab group, approvals and pause/resume exist only in its profile. The other profile's side panel never
  sees it.
- A **side-panel workflow run** acts in the profile whose side panel started it, and only that side panel shows its
  progress or can cancel it. One side-panel run at a time across all profiles.
- Only an extension can rename its profile (`profile_update`); agents cannot.
- Every profile authenticates with the pairing token, as before; the bridge is still loopback-only.

## Limits

- Profile names come from the side panel, not from Chrome (reading Chrome's own profile name or email would need
  the `identity` permission, which BrowserZap does not request).
- One side-panel workflow run at a time, across profiles.
- The automated browser tests run one browser profile; the routing between profiles is covered by
  `tests/bridge.test.mjs` with simulated extensions. Verify with your two real profiles once (the review plan in
  `docs/reports/browserzap-audit.html`).
