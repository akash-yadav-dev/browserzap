# Release and rollback — BrowserZap

**Status:** applies from 0.3.0; store-first ordering from 0.7.0. Plan M19: known limitations and the
release/rollback procedure.
**Gate:** a release is ready when `npm run release:check` passes on the exact commit that will be tagged.
**Since 2026-11-05 publishing is manual and separate from merging** (owner decision): a merge to `main` only builds
the store zip; the tag, the GitHub release and npm happen only when the owner runs **Release** by hand (§0).

BrowserZap ships as two public artefacts:

- the **Chrome Web Store extension** — item `bbnmhaonicbmljhbahimpgfafbjoijpe`, the only user install path for the
  extension;
- the public npm package **`browserzap`** (from 0.4.0) — the bridge, the native messaging helper and the MCP server.
  It ships **no** `extension/` folder and no source maps.

Users install the extension from the store, run `npm install -g browserzap`, then `browserzap setup`. A source checkout
is the developer path: `npm run build` writes `extension/`, loaded with *Load unpacked*, and `setup --dev` lets the
helper accept it.

Publishing to npm needs the owner's approval at the `npm-release` environment (§3a).

| You want to… | Read |
|---|---|
| know the order a release goes in | §0 |
| cut a release | §1 → §4 |
| upgrade an existing install | §5 |
| remove BrowserZap | §6 |
| undo a release | §7 |

---

## 0. The order a release goes in

The store is reviewed and the npm tag is not, so the store comes first:

| Step | Who | What | Gate |
|---|---|---|---|
| 0 | owner | Everything for the release is verified locally (RELEASE_CHECKLIST.md §1–3) and **no open or draft PR belongs to it** | checklist ticked |
| 1 | anyone | Merge the PR to `main`. Merging means the release is verified. **Nothing tags or publishes on a merge.** | CI green |
| 2 | CI | `store-package.yml` builds `browserzap-extension-<version>.zip` plus its `.sha256` from that commit and uploads them as a workflow artifact | Artifact present; the job summary prints the version, the commit, the zip size and its sha256 |
| 3 | owner | Download the artifact (or `npm run build && npm run package:store` and compare the sha256), upload it in the dashboard (Package → Upload new package) and submit for review | Google review passes and the store shows the version Published |
| 3b | owner | Once it is Published: merge the release-day PR (the dates in RELEASE_CHECKLIST.md §5, `released: true`). Nothing is deployed by the merge | the Release run refuses to start publishing while `web/lib/site.ts` says the version is not out |
| 4 | owner | **Run Release by hand** once the store shows the version Published: Actions → *Release* → *Run workflow* on `main`, `version` = the version, tick `store_published`; or `gh workflow run release.yml --ref main -f version=<version> -f store_published=true` | `release.yml` takes the **latest `main`**, refuses another branch, a version that does not match `package.json`, an existing tag, or an unticked box; runs `release:check` and builds the zip |
| 5 | CI | Publishing action 1: creates tag `v<version>` on that commit and the GitHub release with the zip and its `.sha256` | the release's sha256 equals the store record's |
| 6 | owner → CI | Publishing action 2: approve the `npm-release` environment; npm publishes | `npm view browserzap version` matches; `npm pack browserzap@<version>` has no `extension/` |
| 7 | CI | Publishing action 3: the `website` job builds browserzap.com from the same commit and uploads it, only after npm has the version | the job reads the live site until it shows the version |

**Pushing a tag by hand no longer starts anything**, and nobody tags from a laptop: the tag is created by the
Release run, on the commit it checked.

**Never tag npm ahead of the store.** The protocol rule (F9): a protocol bump published to npm before the matching
store extension is live would disconnect every store user (close code `4005`) until Chrome updates them, which takes a
review cycle. So:

- the protocol only changes in a release whose store build is already live;
- the bridge must accept the **previous** store build for one release — a missing or older `extensionVersion` in
  `hello` is reported as a notice, never refused (WP5; `browser_status` says which version is connected);
- a bridge-only release that changes nothing in `src/` may skip steps 2–3, but it must not change the protocol.

Uploading to the store can later be automated with the Chrome Web Store API from `store-package.yml`, in a protected
environment with OAuth secrets and a human approval. That is a future option only: publishing stays a dashboard action
today.

## 1. The version lives in four places

| Where | Field | Notes |
|---|---|---|
| `package.json` | `version` | the package version and the `npm pack` filename |
| `src/manifest.json` | `version` | the extension version Chrome shows as `BrowserZap v0.7.0`, and the version the store publishes |
| `bridge-server/constants.js` | `PROTOCOL_VERSION` | the wire protocol the bridge speaks |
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
npm version 0.7.1 --no-git-tag-version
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
3. `npm run build` — webpack, the side-panel CSS, and the in-place sync of `extension/` (for developers, the E2E
   harness and `npm run package:store`; it is not in the npm tarball);
4. the package check — `npm pack --dry-run` content assertions from `tests/release-package.test.mjs`, including the
   boundary assertion: **no path may start with `extension/`** and no `*.map` may ship.

It prints the version and protocol on success:

```
[release-check] PASS — 0.7.0 (protocol 4) is ready to tag: git tag -a v0.7.0 -m "BrowserZap 0.7.0"
```

The package contains **only** `bridge-server/`, `README.md`, `CHANGELOG.md`, `LICENSE` and
`THIRD_PARTY_NOTICES.md` (plus `package.json`). It never contains `extension/`, `pro/`, `tests/`, `docs/`, `src/`,
`scripts/`, `reports/`, `.commandcode/`, workflows, run reports, screenshots, logs, `.env` files, `*.pem` keys or
lockfiles. That allow-list is `package.json` → `files`, and the test fails if it widens.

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
:: browserzap-0.7.0.tgz
npm pack --dry-run --json          :: the exact file list: no extension/, no *.map
```

Install the tarball into a scratch folder before tagging; this catches a missing file that the allow-list test cannot:

```cmd
mkdir %TEMP%\bz-release && cd %TEMP%\bz-release
npm init -y
npm i <path>\browserzap-0.7.0.tgz
node node_modules\browserzap\bridge-server\index.js --help
node node_modules\browserzap\bridge-server\index.js --extension   :: exits 1 and prints the store link (the package has no extension)
node node_modules\browserzap\bridge-server\index.js --uninstall   :: removes a developer copy, if one exists
```

Run `setup` and `doctor` from that install with a sandbox config dir and `--no-registry` — never against the real
registry:

```cmd
node node_modules\browserzap\bridge-server\index.js setup --no-registry
node node_modules\browserzap\bridge-server\index.js doctor
```

`setup` must print the store link and no *Load unpacked* line; `doctor` must not crash on the extension check and must
name the store extension id. `--extension` and `--uninstall` respect the real profile; the automated tests run the same
commands against a sandbox home (`tests/install.test.mjs`), so nothing in your profile is touched by `npm test`.

**The store upload comes first.** Upload and submit the build from §3b, and tag only once the store shows that version
Published (§0). A release that changes nothing in `src/` may skip the store step, but it must not change the protocol.

```cmd
gh workflow run release.yml --ref main -f version=0.8.5 -f store_published=true
gh run watch
```

The Release run tags the commit it checked (the latest `main`, which is the commit the store zip was built from when
nothing was merged after it — compare the sha256 in the run summary with the store record). Nothing publishes on a
merge. Tags carry no attribution line — the tag message is the product and version.

---

## 3a. Publish to npm

The manual Release run (`release.yml`, `workflow_dispatch`) runs the checks, adds a **"Check the npm package boundary"** step (`npm pack
--dry-run --json` fails on any `extension/` path, any `*.map`, or a missing `bridge-server/index.js`), and then stops at
the protected **`npm-release`** environment until the owner approves it: Actions → the run → **Review deployments** →
`npm-release` → **Approve and deploy**. Then the publish job runs, and the website job after it.

The settings behind this (GitHub → Settings → Environments; checked 2026-12-27):

| Environment | Who approves | Runs from | Secrets |
|---|---|---|---|
| `npm-release` | @akash-yadav-dev only, administrators cannot skip it | `main` | none (npm Trusted Publishing) |
| `website` | nobody: it runs only after the approved npm job | `main` | `CLOUDFLARE_API_TOKEN` (Cloudflare Pages: Edit, nothing else), `CLOUDFLARE_ACCOUNT_ID` |

Check them before a release: `gh api repos/akash-yadav-dev/browserzap/environments --jq '.environments[] | {name, protection_rules}'`.
An approval is given by the person, in the browser; an agent never approves a run. If the website job fails, npm is
already out: fix it and re-run that job, or deploy by hand with `npm run deploy:site`.

Other settings that keep releases safe: `main` changes only through a pull request with the three `verify` checks and
the owner's review, `v*` tags cannot be moved or deleted, workflows may use GitHub's own actions only, a pull request
from outside waits for the owner before any workflow runs, and secret scanning with push protection is on.

Approve it in the GitHub UI once the store shows the version. By hand, from the tagged commit, in the owner's own
terminal (npm asks for the two-factor code there; Claude Code's shell cannot answer it):

```cmd
cd /d D:\projects\browserzap
npm run release:check
npm publish --dry-run          :: read the file list: no extension/, no .map, no pro/, no docs/
npm publish
```

Check it: `npm view browserzap version`, then in an empty folder `npm install -g browserzap` and `browserzap --help`.
The notes for each version are in `CHANGELOG.md`; paste them into the GitHub release.

**The Release run publishes by itself** only once npm Trusted Publishing is set up: npmjs.com → package `browserzap`
→ Settings → Trusted Publisher → GitHub Actions, repository `akash-yadav-dev/browserzap`, workflow `release.yml`.
Without it the workflow's publish step fails with `E404 Not Found - PUT https://registry.npmjs.org/browserzap` (an
unauthenticated publish, not a package problem) and the GitHub release is not created. Publish by hand as above, then
re-run the failed workflow (`gh run rerun <id>`): it skips the already-published version and creates the release with
the extension zip. This is what happened for 0.4.0. Since the repository is public (0.9.3), npm also signs each publish with provenance and refuses it with `E422` unless
`package.json` `repository.url` names this repository (`tests/release-package.test.mjs` checks it).
**Since 0.5.0 Trusted Publishing is set up and validated**: the
Release run publishes (`_npmUser` is GitHub Actions); the by-hand path above is only the fallback. Since 0.7.0 the
trusted publisher must accept the `npm-release` environment too — check that setting whenever the workflow changes.
Since 2026-11-05 the run is started by hand (`workflow_dispatch`), not by a tag push; npm's trusted-publisher check
looks at the repository, the workflow file name (`release.yml`) and the environment, not the trigger, so the file
name and the environment name must never change.

The registry has a new version within a minute; the npmjs.com package page and a local `npm view` can show the old
one for a few minutes longer (caches). Check with `npm view browserzap version --prefer-online`.

## 3b. Chrome Web Store package

`store-package.yml` builds `browserzap-extension-<version>.zip` and its `.sha256` on every push to `main` (and on
`workflow_dispatch`), as a workflow artifact named with the version and short commit; the job summary prints the
version, the commit, the zip size and the sha256. Build the same file locally with `npm run build && npm run
package:store` and compare the hash.

The zip is `extension/` **without the manifest `key`**: the store signs the extension itself and refuses an upload whose
manifest has one. The unpacked build keeps the key, which is what gives a developer's *Load unpacked* copy the stable
id `gienkaoaimdjmcjdejjanmbkpfakmkno`.

The store build therefore has **its own id**: **`bbnmhaonicbmljhbahimpgfafbjoijpe`** (assigned 2026-10-29), set in
`bridge-server/extension-id.js`. In production the native host only starts for that id. The unpacked id is accepted
only after `browserzap setup --dev`, which saves the choice in the config dir; a plain `setup` sets it back to
store-only (ADR-013).

**Every release that changes `src/`:** Upload the zip in the dashboard (Package → Upload new package) and submit for
review **before** the tag (§0). Store review applies to every update; the npm tag waits for it. The store build can lag
the npm package by a review cycle, which is why the bridge reports the connected extension's version and warns when it
is older instead of refusing the connection, and why the protocol is never bumped ahead of the store (§0).

## 4. Release notes: state the limitations

Every release note repeats the current limitations rather than implying universal support. The full list is
[`docs/SUPPORT_MATRIX.md`](SUPPORT_MATRIX.md); the ones that change what a user can expect:

- **Windows 10/11 and Google Chrome** are the supported configuration. Microsoft Edge and WSL work but are not claimed;
  macOS and Linux are tested in CI only. No Firefox, no remote operation.
- `chrome://` and Web Store pages are out of scope (`UNSUPPORTED_PAGE`).
- Clicks in a background tab are dispatched inside the page (`clickVia: "dom"`); sites that check `isTrusted` need the
  tab in front.
- Canvas, role-less custom widgets and cross-origin iframes need a person; open shadow roots work.
- Risk classification is heuristic; approvals exist for that reason and are never paywalled.
- Licensing is checked locally and can be removed by a determined user (accepted, ADR-006).

---

## 5. Upgrade an existing install

Chrome updates the extension from the Chrome Web Store by itself; nothing is copied for a user. The companion program
is the npm package:

```cmd
npm i -g browserzap@latest
browserzap setup            :: re-registers the helper for the new Node path and keeps your extension choice
```

An MCP client that starts an updated BrowserZap replaces a stale bridge by itself.

From a checkout (**developer path only**):

```cmd
git pull && npm ci && npm run build
node bridge-server/index.js --extension     :: syncs the developer copy Chrome loads, then reload the card
node bridge-server/index.js setup --dev     :: keeps that copy accepted by the helper
npm run bridge:restart                      :: replaces a bridge still running the old code
```

**A store build can lag the npm package by a review cycle.** Nothing breaks: `hello` carries the extension version,
`browser_status` shows it, and the result carries a notice when the extension is older than the bridge expects. The
bridge accepts the previous store build for one release (§0). Chrome updates on its own; a user who does not want to
wait opens `chrome://extensions` and presses **Update**.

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

A store install is removed in two places, because Chrome does not let a program unload an extension:

1. **Chrome:** `chrome://extensions` → BrowserZap → **Remove**.
2. **npm:** `npm uninstall -g browserzap` removes the companion program.
3. Before step 2, `browserzap uninstall --purge` also removes the config folder: pairing token, `workflows/`,
   `runs/`, `screenshots/`, `logs/` and the licence. **This cannot be undone** — copy the folder first if you may come
   back.

```cmd
node bridge-server/index.js --uninstall            :: the host registration, and a developer's extension copy
node bridge-server/index.js --uninstall --purge    :: also the config folder
```

- `--uninstall` removes the native messaging host registration (manifest, launcher and the HKCU value) and, if a
  developer left one, `<home>\BrowserZap\extension`, then prints every path it removed. Your data stays.
- `--uninstall --purge` also removes the config folder: pairing token, `workflows/`, `runs/`, `screenshots/`, `logs/`
  and the licence. **This cannot be undone.**
- Both are non-interactive, can be repeated, and refuse to delete anything that is not BrowserZap's: a drive root, a
  folder containing your home or working directory, or a folder holding no BrowserZap data (a wrong
  `BROWSERZAP_HOME`). Nothing outside BrowserZap's own folders is ever touched.
- Chrome keeps the extension it already loaded; the command cannot unload the store extension. Remove it in
  `chrome://extensions`.

---

## 7. Rollback to the previous release

Do this when a release breaks install, pairing, the tool contract or a workflow you rely on. Rolling back is safe with
respect to data: the config folder layout is version-independent, and a downgrade never deletes workflows, reports,
screenshots or the licence.

A rollback has two halves that move separately, and the npm half is the fast one.

**The npm half, at once:**

```cmd
npm i -g browserzap@<previous version>
browserzap setup            :: re-registers the helper; keeps your store/dev extension choice
```

**The store half, as a submission:** the dashboard can roll back to the previous package, but that is a new submission
Google reviews like any update, so store users keep the newer extension until it passes. Use the dashboard's rollback
to the previous package, or build the old zip from the previous tag and upload it:

```cmd
git worktree add ..\Browsio-rollback v<previous>
cd ..\Browsio-rollback
npm ci && npm run build && npm run package:store
```

That is why a rollback must never lower the protocol: a bridge that expects an older protocol than the extension on
users' machines refuses it with close code `4005` (`Version mismatch: this bridge speaks protocol N`).

**The stale bridge is the usual cause of a failed rollback.** Rebuilding changes the files, not the running process:
an updated bridge keeps serving the new protocol, and the rolled-back extension is refused. `npm run bridge:restart`
asks whatever listens on `127.0.0.1:<port>` for its protocol; a bridge that speaks another version is stopped **only if
it is a `node` process**, and the current one is started in that terminal. A current bridge is left alone, and anything
that is not a BrowserZap bridge is never touched (`--force` overrides, for a bridge that no longer answers). Keep the
terminal open. If the MCP client started the bridge, restart the client instead: it replaces an outdated bridge itself
and logs `bridge_outdated`, then `bridge_replaced`, to `<config dir>%LOCALAPPDATA%…\logs\bridge-<date>.log`.

For a developer copy, also sync the old build and reload the card:

```cmd
node bridge-server/index.js --extension       :: downgrades the copy Chrome loads ("Updating extension: X → Y")
node bridge-server/index.js setup --dev
npm run health
```

Three things a rollback does **not** do:

1. it does not unload or reinstall the extension for you — a store install follows the store, a developer copy needs
   the reload ↻ icon on its card;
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
