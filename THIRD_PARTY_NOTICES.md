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
| `icons/*` | upstream artwork | replaced by BrowserZap's own icons on 2026-10-23 (see Assets) |
| `README.md`, `PRIVACY.md` | upstream text | rewritten for BrowserZap |

---

## Runtime and build dependencies

`npm run license:scan` lists the licences of the installed tree and fails on a denied one; the policy is in
`docs/DEPENDENCY_AND_LICENSE_AUDIT.md` §5. On 2026-12-23 (Windows) it found 125 packages: MIT 99, BSD-3-Clause 7,
MPL-2.0 5, Apache-2.0 5, ISC 5, and one each of OFL-1.1, 0BSD, CC-BY-4.0 and BSD-2-Clause.

No GPL, source-available or non-commercial licence is present. The MPL-2.0 packages (`lightningcss`,
`@resvg/resvg-js`, `axe-core`) are build and test tools and are not redistributed.

### Shipped to users

The extension carries the full licence text of everything bundled into it in `licenses/`. The build copies those files
from the installed packages (`BUNDLED_PACKAGES` in `webpack.config.js`).

| Component | Licence | Where it ships |
|---|---|---|
| `ws` | MIT | WebSocket transport of the local bridge; npm installs it beside BrowserZap with its own `LICENSE` |
| `preact` | MIT | Side-panel and settings UI, bundled into the extension (Copyright (c) 2015-present Jason Miller) |
| `lucide-preact` | ISC, some icons MIT | Side-panel icons, bundled into `sidepanel.js`; the page cursor draws Lucide's `mouse-pointer-2` path (Copyright (c) 2026 Lucide Icons and Contributors; icons from Feather: Copyright (c) 2013-present Cole Bemis) |
| Tailwind CSS | MIT | Base styles in the generated `sidepanel.css` (Copyright (c) Tailwind Labs, Inc.) |
| webpack runtime | MIT | Module loader code webpack can add to the bundles (Copyright JS Foundation and other contributors) |
| Inter font | OFL-1.1 | `fonts/` in the extension (Copyright 2016 The Inter Project Authors) |

### Build-time only (not redistributed)

`webpack-cli`, `ts-loader`, `typescript`, `copy-webpack-plugin`, `@types/chrome` and their transitive dependencies,
including all packages counted above as Apache-2.0, BSD, MPL-2.0 and CC-BY-4.0.

---

## Assets

| Asset | Origin | Licence / status |
|---|---|---|
| `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` | BrowserZap's own mark, rendered from `brand/logo-black.svg` by `npm run build:brand` | BrowserZap, AGPL-3.0-only. The upstream artwork they replace was removed on 2026-10-23. |
| `brand/logo.svg` (website logo and favicon, side-panel header) | BrowserZap's own mark; the globe and pointer are the [Lucide](https://lucide.dev) icons `globe` and `mouse-pointer-2` | Lucide: ISC licence, Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT); all other copyright (c) for Lucide are held by Lucide Contributors 2022. Permission to use, copy, modify and distribute with or without fee is granted, provided the copyright notice and permission notice appear in all copies. |
| Inter and Newsreader fonts (website; Inter also in the side panel) | `@fontsource-variable/inter`; Newsreader is committed in `web/public/fonts/`, copied from `@fontsource-variable/newsreader` | SIL Open Font License 1.1; full text in `web/public/fonts/OFL.txt` and in the extension's `licenses/` |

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
| Stagehand | MIT | reference only (ADR-004) |
| Playwright MCP | Apache-2.0 | test tooling candidate |
| Chrome DevTools MCP | Apache-2.0 | reference; ships telemetry by default, which contradicts our privacy stance |
| browser-use | MIT | Python runtime; reference only |
