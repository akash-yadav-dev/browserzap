/**
 * Post-build SEO check for the exported site.
 *
 *   npm --prefix web run build
 *   npm --prefix web run seo:check
 *
 * Fails (exit 1) on a missing canonical, a duplicate or overlong title or
 * description, a page with no single H1, broken internal links, a sitemap that
 * does not match the pages, JSON-LD that does not parse, or a missing
 * agent-readable file.
 */

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'out');
const problems = [];

if (!fs.existsSync(out)) {
  console.error('No web/out folder. Run `npm --prefix web run build` first.');
  process.exit(1);
}

const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.html')) files.push(full);
  }
}
walk(out);

const toUrl = (file) => {
  const rel = path.relative(out, file).replace(/\\/g, '/');
  return rel === 'index.html' ? '/' : `/${rel.replace(/\.html$/, '')}`;
};
const toFile = (urlPath) => {
  const clean = urlPath.split('#')[0].split('?')[0];
  if (clean === '/' || clean === '') return path.join(out, 'index.html');
  return path.join(out, `${clean.replace(/^\//, '')}.html`);
};

const titles = new Map();
const descriptions = new Map();
const pages = [];

for (const file of files) {
  const html = fs.readFileSync(file, 'utf8');
  const url = toUrl(file);
  if (url === '/404') continue;

  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const description = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || '';
  const h1s = (html.match(/<h1[\s>]/g) || []).length;
  const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  for (const block of jsonLd) {
    try {
      JSON.parse(block);
    } catch (error) {
      problems.push(`${url}: JSON-LD does not parse (${error.message})`);
    }
  }

  pages.push({ url, title, description, canonical, h1s, jsonLd: jsonLd.length });
  if (!title) problems.push(`${url}: missing title`);
  if (title.length > 65) problems.push(`${url}: title ${title.length} chars`);
  if (!description) problems.push(`${url}: missing description`);
  if (description.length > 165) problems.push(`${url}: description ${description.length} chars`);
  if (h1s !== 1) problems.push(`${url}: ${h1s} h1 elements`);
  if (!canonical) problems.push(`${url}: missing canonical`);
  if (canonical && canonical !== `https://browserzap.com${url === '/' ? '' : url}`) {
    problems.push(`${url}: canonical is ${canonical}`);
  }

  titles.set(title, [...(titles.get(title) || []), url]);
  descriptions.set(description, [...(descriptions.get(description) || []), url]);

  for (const match of html.matchAll(/href="(\/[^"]*)"/g)) {
    const href = match[1];
    if (href.startsWith('/_next/') || href.startsWith('//')) continue;
    const target = href.split('#')[0].split('?')[0];
    if (!target) continue;
    if (/\.(png|svg|jpg|jpeg|webp|ico|woff2?|js|css|xml|txt|md)$/.test(target)) {
      if (!fs.existsSync(path.join(out, target.replace(/^\//, '')))) problems.push(`${url}: broken asset ${target}`);
      continue;
    }
    if (!fs.existsSync(toFile(target))) problems.push(`${url}: broken link ${target}`);
  }
}

for (const [title, urls] of titles) if (urls.length > 1) problems.push(`duplicate title (${urls.join(', ')}): ${title}`);
for (const [, urls] of descriptions) if (urls.length > 1) problems.push(`duplicate description: ${urls.join(', ')}`);

// Sitemap ↔ pages
const sitemapPath = path.join(out, 'sitemap.xml');
if (!fs.existsSync(sitemapPath)) problems.push('sitemap.xml is missing');
else {
  const sitemap = fs.readFileSync(sitemapPath, 'utf8');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const sitemapPaths = locs.map((url) => url.replace('https://browserzap.com', '') || '/');
  const pageUrls = pages.map((page) => page.url);
  for (const url of sitemapPaths) if (!pageUrls.includes(url)) problems.push(`sitemap URL has no page: ${url}`);
  for (const url of pageUrls) if (!sitemapPaths.includes(url)) problems.push(`page missing from sitemap: ${url}`);
  if (!sitemap.includes('<lastmod>')) problems.push('sitemap has no lastmod');
}

// Agent-readable files
for (const file of ['llms.txt', 'llms-full.txt', 'pricing.md', 'robots.txt', '.well-known/security.txt']) {
  if (!fs.existsSync(path.join(out, file))) problems.push(`missing agent-readable file: ${file}`);
}
const llmsPath = path.join(out, 'llms.txt');
if (fs.existsSync(llmsPath)) {
  const llms = fs.readFileSync(llmsPath, 'utf8');
  for (const required of ['/pricing.md', '/compare', '/llms-full.txt', '/docs']) {
    if (!llms.includes(required)) problems.push(`llms.txt does not link ${required}`);
  }
}
const robotsPath = path.join(out, 'robots.txt');
if (fs.existsSync(robotsPath)) {
  const robots = fs.readFileSync(robotsPath, 'utf8');
  for (const required of ['Sitemap: https://browserzap.com/sitemap.xml', 'GPTBot', 'ClaudeBot', 'PerplexityBot']) {
    if (!robots.includes(required)) problems.push(`robots.txt is missing ${required}`);
  }
}

console.log(`pages: ${pages.length} · sitemap URLs: ${fs.existsSync(sitemapPath) ? [...fs.readFileSync(sitemapPath, 'utf8').matchAll(/<loc>/g)].length : 0} · pages with JSON-LD: ${pages.filter((page) => page.jsonLd > 0).length}`);
if (problems.length) {
  console.error(`\nSEO problems (${problems.length}):\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  process.exit(1);
}
console.log('SEO check passed.');
