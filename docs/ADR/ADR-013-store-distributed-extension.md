# ADR-013 — The Chrome Web Store distributes the extension; npm ships only the bridge

**Status:** Accepted — decided 2026-11-02, implemented in 0.7.0
**Supersedes part of:** ADR-010 §3 ("Registration by `browserzap setup`"): setup no longer copies a bundled extension
to `%USERPROFILE%\BrowserZap\extension` as the normal path. Everything else in ADR-010 stands — the stable id, the
helper, the registration and the extension asking the helper for the token.
**Depends on:** ADR-002 (loopback-only authenticated WebSocket stays the data channel), ADR-010 (native messaging
host), ADR-003 (exact targeting), ADR-006 (free/Pro boundary — unaffected)
**Date:** 2026-11-02

---

## Context

Until 0.6.1 every npm version bundled `extension/`, and `browserzap setup` copied it under the user's profile for
*Load unpacked*. That was right while the Chrome Web Store listing was being built; it is wrong for a public product:

1. **Chrome does not allow scripted installation of an unpacked extension.** Every user had to open
   `chrome://extensions`, enable Developer mode, click *Load unpacked* and choose a folder. That is the single biggest
   step where a new user stops, and it showed the *Disable developer mode extensions* prompt.
2. **An unpacked copy never updates itself.** A fixed extension could be matched only by shipping a new npm package and
   telling the user to reload a card.
3. **The manifest `key` was published in every tarball.** The public key in `src/manifest.json` is enough to derive
   the trusted unpacked id, so anyone could build a copy the native host would accept (plan F10). The key also makes
   the store refuse an upload, so the released zip always stripped it — two builds, two ids, one confusing story.
4. **There was no single version authority.** npm carried a copy of the extension that Chrome loaded, while the store
   item `bbnmhaonicbmljhbahimpgfafbjoijpe` (approved 2026-10-29, Unlisted, holding the 0.5.0 build) carried another.

The owner decided on 2026-11-02 to launch publicly now, free, as 0.7.0 (D1), with the store as the only user install
path (D3) and no migration, because there are no users yet (D7).

## Decision

### 1. The store is the only user install path

The extension is installed from the Chrome Web Store item `bbnmhaonicbmljhbahimpgfafbjoijpe`. Chrome updates it. npm
ships the bridge, the native messaging helper and the MCP server, and its `files` allow-list no longer includes
`extension/`.

*Load unpacked* remains supported as a **developer** path from a source checkout: `npm run build` still writes
`extension/` for developers, the E2E harness and `npm run package:store`, and `--extension` still copies it for a
developer. It is no longer how anyone is told to install BrowserZap.

### 2. In production the native host accepts only the store id

`bridge-server/extension-id.js` holds both ids: the store id (production) and the unpacked id derived from the
manifest key (`gienkaoaimdjmcjdejjanmbkpfakmkno`, development). The host manifest's `allowed_origins` contains the
store id only unless the developer opts in (§3), and `native-host.js` refuses any other origin. The old tarballs'
published key is therefore no longer sufficient to start the helper.

A missing or unreadable dev-mode file means **store only**: the decision fails closed.

### 3. `browserzap setup --dev` is the developer opt-in, and it is saved

An environment variable cannot carry dev mode: Chrome starts the native host itself, so a `BROWSERZAP_DEV=1` in the
user's shell never reaches it (plan F2). The choice is therefore written once, by setup, into the config directory
next to the pairing secret (user-only permissions):

```json
{ "allowDevExtension": true }
```

- `browserzap setup --dev` sets it, and the setup output says the helper now accepts the developer build too.
- `browserzap setup` without `--dev` sets it back to false, and says so — a developer who runs a plain `setup` gets
  store-only and is told why their unpacked card stopped connecting.
- One resolver reads it (manifest writer, `native-host.js`, `doctor`), so the three places that decide the allowed ids
  cannot disagree. `doctor` names the mode: *Allowed extensions: store only* or *store + developer build
  (`setup --dev`)*.

### 4. The protocol is never bumped ahead of the store

Chrome Web Store review runs after the upload, so a store build always lags the npm package that was tagged after it.
Therefore:

- a release that changes the wire protocol uploads to the store **first**, and tags npm only once that version is
  live (docs/RELEASE.md §0);
- the bridge keeps accepting the **previous** store build for one release: `hello` carries `extensionVersion`, a
  missing value means "≤ 0.6.1", and an extension older than `MIN_EXTENSION_VERSION` produces a notice in
  `browser_status` — never a refused connection;
- a bridge-only release that changes nothing in `src/` may skip the store step, but must not change the protocol.

`extensionVersion` is additive; the protocol stays **4**.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Keep copying `extension/` from npm as the normal path | Chrome cannot install it without Developer mode, and an unpacked copy never updates itself |
| Ship the extension on npm and tell users to load it | Same two problems, and it republishes the key that makes the trusted id forgeable |
| Accept both ids in production, with no flag | Any old tarball's key could then start the helper on any machine; the unpacked id is a developer convenience, not a product identity |
| An env var or a CLI flag per run (`--dev`) rather than a saved file | The native host is started by Chrome with no arguments and no inherited environment: only a file works |
| A separate "developer" host manifest registered alongside the production one | Two registrations for one host name; the resolver above is simpler and fails closed |
| Refuse a connection from an older store extension | After any npm release the store build legitimately lags by a review cycle; refusing would break every user's install until Google approves |
| Publish npm first and let the store catch up | A protocol bump would disconnect every store user with `4005` until the review finished |

## Consequences

- **The user's install is two steps and no Developer mode:** the store listing, then `npm i -g browserzap` and
  `browserzap setup`. `setup` prints the store link when the extension is missing.
- **The npm package is smaller and safer.** No `extension/`, no published key, no source maps. `tests/release-package.test.mjs`
  and a `release.yml` step both fail if any `extension/` path reappears.
- **`doctor` must work without a bundled extension** (plan F1): with no manifest on disk it reports the store id and
  passes, instead of crashing on a missing `extension/manifest.json`.
- **Two versions can be live at once**, by design: the npm bridge may be newer than the store extension. The bridge
  reports both and warns; `browser_status` names the extension version it is talking to.
- **A rollback has two halves** (docs/RELEASE.md §7): `npm i -g browserzap@<previous>` takes effect at once, while the
  store half is the dashboard's rollback to the previous package and another review.
- **Developers must remember `--dev`.** It is documented in `README.md`, `docs/DEVELOPMENT.md`,
  `docs/REAL_CHROME_TESTING.md` and `docs/TESTING.md`, and both setup and doctor print the current mode.
- **Code exposure expectations are unchanged.** A store extension's files can be downloaded, and old npm tarballs stay
  downloadable. Neither has ever contained a secret: the `pro/` and key allowlist is checked by every release.
- **ADR-010's remaining guarantees hold.** The host still admits exactly the origin configured for it, the token still
  travels only to that origin, and the WebSocket stays loopback-only and authenticated.

## Revisit condition

Revisit if the store cannot keep the extension id across a publisher or listing transfer, if Chrome changes how native
messaging origins are matched, or if a signed installer is added for another platform. The extension id, the saved
dev-mode flag and the protocol rule are the three things a later change must not break silently.
