# Find across profiles (0.9.1)

**Goal.** "Open project xyz in Cloudflare" when the person has several Chrome profiles and nobody remembers which
account holds xyz. The agent finds it in **one call**, without asking. Every profile it does not need is only read,
and its tab is closed again. The person is asked only when the answer is not clear.

```
browser_profile_probe { url: "https://dash.cloudflare.com/", find: "xyz", select: true }
```

## How it works

1. The MCP server checks the call (bridge-server/mcp-profile-tools.js `probeTool`). It must pass `checkFind`, the allowed
   origins, `probeUrlRisk`, the background-run check and the per-session rate limit.
2. Hint path. If this site was found in a profile before, and `fresh` is not set, that profile is read alone first.
   An exact match there settles it, and the result lists "every other profile: not searched (remembered)".
3. Otherwise the bridge (bridge-server/profile-router.js `probeProfiles`) asks every connected profile **at once**, up to
   `MAX_PROBE_PROFILES` = 6. Each profile is its own Chrome process, so the worst case is about 10 s.
4. Each extension (src/background/service-worker.ts `profileProbe`):
   - refuses if the person opted this profile out;
   - opens a background tab outside every group;
   - polls until the page can be read. A heavy app is read once half the time has passed;
   - with `find`, keeps reading until an exact match appears or the time is up;
   - counts **names of links, buttons, headings and list, tree and option items**: equal (`exact`) or containing
     (`partial`). It never matches body text;
   - records `{ at, site, outcome }` in this profile and closes the tab.
5. The MCP server applies `decideFind`:

| Results | Action |
|---|---|
| Exactly one profile has an exact match | `select`; with `select: true` the session switches there (or reports `rebindRequired`) |
| Two or more exact matches | `ask` the person, listing those profiles |
| Partial matches only | `report`; never chosen automatically |
| Signed in, not found | `report`: try the page that lists it |
| Nothing signed in or readable | `report` with the reason |

6. An unambiguous exact match is remembered as `origin → profile` in `<config>/profile-hints.json`. It stores no
   search text, expires after 30 days, and `browserzap profiles --forget` clears it.

## What leaves another profile

Per profile, only:

- signed in, signed out or unknown, with the kind of control that decided it (never its text);
- `found` and its counts;
- the site.

The full path is returned only for the chosen profile, so the agent can go straight there. No page text, no names, no
titles. Tested: `tests/e2e/debug-tools.e2e.mjs` asserts that the probed page's account control text never appears.

## Security

| Risk | Control |
|---|---|
| `find` as a yes/no oracle on another account ("does their mail say X?") | Names of navigable items only, never body text; 3–100 characters; **6 searches per session per 10 minutes**; each search recorded in that profile's Settings; per-profile opt-out |
| Opening a page acts (log out, unsubscribe, confirm, magic link, spends `?code=`) | `probeUrlRisk` refuses action paths, credential query names and `user:pw@` |
| Wrong account | Automatic switch only on exactly one **exact** match; a session that already acted elsewhere needs `rebind` (its tabs would close) |
| Another account's identifiers | Path only for the chosen profile; account-control text never returned |
| An agent turning the opt-out off | It lives in that profile's `chrome.storage`; only its Settings page writes it, and no bridge message can |
| Allowed sites | `BROWSERZAP_ALLOWED_ORIGINS` is checked in the MCP server and again in each extension |
| A profile on an older BrowserZap | Reported as unread ("update BrowserZap"); `found: "unknown"` is never a match |

Accepted residual risk: merely viewing some pages has small effects (a "seen" marker, analytics). The tab is
read-only and background, as if the person had opened the site and closed it.

## Tests

- `tests/profile-find.test.mjs`: `checkFind`, `probeUrlRisk`, every `decideFind` row, the rate limit, hint expiry,
  forget and broken files.
- `tests/e2e/debug-tools.e2e.mjs`: exact, partial and none on a real page; `select: true` switching; no page text;
  a risky URL refused.
- Real Chrome (owner): Cloudflare with two profiles where only one has the project.

## Later

- Several candidate URLs in one call.
- Offering to open a closed profile's window, always with the person's yes.
