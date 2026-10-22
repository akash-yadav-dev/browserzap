# Dependency and Licence Audit — BrowserZap

**Audit date:** 2026-10-16
**Subject:** upstream base `smankoo/open-browser-control` @ `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` (tag `v0.2.0`)
**Method:** `npm ci --ignore-scripts` into a clean clone, then a scripted scan of every installed `package.json` and `npm audit --json`. Raw outputs are reproducible with the commands in §6.

---

## 1. Dependency inventory

| Class | Count | Detail |
|---|---|---|
| **Runtime** (shipped/executed by users) | **1** | `ws` — WebSocket client/server |
| Dev / build-time | 8 direct + transitive | webpack toolchain, TypeScript, loaders |
| **Total packages installed** | **159** | including transitive dependencies |

Direct dependencies, verbatim from `package.json`:

```
dependencies:    ws ^8.18.0
devDependencies: @types/chrome ^0.1.38, copy-webpack-plugin ^14.0.0, css-loader ^7.1.2,
                 style-loader ^4.0.0, ts-loader ^9.5.1, typescript ^5.6.3,
                 webpack ^5.96.1, webpack-cli ^5.1.4
```

A one-runtime-dependency tree is a genuinely good starting position for a local-first tool: the audit surface is tiny and there is no heavyweight framework to own.

---

## 2. Licence summary (all 159 installed packages)

| Licence | Packages | Obligation if redistributed |
|---|---|---|
| MIT | 130 | Include the copyright + permission notice |
| ISC | 11 | Include the copyright + permission notice |
| BSD-3-Clause | 7 | Include notice; **no endorsement without permission** |
| BSD-2-Clause | 6 | Include notice |
| Apache-2.0 | 4 | Include `LICENSE` + `NOTICE`; **state modified files** |
| CC-BY-4.0 | 1 | Attribution required (data licence) |

**Copyleft / restricted licences found: NONE.** No GPL, AGPL, LGPL, SSPL, BSL/BUSL, Elastic, Commons Clause or non-commercial terms anywhere in the installed tree.

**Packages with no licence field: NONE.**

Non-MIT/ISC packages worth naming:

| Package | Licence | Class | Note |
|---|---|---|---|
| `typescript` 5.9.3 | Apache-2.0 | dev | build-time only |
| `@webassemblyjs/leb128`, `@xtuc/long` | Apache-2.0 | dev | webpack's WASM tooling |
| `baseline-browser-mapping` | Apache-2.0 | dev | browserslist data |
| `caniuse-lite` 1.0.30001781 | **CC-BY-4.0** | dev | browser-support data; attribution needed if ever redistributed |
| `terser`, `source-map`, `source-map-js`, `fast-uri`, `serialize-javascript`, `flat` | BSD-2/3 | dev | minification + source maps |

### What actually ships to users

Two separate artefacts, with different obligations:

1. **Extension bundle** (`dist/chrome`, then copied to `extension/`). Evidence from the build log: the emitted bundle consists of `./src/background/service-worker.ts + 4 modules`, `./src/sidepanel/sidepanel.ts` and `./src/content/content-script.ts` — **85.7 KiB of first-party source** plus the webpack runtime. **No third-party application code is bundled into the extension.** Only `LICENSE`-style obligations on webpack's own runtime (MIT) apply, and upstream's MIT notice must be preserved.
2. **Bridge server** (`bridge-server/*.js`) — plain JS executed on the user's machine, embedding only `ws`.

**Conclusion:** redistribution is straightforward and permissive. `THIRD_PARTY_NOTICES.md` + the upstream MIT notice are sufficient for the MVP; a generated attribution file should be added once the tree grows.

---

## 3. Security advisories (`npm audit`)

**Result: 11 vulnerabilities (2 moderate, 9 high), 0 critical.**

| Package | Severity | Type | Reaches users? |
|---|---|---|---|
| **`ws` 8.20.0** | **High** | runtime, direct | **YES — this is the bridge's socket layer** |
| `ts-loader` | High | dev, direct | no (build only) |
| `micromatch`, `braces` | High | dev, transitive (via ts-loader) | no |
| `nanoid` | High | dev, transitive | no |
| `fast-uri` | High | dev, transitive | no |
| `postcss`, `postcss-selector-parser` | High/Moderate | dev, transitive | no |
| `source-map-js` | High | dev, transitive | no |
| `browserslist`, `baseline-browser-mapping` | High/Moderate | dev, transitive | no |

### The one that matters

`ws` 8.20.0 falls inside the vulnerable range **8.0.0 – 8.20.1**, with two advisories:

- **GHSA-96hv-2xvq-fx4p** — *Memory exhaustion DoS from tiny fragments and data chunks* (CVSS 7.5)
- **GHSA-58qx-3vcg-4xpx** — *Uninitialized memory disclosure* (CVSS 4.4)

Upstream's `^8.18.0` range resolves, through the committed `package-lock.json`, to **8.20.0** — i.e. the shipped bridge runs a vulnerable socket layer. Latest is **8.22.0** and `npm audit` reports `fixAvailable: true`.

**Impact for BrowserZap:** the bridge is the component that terminates inbound WebSocket connections. A memory-exhaustion DoS in that layer is directly reachable and is exactly the kind of issue that must not survive into a release.

**Required action (Phase 1, blocking):** raise the pin to `ws@^8.22.0`, regenerate the lockfile, re-run `npm audit`, and add an automated `npm audit --audit-level=high` gate. Note this is a *version bump*, not an API change — `ws` 8.x is API-stable across this range, and the fix must still be proven by the Phase 0/1 smoke test before being claimed as working.

---

## 4. Transitive supply-chain notes

- The lockfile (`package-lock.json`) is committed, so `npm ci` is deterministic — good. Keep it that way; never let a fork silently float versions.
- `@webassemblyjs/*`, `@xtuc/*` arrive via webpack's WASM parser; they are not used by this project's output but are installed. No action beyond awareness.
- `caniuse-lite` updates frequently and carries a CC-BY-4.0 attribution obligation — dev-only, so it does not affect distributed artefacts.
- Upstream's `prepare` script runs a **full production build on every `npm install`**. Combined with the Unix-only scripts (§5 of the repository audit) this makes plain `npm install` fail on Windows. BrowserZap must drop or make conditional the `prepare` hook.

---

## 5. Licence policy for BrowserZap (proposed, must be approved)

1. Every dependency must declare an SPDX licence. No-licence packages are refused (upstream ecosystem has at least one such project — `kierandrewett/browser-control-mcp` has **no LICENSE file**, so it is all-rights-reserved and must never be vendored).
2. Denied licences: GPL-2.0/3.0, AGPL-3.0, LGPL (dynamic-linking debate is not worth the risk in a shipped extension), SSPL, BUSL, Elastic-2.0, Commons Clause, and anything "non-commercial".
3. Allowed after review: MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, CC0, Unlicense. Apache-2.0 requires recording modified files.
4. Runtime dependency additions need a written justification in the PR plus an `npm audit` result.
5. CI must run: `npm audit --audit-level=high` (fail), a licence scan (fail on denied licences), and a secret scan.

---

## 6. Commands used (reproducible)

```bash
git clone https://github.com/smankoo/open-browser-control.git
cd open-browser-control
npm ci --ignore-scripts --no-fund --no-audit
npm audit            # → 11 vulnerabilities (2 moderate, 9 high)
npm audit --json     # → per-package breakdown used in §3
node scripts/license-scan.mjs .   # → 159 packages, licence histogram in §2
```

The scanner walks `node_modules/**/package.json`, aggregates the `license` field, and flags copyleft/restricted terms. It is a build-time check, not shipped code.
