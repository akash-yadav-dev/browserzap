# Several Chrome profiles at once

**Since protocol 4 (2026-10-23).** If you use more than one Chrome profile (for example a work account and a
personal one), each profile has its own copy of the BrowserZap extension, with its own tabs, logins and storage.
All of them can now connect to the same bridge at the same time, and an agent chooses which account it acts in.

Before protocol 4 the bridge accepted one browser profile at a time and refused the second with close code `4002`.

**0.9.1** makes the choice something an agent can carry out on its own: the list says what state each profile is in,
selection accepts the person's own words, a read-only probe answers "which one am I logged into", and a session is told
before it moves that moving closes the tabs it has open in the profile it leaves.

## Reconnecting during a task (0.9.4 development)

After the first action the MCP process remembers the profile ID in memory. A confirmed profile switch updates it.
If the bridge restarts while the process is still running, the session waits for that same profile even if another
profile connects first. The extension keeps its tabs for 30 seconds for the session to return. No action is replayed.
This needs the updated bridge and MCP process. Older clients still use their existing handshake.

## Set it up

1. In **each** Chrome profile: install BrowserZap from the Chrome Web Store. Every profile needs its own install.
   (Developer path only: `chrome://extensions` → Developer mode → **Load unpacked** → the checkout's `extension/`
   folder, after `browserzap setup --dev`.)
2. In each profile's BrowserZap side panel: paste the same pairing token (`npm run bridge -- --print-token`).
3. In each side panel, open **Settings → Profile name** and name it, e.g. `Work` and `Personal`. Without a name
   they are called `Profile 1`, `Profile 2`, …; a number is never reused while the bridge runs, so two connected
   profiles cannot both be `Profile 2`. **Other names** (up to five, 32 characters each) can be added to the same
   profile, so `office` or `izmo` also select it: matching ignores case and spacing, and accepts part of a name when
   only one profile matches.

If the store build and a developer build of the extension are both running (two different extension ids), the side
panel warns and says to turn one off in `chrome://extensions`: they can both answer, so clicks and approvals could
otherwise go to the other one.

`npm run health` lists the connected profiles, and `browserzap profiles` does the same from the command line (add
`--json` for an agent). The side panel shows *"This profile: Work. 2 Chrome profiles are
connected"*.

## How an agent chooses

| Connected profiles | What happens |
|---|---|
| One | The session acts there, as before. Nothing to choose. |
| More than one, none chosen | Page actions fail with **`PROFILE_REQUIRED`** and nothing is done in either browser. The result carries the profiles themselves, every name each one answers to, a three-step next action (list → match the person's words → select) and the note that Private/Incognito is not a profile. BrowserZap never guesses which account to use. |
| More than one, one chosen | The session acts only in the chosen profile. A move to another one needs `rebind: true`, and says first how many tabs it would close. |

Tools:

- `browser_list_profiles`: the connected profiles (`id`, `label`, `browser`, `connected`, `connectedAt`, `lastSeenAt`,
  `selected`, `buildId` (`store` or `dev`), `extensionVersion`, `supported`, and the names it answers to in `aliases`
  and `acceptedNames`), plus a top-level `known` list of profiles that connected before and are not connected now.
- `browser_select_profile { "profile": "Work" }`: choose by id, label or alias — case- and space-insensitive, with a
  unique substring accepted. Ambiguous input returns the candidates and the exact names to use, never a guess. It holds
  for the session.
- `browser_select_profile { "profile": "Personal", "rebind": true }`: move a session that has already acted. Without
  `rebind` the move is refused once with `REBIND_REQUIRED`: "switching to … ends the session in the old profile and
  closes the tabs it opened there. Say so to the person, then repeat with `rebind: true` — or start a new session."
- `browser_profile_info { "profile": "Work" }`: read-only context for one profile — `openTabCount`, `activeHost`,
  `topHosts` (up to five, with counts) and `incognitoWindows`. Hosts only; never page titles or full URLs.
- `browser_profile_probe { "url": "https://github.com" }`: read-only; one background tab per connected profile (or the
  ones named in `profiles`), classified `signedIn` / `signedOut` / `unknown`, the tab closed every time, and one
  decision for the set. At most 6 profiles, all at once, 10 s each; it never clicks, types or approves, and it answers
  `TAB_BUSY` while a background workflow run drives this session's tab.
- **Find across profiles** — `browser_profile_probe { "url": "https://dash.cloudflare.com/", "find": "xyz", "select": true }`:
  the agent does not ask which profile holds project xyz; each profile reports whether a link, button, heading or list
  item is named `xyz` (exact / partial / none, counts only), and the session switches to the one exact match. Two
  matches ask the person; partial matches never switch. Rules, limits and security: docs/design/FIND_ACROSS_PROFILES.md.
- `browser_status`: also lists `evidence.profiles`, and answers `PROFILE_REQUIRED` while the choice is open.

**The profile a client used last (perf wave 1).** When an agent chooses a profile (`browser_select_profile`, or a
probe that switched), the MCP server remembers its id for that client in that working folder
(`last-profile.json` in the config folder, keyed by a hash of the client name and the folder; no names, no URLs). The
next session binds to it on its first browser call only when **no** profile is chosen yet and **exactly that id** is
connected; the result says so in one line, and `browser_select_profile { rebind: true }` moves away as usual. It never
picks between profiles it does not know: if the remembered one is not connected, `PROFILE_REQUIRED` stands.
`BROWSERZAP_PROFILE` wins over it, and `browserzap profiles --forget` clears it.

**A probe stops early only to ask.** It waits for every profile unless two have already matched (exact `find`
matches, or signed in without `find`); then the answer is "ask the person" whatever the rest say, so the profiles not
waited for are reported as `CANCELLED` ("not waited for"). It never stops early on a single match, because a slower
profile could still match too.

`browser_profile_info` and `browser_profile_probe` are **local** tools: the bridge answers them for one named profile,
so they never act on a page and never move the session's tab group. Against an extension older than 0.9.1 they answer
`UNSUPPORTED` ("update BrowserZap"), and that profile's `supported` is `false`.

### What "not connected" means

A profile that is installed but asleep, never paired, or refused by the bridge (`4003` token, `4005` version) is not in
the connected list. It appears under `known` instead, with `lastSeenAt` and the one action that fixes it — open Chrome
with that profile, open its BrowserZap side panel once to pair it, or update BrowserZap there — and
`browserzap profiles` prints the same. `buildId` says whether a connected profile is the store build or a developer
build, so a dev + store pair in one physical profile is never read as two accounts.

### "Which one am I logged into?"

`browser_profile_probe { url }` answers it without acting: one background tab per profile, outside the session's tab
group, read with `page_inspect`, then closed every time. A verdict names the signal that decided it (a redirect to a
sign-in path, a "Sign in" control, an account menu), so a wrong answer is explainable rather than silent. It is
bounded (4 profiles, 10 s each) and the session's profile does not change.

To pin an MCP client to one account, set `BROWSERZAP_PROFILE` in its config:

```json
{ "mcpServers": { "browserzap-work": { "command": "node", "args": ["<path>/bridge-server/index.js"],
  "env": { "BROWSERZAP_PROFILE": "Work" } } } }
```

Two clients (or two sessions) can each work in a different profile at the same time.

## Rules that keep accounts apart

- A session is bound to **one** profile. It never moves by itself: when a second profile connects later, a session
  that was acting in the first stays there. If its profile disconnects, its actions wait for that profile to come
  back (up to 25 s), and are never sent to another one. A move it was told to make (`rebind: true`) is the one
  exception, and it ends the old profile's session: its tab group is cleaned up and those tabs close.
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
- `browser_profile_probe` is a **heuristic**: a site can look signed out and be signed in, or the reverse. Every verdict
  names the signal behind it, so a wrong one is explainable. It costs one background tab and one page load per profile,
  and it refuses to run while a workflow drives a tab.
- `browser_profile_info` reports hosts, tab counts and the Incognito window count — never page titles or addresses.
- The new profile fields and the two new tools need **extension 0.9.1 or newer**; an older store build is listed with
  `supported: false` and those calls answer `UNSUPPORTED` ("update BrowserZap") — no new permission, protocol stays 4.
- The automated browser tests run one browser profile; the routing between profiles is covered by
  `tests/bridge.test.mjs` with simulated extensions. Verify with your two real profiles once (the review plan in
  `docs/reports/browserzap-audit.html`, and the checklist in [REAL_CHROME_TESTING.md](REAL_CHROME_TESTING.md) §8).
