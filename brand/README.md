# Brand assets

`logo.svg` is the master BrowserZap mark: a blue browser window with a tab, a globe and a pointer. It fills its
64 × 64 box edge to edge, so it reads at the same size as other icons, and as a vector it stays sharp from a 16 px
favicon to a large hero. It is an SVG redraw of the original artwork (`public/logo.png`), built from two open-source
[Lucide](https://lucide.dev) icons (`globe`, `mouse-pointer-2`, ISC licence) inside the brand window shape.

| Token | Value | Use |
|---|---|---|
| Brand blue | `#4A6CF7` | The mark only (and its outline gap) |
| Link / accent, light | `#3F5FE8` | Links, focus rings, small live accents on light surfaces |
| Link / accent, dark | `#8EA2FF` | The same on dark surfaces |

Used by: the website (`site/public/logo.svg`, `favicon.svg`, header and footer), the extension side panel header
(`logo.svg` copied into the build). The Chrome toolbar PNGs in `icons/` can be rendered from this file.

Change the mark here only, then rebuild: `npm run build` (extension) and `npm run build:site` (website).
