#!/usr/bin/env node
/**
 * Generate the BrowserZap mark from one shape definition (brand/README.md):
 *
 *   brand/logo.svg        black on light, white on dark (follows the viewer's colour scheme)
 *   brand/logo-black.svg  black window, white globe and pointer
 *   brand/logo-white.svg  white window, black globe and pointer
 *   site/src/partials/mark.html  the same mark inline, coloured by the site's theme tokens
 *   icons/icon{16,32,48,128}.png  Chrome toolbar and Web Store icons (black mark)
 *   site/public/apple-touch-icon.png  iOS home-screen icon
 *
 *   npm run build:brand
 *
 * The globe and pointer are the Lucide icons `globe` and `mouse-pointer-2`
 * (ISC licence, THIRD_PARTY_NOTICES.md), placed inside the brand window.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const INK = '#0A0A0A';
const PAPER = '#FAFAFA';

/** The mark's geometry, in a 64 × 64 box it fills edge to edge. `w` = window colour, `g` = glyph colour. */
function shapes({ w, g, wAttr = 'fill', classes = null }) {
  const cls = (name) => (classes ? ` class="${classes[name]}"` : '');
  const paint = (kind, colour) => (classes ? '' : ` ${kind}="${colour}"`);
  return [
    // browser window with a tab
    `<path${cls('window')}${paint(wAttr, w)} d="M2 12a8 8 0 0 1 8-8h14.6a5 5 0 0 1 3.9 1.9L32 10h22a8 8 0 0 1 8 8v34a8 8 0 0 1-8 8H10a8 8 0 0 1-8-8Z"/>`,
    // three dots in the tab
    `<g${cls('glyphFill')}${paint('fill', g)}><circle cx="9.5" cy="10.5" r="2"/><circle cx="15.5" cy="10.5" r="2"/><circle cx="21.5" cy="10.5" r="2"/></g>`,
    // Lucide "globe", with two latitude lines
    `<g${cls('glyphStroke')} transform="translate(13 19.5) scale(1.3)" fill="none"${paint('stroke', g)} stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M3.4 8h17.2M3.4 16h17.2"/></g>`,
    // Lucide "mouse-pointer-2": smaller, well inside the window, cut out of the globe by a window-coloured outline
    `<path${cls('pointer')} transform="translate(33 33.5) scale(0.9)"${paint('fill', g)}${classes ? '' : ` stroke="${w}"`} stroke-width="3" stroke-linejoin="round" paint-order="stroke" d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/>`,
  ].join('\n  ');
}

const svg = (body, extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="BrowserZap">${extra}\n  ${body}\n</svg>\n`;

const files = {
  'brand/logo-black.svg': svg(shapes({ w: INK, g: PAPER })),
  'brand/logo-white.svg': svg(shapes({ w: PAPER, g: INK })),
  // Follows the viewer's colour scheme (favicon, extension side panel, anywhere used as an <img>).
  'brand/logo.svg': svg(
    shapes({ classes: { window: 'w', glyphFill: 'g', glyphStroke: 'gs', pointer: 'p' } }),
    `\n  <style>.w{fill:${INK}}.g{fill:${PAPER}}.gs{stroke:${PAPER}}.p{fill:${PAPER};stroke:${INK}}` +
    `@media (prefers-color-scheme:dark){.w{fill:${PAPER}}.g{fill:${INK}}.gs{stroke:${INK}}.p{fill:${INK};stroke:${PAPER}}}</style>`,
  ),
  // Inline in the website header and footer: coloured by the site's own theme (incl. its light/dark toggle).
  'site/src/partials/mark.html': `<svg viewBox="0 0 64 64" aria-hidden="true" class="size-8 shrink-0">\n  ${
    shapes({ classes: { window: 'fill-fg', glyphFill: 'fill-canvas', glyphStroke: 'stroke-canvas', pointer: 'fill-canvas stroke-fg' } })
  }\n</svg>\n`,
};

for (const [rel, body] of Object.entries(files)) {
  fs.writeFileSync(path.join(root, rel), body);
  process.stdout.write(`[brand] ${rel}\n`);
}

// ─── Raster icons, rendered from the same mark (resvg) ───────────────────────

const { Resvg } = createRequire(import.meta.url)('@resvg/resvg-js');

function png(svgText, size, background) {
  return new Resvg(svgText, { fitTo: { mode: 'width', value: size }, background }).render().asPng();
}

// Chrome toolbar and Web Store icons: the black mark, full bleed, transparent background.
for (const size of [16, 32, 48, 128]) {
  const rel = `icons/icon${size}.png`;
  fs.writeFileSync(path.join(root, rel), png(files['brand/logo-black.svg'], size));
  process.stdout.write(`[brand] ${rel}\n`);
}

// iOS home-screen icon: opaque, with breathing room (iOS adds its own rounded mask).
const padded = files['brand/logo-black.svg'].replace('viewBox="0 0 64 64"', 'viewBox="-10 -10 84 84"');
fs.writeFileSync(path.join(root, 'site/public/apple-touch-icon.png'), png(padded, 180, PAPER));
process.stdout.write('[brand] site/public/apple-touch-icon.png\n');

// Social share image (Open Graph / X), 1200 × 630: the mark, the name and the promise.
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${PAPER}"/>
  <g transform="translate(96 150) scale(2.6)">${shapes({ w: INK, g: PAPER })}</g>
  <text x="96" y="400" font-family="Georgia, 'Times New Roman', serif" font-size="78" fill="${INK}" letter-spacing="-2">BrowserZap</text>
  <text x="96" y="470" font-family="Segoe UI, Arial, sans-serif" font-size="34" fill="#525252">Your AI agent, in the Chrome you already use.</text>
  <text x="96" y="522" font-family="Segoe UI, Arial, sans-serif" font-size="26" fill="#737373">Exact clicks · your approval for anything risky · local-first · any MCP agent</text>
</svg>`;
fs.writeFileSync(path.join(root, 'site/public/og.png'), new Resvg(og, { fitTo: { mode: 'original' }, font: { loadSystemFonts: true } }).render().asPng());
process.stdout.write('[brand] site/public/og.png\n');
