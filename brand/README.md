# Brand assets

The BrowserZap mark: a browser window with a tab, a globe and a pointer, in the brand's black and white. It fills
its 64 × 64 box edge to edge, so it reads at the same size as other icons, and as a vector it stays sharp from a 16 px
favicon to a large hero. The globe and pointer are the [Lucide](https://lucide.dev) icons `globe` and
`mouse-pointer-2` (ISC licence) inside the brand window shape. It is a redraw of the original artwork
(`public/logo.png`).

All forms are generated from one shape definition in `scripts/build-brand.mjs` (`npm run build:brand`); never edit
the SVGs by hand.

| File | Looks | Use |
|---|---|---|
| `logo.svg` | black on light, white on dark (follows the viewer's colour scheme) | favicon, anywhere as an `<img>` |
| `logo-black.svg` | black window, white glyphs | print, light backgrounds, store listings |
| `logo-white.svg` | white window, black glyphs | dark backgrounds |
| `web/components/mark.tsx` | coloured by the site's theme tokens (follows its light/dark toggle) | website header and footer |
| `src/sidepanel/mark.tsx` | coloured by the extension's theme tokens (follows its Automatic / Light / Dark setting) | side panel and Settings header |
| `icons/icon16-dark.png`, `icons/icon32-dark.png` | the white mark | Chrome's toolbar button while the browser is dark |

| Token | Value | Use |
|---|---|---|
| Ink | `#0A0A0A` | The mark and primary buttons on light |
| Paper | `#FAFAFA` | The mark and primary buttons on dark |
| Accent, light / dark | `#3F5FE8` / `#8EA2FF` | Links, focus rings and small live accents only, never the mark |

Change the shape in `scripts/build-brand.mjs`, then run `npm run build:brand`, `npm run build` (extension) and
`npm run build:site` (website).
