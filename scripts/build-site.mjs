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
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
  '<meta property="og:image" content="https://browserzap.com/og.png">',
  '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">',
  '<meta property="og:site_name" content="BrowserZap">',
  '<meta name="twitter:card" content="summary_large_image">',
  '<meta name="theme-color" content="#fafafa" media="(prefers-color-scheme: light)">',
  '<meta name="theme-color" content="#0d0d0d" media="(prefers-color-scheme: dark)">',
].join('\n');

const SITE = 'https://browserzap.com';
/** Last change of a page: its newest git commit, or today for uncommitted work. */
function lastmod(file) {
  try {
    const date = execFileSync('git', ['log', '-1', '--format=%cs', '--', path.join(src, file)], { cwd: root, encoding: 'utf8' }).trim();
    if (date) return date;
  } catch { /* not a git checkout */ }
  return new Date().toISOString().slice(0, 10);
}

let pages = 0;
const sitemap = [];
for (const file of fs.readdirSync(src).filter((f) => f.endsWith('.html'))) {
  let html = fs.readFileSync(path.join(src, file), 'utf8');
  // Every public page is in the sitemap at its canonical URL; 404 and noindex pages are not.
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (canonical && !/<meta name="robots" content="[^"]*noindex/.test(html)) {
    if (!canonical.startsWith(SITE)) throw new Error(`${file}: canonical ${canonical} is not on ${SITE}`);
    sitemap.push({ loc: canonical, lastmod: lastmod(file), priority: canonical === `${SITE}/` ? '1.0' : '0.7' });
  }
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
sitemap.sort((a, b) => b.priority.localeCompare(a.priority) || a.loc.localeCompare(b.loc));
fs.writeFileSync(path.join(out, 'sitemap.xml'), [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...sitemap.map((u) => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod><priority>${u.priority}</priority></url>`),
  '</urlset>',
  '',
].join('\n'));
// The brand mark (brand/logo.svg) is the logo and the favicon.
for (const name of ['logo.svg', 'favicon.svg']) fs.copyFileSync(path.join(root, 'brand', 'logo.svg'), path.join(out, name));

process.stdout.write(`[site] ${pages} pages (${sitemap.length} in sitemap.xml), ${Math.round(css.length / 1024)} KB CSS → ${path.relative(root, out)}\n`);
