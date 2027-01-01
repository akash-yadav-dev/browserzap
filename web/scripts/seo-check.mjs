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
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(root, '..');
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
    if (/\.(png|svg|jpg|jpeg|webp|ico|woff2?|js|css|xml|txt|md|webmanifest|mp4|vtt)$/.test(target)) {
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

// Product ↔ site consistency checks (docs/RELEASE_CHECKLIST.md §2)
const pkgPath = path.join(repoRoot, 'package.json');
const manifestPath = path.join(repoRoot, 'src', 'manifest.json');
const toolsPath = path.join(repoRoot, 'bridge-server', 'tools.js');
const siteLibPath = path.join(root, 'lib', 'site.ts');
const readmePath = path.join(repoRoot, 'README.md');

if (fs.existsSync(pkgPath) && fs.existsSync(siteLibPath)) {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const pkgVersion = pkg.version;
  // The public site stays on the store release during the two internal trials.
  const internal = ['0.9.4', '0.9.5'].includes(pkgVersion);
  if (internal && pkg.private !== true) problems.push('Internal packages must be marked private');
  const expectedSiteVersion = internal ? '0.9.3' : pkgVersion;
  const siteLib = fs.readFileSync(siteLibPath, 'utf8');
  const siteVersion = /version:\s*'([^']+)'/.exec(siteLib)?.[1];
  if (siteVersion !== expectedSiteVersion) problems.push(`version mismatch: web/lib/site.ts has ${siteVersion}, expected ${expectedSiteVersion}`);
  if (fs.existsSync(manifestPath)) {
    const manifestVersion = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version;
    if (manifestVersion !== pkgVersion) problems.push(`version mismatch: src/manifest.json has ${manifestVersion}, package.json has ${pkgVersion}`);
  }
  if (fs.existsSync(toolsPath)) {
    const { MCP_TOOLS } = require(toolsPath);
    const siteTools = Number(/tools:\s*(\d+)/.exec(siteLib)?.[1]);
    if (siteTools !== MCP_TOOLS.length) problems.push(`tool count mismatch: web/lib/site.ts has ${siteTools}, bridge-server/tools.js has ${MCP_TOOLS.length}`);
    const toolsHtmlPath = path.join(out, 'docs', 'tools.html');
    if (fs.existsSync(toolsHtmlPath)) {
      const toolsHtml = fs.readFileSync(toolsHtmlPath, 'utf8');
      for (const tool of MCP_TOOLS) {
        if (!toolsHtml.includes(`<code>${tool.name}</code>`)) {
          problems.push(`/docs/tools is missing tool ${tool.name}`);
        }
      }
    }
  }
}

const RETIRED_SITE_CLAIMS = [
  ['You approve every file', 'file_upload defaults to allow since 0.8.5 (Settings → Permissions)'],
  ['only after you approve that exact file', 'file_upload defaults to allow since 0.8.5 (Settings → Permissions)'],
  ['attaches a file only after you approve', 'file_upload defaults to allow since 0.8.5 (Settings → Permissions)'],
  ['only after you approve it', 'file_upload defaults to allow since 0.8.5 (Settings → Permissions)'],
  ['with per-file approval', 'file_upload defaults to allow since 0.8.5 (use "optional per-file approval")'],
  ['then reload the extension', 'pre-0.7 unpacked install wording; Chrome updates the store extension automatically'],
  ['In a tab that is not in front, clicks are made inside the page', 'background-tab clicks have been trusted CDP since 0.8.5'],
  ['real-browser tests on every change', 'E2E runs before release, not on every CI PR'],
  ['runs on both on every change', 'macOS CI runs manually before release, not on every PR'],
  ['A tab you are looking at, or drag out of the group, is never touched', 'tabs in the BrowserZap group close at session end since 0.6.1; shared or ungrouped tabs stay'],
  ['A tab you are looking at or typing in is never closed', 'tabs in the BrowserZap group close at session end since 0.6.1; shared or ungrouped tabs stay'],
];

const checkTargets = [
  ...files.map((file) => ({ label: toUrl(file), text: fs.readFileSync(file, 'utf8') })),
  ...['llms.txt', 'llms-full.txt', 'pricing.md']
    .map((rel) => path.join(out, rel))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ label: `/${path.basename(file)}`, text: fs.readFileSync(file, 'utf8') })),
];

for (const target of checkTargets) {
  if (target.label === '/docs/changelog') continue;
  for (const [phrase, reason] of RETIRED_SITE_CLAIMS) {
    if (target.text.includes(phrase)) problems.push(`${target.label}: retired claim "${phrase}" (${reason})`);
  }
}

const profilesHtmlPath = path.join(out, 'docs', 'profiles.html');
if (fs.existsSync(profilesHtmlPath) && fs.readFileSync(profilesHtmlPath, 'utf8').includes('same folder')) {
  problems.push('/docs/profiles: retired pre-0.7 wording "same folder"');
}

if (fs.existsSync(readmePath)) {
  const readme = fs.readFileSync(readmePath, 'utf8');
  for (const [phrase, reason] of [
    ['macOS and Linux are not supported yet', 'macOS and Linux are supported since 0.8.6'],
    ['up to 10 saved workflows', 'saved workflows are unlimited since 0.8.0'],
    ['after a minute idle', 'DEBUGGER_IDLE_MS is 5 minutes since 0.7.0'],
  ]) {
    if (readme.includes(phrase)) problems.push(`README.md: retired claim "${phrase}" (${reason})`);
  }
}

console.log(`pages: ${pages.length} · sitemap URLs: ${fs.existsSync(sitemapPath) ? [...fs.readFileSync(sitemapPath, 'utf8').matchAll(/<loc>/g)].length : 0} · pages with JSON-LD: ${pages.filter((page) => page.jsonLd > 0).length}`);
if (problems.length) {
  console.error(`\nSEO problems (${problems.length}):\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  process.exit(1);
}
console.log('SEO check passed.');
