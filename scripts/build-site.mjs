#!/usr/bin/env node
/**
 * Build browserzap.com: site/src → site/dist (served by Cloudflare Pages).
 *
 *   npm run build:site
 *   npm run deploy:site      (wrangler pages deploy; needs `npx wrangler login` once)
 *
 * Plain HTML pages share one header and footer (<!-- @header -->, <!-- @footer -->)
 * and one stylesheet, compiled from site/src/site.css by Tailwind at build time
 * and named by its content hash so it can be cached forever. No CDN, no
 * runtime scripts. site/public is copied as is (_headers, _redirects, robots…).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'site', 'src');
const pub = path.join(root, 'site', 'public');
const out = path.join(root, 'site', 'dist');
const cli = path.join(root, 'node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'assets'), { recursive: true });

const cssTmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bz-site-')), 'site.css');
execFileSync(process.execPath, [cli, '-i', path.join(src, 'site.css'), '-o', cssTmp, '--minify'], { stdio: 'pipe' });
const css = fs.readFileSync(cssTmp);
const cssName = `site.${crypto.createHash('sha256').update(css).digest('hex').slice(0, 10)}.css`;
fs.writeFileSync(path.join(out, 'assets', cssName), css);

const partial = (name) => fs.readFileSync(path.join(src, 'partials', `${name}.html`), 'utf8').trim();
// Self-hosted variable fonts (no font CDN): copied from the @fontsource packages.
const fonts = [
  ['@fontsource-variable/newsreader', 'newsreader-latin-wght-normal.woff2'],
  ['@fontsource-variable/inter', 'inter-latin-wght-normal.woff2'],
];
fs.mkdirSync(path.join(out, 'fonts'), { recursive: true });
for (const [pkg, file] of fonts) fs.copyFileSync(path.join(root, 'node_modules', pkg, 'files', file), path.join(out, 'fonts', file));

const head = [
  // Applies a saved light/dark choice before the first paint (no flash).
  '<script src="/theme.js"></script>',
  ...fonts.map(([, file]) => `<link rel="preload" href="/fonts/${file}" as="font" type="font/woff2" crossorigin>`),
  `<link rel="stylesheet" href="/assets/${cssName}">`,
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
  '<meta name="theme-color" content="#fafafa" media="(prefers-color-scheme: light)">',
  '<meta name="theme-color" content="#0d0d0d" media="(prefers-color-scheme: dark)">',
].join('\n');

let pages = 0;
for (const file of fs.readdirSync(src).filter((f) => f.endsWith('.html'))) {
  let html = fs.readFileSync(path.join(src, file), 'utf8');
  for (const marker of ['@head', '@header', '@footer']) {
    if (!html.includes(`<!-- ${marker} -->`)) throw new Error(`${file}: missing <!-- ${marker} -->`);
  }
  html = html
    .replace('<!-- @head -->', head)
    .replace('<!-- @header -->', partial('header'))
    .replace('<!-- @footer -->', partial('footer'))
    .replaceAll('<!-- @mark -->', partial('mark'));
  fs.writeFileSync(path.join(out, file), html);
  pages++;
}
fs.cpSync(pub, out, { recursive: true });
// The brand mark (brand/logo.svg) is the logo and the favicon.
for (const name of ['logo.svg', 'favicon.svg']) fs.copyFileSync(path.join(root, 'brand', 'logo.svg'), path.join(out, name));

process.stdout.write(`[site] ${pages} pages, ${Math.round(css.length / 1024)} KB CSS → ${path.relative(root, out)}\n`);
