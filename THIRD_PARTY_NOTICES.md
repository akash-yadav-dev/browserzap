# Third-Party Notices — BrowserZap

BrowserZap is licensed under AGPL-3.0-only (see `LICENSE`). Parts of it are derived from, or include, the third-party
works below, which remain under their own licences. This file must be shipped with every distribution of BrowserZap
(extension bundle, bridge server, and local packages).

---

## Open Browser Control (upstream base)

BrowserZap is based on **Open Browser Control** by Sumeet Singh Mankoo ("smankoo").

- Repository: https://github.com/smankoo/open-browser-control
- Pinned commit: `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` (tag `v0.2.0`, 2026-04-19)
- Licence: MIT

```text
MIT License

Copyright (c) 2026 smankoo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

**Note:** the MIT licence covers the source code. It does not grant rights to the
"Open Browser Control" name, logo or Chrome Web Store listing. BrowserZap is an independent
derivative and must not be presented as an official upstream release.

### Files derived from upstream

Review and update this list whenever upstream code is merged or rebased:

| Area | Upstream origin | BrowserZap treatment |
|---|---|---|
| `bridge-server/server.js` | verbatim | modified (loopback bind + authentication) |
| `bridge-server/mcp-server.js` | verbatim | modified (tool surface, envelope, `execute_js` removed) |
| `bridge-server/index.js`, `agent-adapter.js`, `example-agent.js` | verbatim | pending |
| `src/**` (extension: manifest, actions, background, bridge, content, sidepanel) | verbatim | modified (permissions, policy layer) |
| `icons/*` | upstream artwork | **replace or drop before any public release** (name/trade-dress) |
| `README.md`, `PRIVACY.md` | upstream text | rewritten for BrowserZap |

---

## Runtime and build dependencies

BrowserZap's dependency tree was audited on 2026-10-16 — see
`docs/DEPENDENCY_AND_LICENSE_AUDIT.md`. Summary of the 159 installed packages:

| Licence | Count | Packages requiring action |
|---|---|---|
| MIT | 130 | include notice |
| ISC | 11 | include notice |
| BSD-3-Clause | 7 | include notice, no endorsement |
| BSD-2-Clause | 6 | include notice |
| Apache-2.0 | 4 | include `LICENSE` + `NOTICE`, state modified files |
| CC-BY-4.0 | 1 | attribution required (`caniuse-lite`, build-time only) |

No copyleft, source-available-restricted or non-commercial licences are present in the tree.

### Shipped runtime dependency

| Package | Licence | Purpose |
|---|---|---|
| `ws` | MIT | WebSocket transport for the local bridge |
| `preact` | MIT | Side-panel UI, bundled into the extension's `sidepanel.js` (Copyright (c) 2015-present Jason Miller) |
| `lucide-preact` | ISC | Side-panel icons, bundled into `sidepanel.js`; the page cursor draws Lucide's `mouse-pointer-2` path (Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT); all other copyright (c) for Lucide are held by Lucide Contributors 2022) |

### Build-time only (not redistributed)

`webpack`, `webpack-cli`, `ts-loader`, `typescript`,
`copy-webpack-plugin`, `@types/chrome` and their transitive dependencies — including all
packages listed above as Apache-2.0, BSD and CC-BY-4.0.

The extension bundle emitted by webpack contains first-party source, the webpack runtime and,
since 0.7.0, `preact` in the side panel's `sidepanel.js` (MIT; listed above).

---

## Assets

| Asset | Origin | Licence / status |
|---|---|---|
| `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` | BrowserZap's own mark, rendered from `brand/logo-black.svg` by `npm run build:brand` | BrowserZap (proprietary). The upstream artwork they replace was removed on 2026-10-23. |
| `brand/logo.svg` (website logo and favicon, side-panel header) | BrowserZap's own mark; the globe and pointer are the [Lucide](https://lucide.dev) icons `globe` and `mouse-pointer-2` | Lucide: ISC licence, Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT); all other copyright (c) for Lucide are held by Lucide Contributors 2022. Permission to use, copy, modify and distribute with or without fee is granted, provided the copyright notice and permission notice appear in all copies. |
| Inter and Newsreader fonts (website; Inter also in the side panel) | `@fontsource-variable/inter`; Newsreader is committed in `web/public/fonts/`, copied from `@fontsource-variable/newsreader` | SIL Open Font License 1.1 |

Resolved 2026-10-23: BrowserZap ships its own icon set; no upstream branding remains.

---

## Attribution for any project we study but do not fork

These were evaluated during Phase 0 and are **not** dependencies. Listed so the decision
record is auditable:

| Project | Licence | Position |
|---|---|---|
| Browser MCP (`BrowserMCP/mcp`) | Apache-2.0 | reference only; upstream README states it **cannot be built standalone** (monorepo-internal utils/types), so it is not forkable in practice |
| `eyalzh/browser-control-mcp` | MIT | Firefox-focused; reference only |
| `kierandrewett/browser-control-mcp` | **none** | all rights reserved — must never be copied or vendored |
| Stagehand | MIT | optional Pro adapter, gated on the same-session spike (ADR-004) |
| Playwright MCP | Apache-2.0 | test tooling candidate |
| Chrome DevTools MCP | Apache-2.0 | reference; ships telemetry by default, which contradicts our privacy stance |
| browser-use | MIT | Python runtime; reference only |
