# Release and rollback — BrowserZap

**Status:** applies from 0.3.0. Plan M19: known limitations and the release/rollback procedure.
**Gate:** a release is ready when `npm run release:check` passes on the exact commit that will be tagged.

BrowserZap is released as the public npm package **`browserzap`** (from 0.4.0) plus a git tag. Users install it with
`npm install -g browserzap` and run `browserzap setup`, which copies the bundled extension to
`%USERPROFILE%\BrowserZap\extension` for *Load unpacked* until the Chrome Web Store listing exists. The package
ships the minified extension without source maps. Publishing needs the owner's npm two-factor approval (§3a).

| You want to… | Read |
|---|---|
| cut a release | §1 → §4 |
| upgrade an existing install | §5 |
| remove BrowserZap | §6 |
| undo a release | §7 |

---

## 1. The version lives in four places

| Where | Field | Notes |
|---|---|---|
| `package.json` | `version` | the package version and the `npm pack` filename |
| `src/manifest.json` | `version` | the extension version Chrome shows as `BrowserZap v0.3.0` |
| `bridge-server/server.js` | `PROTOCOL_VERSION` | the wire protocol the bridge speaks |
| `src/bridge/websocket-bridge.ts` | `PROTOCOL_VERSION` | must equal the bridge's; checked by `tests/contract.test.mjs` and `release:check` |

`npm run release:check` refuses to continue when `package.json` and `src/manifest.json` disagree, or when the two
protocol constants differ. It also re-reads both built manifests after the build, so a stale `dist/` cannot slip
through.

**Bump the protocol** (both constants, one commit) whenever a frame shape changes: a new or renamed message type, a
removed or renamed `hello` field, a new close code, or a different handshake order. A bridge and an extension that
speak different protocols refuse each other with close code `4005` and a message that says so — that is the intended
behaviour, not a bug. Cosmetic changes, new tools answered by the MCP server, and documentation do **not** need a bump.

```cmd
:: version bump — package.json and src/manifest.json in the same commit
npm version 0.3.1 --no-git-tag-version
node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('src/manifest.json','utf8'));m.version=require('./package.json').version;fs.writeFileSync('src/manifest.json',JSON.stringify(m,null,2)+'\n')"
npm run release:check
```

Also update the version and protocol in the header of [`docs/STATUS.md`](STATUS.md) — it is the living status page.

---

## 2. Build and check

```cmd
npm run release:check
```

It runs, in order:

1. the version and protocol agreement checks (§1);
2. `npm run verify` — lint (8 security invariants), typecheck, unit/integration tests;
3. `npm run build` — webpack, the side-panel CSS, and the in-place sync of `extension/`;
4. the package check — `npm pack --dry-run` content assertions from `tests/release-package.test.mjs`.

It prints the version and protocol on success:

```
[release-check] PASS — 0.3.0 (protocol 4) is ready to tag: git tag -a v0.3.0 -m "BrowserZap 0.3.0"
```

The package contains **only** `bridge-server/`, the built `extension/`, `README.md`, `LICENSE`, `LICENSE-UPSTREAM` and
`THIRD_PARTY_NOTICES.md` (plus `package.json`). It never contains `pro/`, `tests/`, `docs/`, `src/`, `scripts/`,
`reports/`, `.commandcode/`, workflows, run reports, screenshots, logs, `.env` files, `*.pem` keys or lockfiles. That
allow-list is `package.json` → `files`, and the test fails if it widens.

Real-browser suites are not part of `release:check` (they need a browser and take minutes). Run them once before the
tag when the release touches clicking, tabs, waiting or targeting:

```cmd
npm run test:e2e
npm run demo
```

---

## 3. Smoke-test the package, then tag

```cmd
npm pack
:: browserzap-0.3.0.tgz
npm pack --dry-run --json          :: the exact file list
```

Install the tarball into a scratch folder before tagging; this catches a missing file that the allow-list test cannot:

```cmd
mkdir %TEMP%\bz-release && cd %TEMP%\bz-release
npm init -y
npm i <path>\browserzap-0.3.0.tgz
node node_modules\browserzap\bridge-server\index.js --help
node node_modules\browserzap\bridge-server\index.js --extension     :: copies the bundled extension under your profile
node node_modules\browserzap\bridge-server\index.js --uninstall     :: removes it again
```

`--extension` and `--uninstall` respect the real profile; the automated tests run the same commands against a sandbox
home (`tests/install.test.mjs`), so nothing in your profile is touched by `npm test`.

```cmd
git tag -a v0.3.0 -m "BrowserZap 0.3.0"
git push origin v0.3.0
```

Tag the commit that passed `release:check`. Tags carry no attribution line — the tag message is the product and version.

---

## 3a. Publish to npm

From the tagged commit, in the owner's own terminal (npm asks for the two-factor code there; Claude Code's shell
cannot answer it):

```cmd
cd /d D:\projects\Browsio
npm run release:check
npm publish --dry-run          :: read the file list: no .map, no pro/, no docs/
npm publish
```

Check it: `npm view browserzap version`, then in an empty folder `npm install -g browserzap` and `browserzap --help`.
The notes for each version are in `CHANGELOG.md`; paste them into the GitHub release.

**Pushing the tag publishes by itself** only once npm Trusted Publishing is set up: npmjs.com → package `browserzap`
→ Settings → Trusted Publisher → GitHub Actions, repository `akash-yadav-dev/browserzap`, workflow `release.yml`.
Without it the workflow's publish step fails with `E404 Not Found - PUT https://registry.npmjs.org/browserzap` (an
unauthenticated publish, not a package problem) and the GitHub release is not created. Publish by hand as above, then
re-run the failed workflow (`gh run rerun <id>`): it skips the already-published version and creates the release with
the extension zip. This is what happened for 0.4.0. **Since 0.5.0 Trusted Publishing is set up and validated**: the
tag push publishes (`_npmUser` is GitHub Actions); the by-hand path above is only the fallback.

The registry has a new version within a minute; the npmjs.com package page and a local `npm view` can show the old
one for a few minutes longer (caches). Check with `npm view browserzap version --prefer-online`.

## 3b. Chrome Web Store package

`release.yml` attaches `browserzap-extension-<version>.zip` to the GitHub release; build the same file locally with
`npm run build && npm run package:store`. It is `extension/` **without the manifest `key`**: the store signs the
extension itself and refuses an upload whose manifest has one. The unpacked build keeps the key, which is what gives
Load-unpacked users the stable id `gienkaoaimdjmcjdejjanmbkpfakmkno`.

The store build therefore may get **its own id**, and it did: **`bbnmhaonicbmljhbahimpgfafbjoijpe`** (assigned 2026-10-29, set in `STORE_EXTENSION_ID`). The native host only starts for ids in
`bridge-server/extension-id.js` → `ALLOWED_EXTENSION_IDS`, so after the first upload:

1. Developer dashboard → the item → copy its id (32 letters a–p).
2. Set `STORE_EXTENSION_ID` in `bridge-server/extension-id.js` to it (a `fix/…` branch, a patch release).
3. Users run `browserzap setup` once more; `browserzap doctor` checks that both ids are allowed.

Until that release, a store-installed extension cannot start the helper (`doctor`: "Host allows this extension id").
Upload the first store build as **Unlisted** so nobody installs it before step 3 has shipped.

Each later release: upload the zip from the GitHub release in the dashboard (Package → Upload new package) and submit
for review. Store review applies to every update; npm users have the release at once.

## 4. Release notes: state the limitations

Every release note repeats the current limitations rather than implying universal support. The full list is
[`docs/SUPPORT_MATRIX.md`](SUPPORT_MATRIX.md); the ones that change what a user can expect:

- **Windows only** so far, Chrome only (Firefox removed). macOS, Linux, Edge, Brave and remote operation are untested
  and unsupported.
- `chrome://` and Web Store pages are out of scope (`UNSUPPORTED_PAGE`).
- Clicks in a background tab are dispatched inside the page (`clickVia: "dom"`); sites that check `isTrusted` need the
  tab in front.
- Canvas, role-less custom widgets and cross-origin iframes need a person; open shadow roots work.
- Risk classification is heuristic; approvals exist for that reason and are never paywalled.
- Licensing is checked locally and can be removed by a determined user (accepted, ADR-006).

---

## 5. Upgrade an existing install

```cmd
:: from a checkout
git pull && npm ci && npm run build
node bridge-server/index.js --extension     :: syncs the copy Chrome loads ("Updating extension: 0.3.0 → 0.3.1")
npm run bridge:restart                      :: replaces a bridge still running the old code; keeps the terminal open
:: from the package
npm i -g browserzap@0.3.1
browserzap --extension
```

Then reload: `chrome://extensions` → the BrowserZap card → reload ↻.

**What an upgrade keeps.** Everything in the config folder — the pairing token, `workflows/`, `runs/`,
`screenshots/`, `logs/` and the licence — because the upgrade only replaces code. An install from before the
Browsio → BrowserZap rename is migrated once: the old `Browsio` folder is renamed to `BrowserZap` (never overwriting
a newer one), so the extension stays paired without re-pairing. This is covered by
`tests/install.test.mjs` ("an upgrade from a pre-rename … install keeps …").

**If the extension is refused after an upgrade** ("this bridge speaks protocol 4, the client sent 3"): an old bridge
process is still running. `npm run bridge:restart` replaces it; an MCP client that starts an updated BrowserZap does
it by itself. See [`docs/TROUBLESHOOTING.md`](TROUBLESHOOTING.md) §16a.

---

## 6. Uninstall

```cmd
node bridge-server/index.js --uninstall            :: the installed extension copy only
node bridge-server/index.js --uninstall --purge    :: also the config folder
```

- `--uninstall` removes `<home>\BrowserZap\extension` (the copy `--extension` created) and the now-empty
  `BrowserZap` folder, and prints every path it removed. Your data stays.
- `--uninstall --purge` also removes the config folder: pairing token, `workflows/`, `runs/`, `screenshots/`, `logs/`
  and the licence. **This cannot be undone** — copy the folder first if you may come back.
- Both are non-interactive, can be repeated, and refuse to delete anything that is not BrowserZap's: a drive root, a
  folder containing your home or working directory, or a folder holding no BrowserZap data (a wrong
  `BROWSERZAP_HOME`). Nothing outside BrowserZap's own folders is ever touched.
- Chrome keeps the extension it already loaded; the command cannot unload it. Remove it in
  `chrome://extensions` (Developer mode → BrowserZap → Remove).

---

## 7. Rollback to the previous release

Do this when a release breaks install, pairing, the tool contract or a workflow you rely on. Rolling back is safe with
respect to data: the config folder layout is version-independent, and a downgrade never deletes workflows, reports,
screenshots or the licence.

```cmd
git fetch --tags
git tag --list "v*" --sort=-v:refname        :: newest first
```

Work in a separate folder so the broken checkout is left as it is (the same pattern as any feature branch):

```cmd
git worktree add ..\Browsio-rollback v0.3.0
cd ..\Browsio-rollback
npm ci
npm run verify
npm run build
node bridge-server/index.js --extension       :: downgrades the copy Chrome loads ("Updating extension: 0.3.1 → 0.3.0")
npm run bridge:restart                        :: the important step: see below
```

Then reload the extension (`chrome://extensions` → reload ↻) and check:

```cmd
npm run health
node bridge-server/index.js --license-status
```

**The stale bridge is the usual cause of a failed rollback.** Rebuilding changes the files, not the running process:
an updated bridge keeps serving the new protocol, and the rolled-back extension is refused with
`Version mismatch: this bridge speaks protocol N`. `npm run bridge:restart` asks whatever listens on
`127.0.0.1:<port>` for its protocol; a bridge that speaks another version is stopped **only if it is a `node`
process**, and the current one is started in that terminal. A current bridge is left alone, and anything that is not a
BrowserZap bridge is never touched (`--force` overrides, for a bridge that no longer answers). Keep the terminal open.

If the MCP client started the bridge, restart the client instead: it replaces an outdated bridge itself and logs
`bridge_outdated`, then `bridge_replaced`, to `<config dir>%LOCALAPPDATA%…\logs\bridge-<date>.log`.

Three things a rollback does **not** do:

1. it does not unload or reinstall the extension for you — reload the card;
2. it does not change the pairing token, so no re-pairing is needed (and if a rollback predates the rename, the
   `Browsio` → `BrowserZap` migration still applies once);
3. it does not delete data written by the newer version. Workflows, run reports and session logs are plain JSON/JSONL
   and stay readable; a newer file the older code does not understand is listed as `broken` in `workflow_list` rather
   than deleted.

**Restore a config backup** only if the folder itself was damaged (the rollback does not touch it):

```cmd
:: stop every BrowserZap process first, then:
xcopy /E /I /Y <backup>\BrowserZap "%LOCALAPPDATA%\BrowserZap"
```

Finally, mark the withdrawn release in [`docs/STATUS.md`](STATUS.md) (defect log + pending) so the next release notes
say what happened.
