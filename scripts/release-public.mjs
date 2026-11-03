#!/usr/bin/env node
/**
 * The gate before a public release (docs/RELEASE_CHECKLIST.md). It checks what a script can — one version
 * everywhere, the tool count the website claims, the CHANGELOG and store listing for this version — then runs
 * `release:check` (verify, build, package boundary) and prints the steps only a person can do. It never tags,
 * uploads or publishes.
 *
 *   npm run release:public
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const problems = [];

const version = JSON.parse(read('package.json')).version;
const manifestVersion = JSON.parse(read('src/manifest.json')).version;
if (manifestVersion !== version) problems.push(`src/manifest.json is ${manifestVersion}, package.json is ${version}`);

const site = read('web/lib/site.ts');
const siteVersion = /version: '([^']+)'/.exec(site)?.[1];
if (siteVersion !== version) problems.push(`web/lib/site.ts says ${siteVersion}; set version: '${version}' (and released, releasedAt) for the release`);

const { MCP_TOOLS } = require(path.join(root, 'bridge-server', 'tools.js'));
const siteTools = Number(/tools: (\d+)/.exec(site)?.[1]);
if (siteTools !== MCP_TOOLS.length) problems.push(`web/lib/site.ts claims ${siteTools} tools; the MCP server offers ${MCP_TOOLS.length}`);

const changelog = read('CHANGELOG.md');
if (!new RegExp(`^## ${version.replace(/\./g, '\\.')}\\b`, 'm').test(changelog)) problems.push(`CHANGELOG.md has no "## ${version}" section`);

if (!/^\s*\|?\s*Extension version\s*\|/m.test(read('docs/store/NEXT.md')) && !read('docs/store/NEXT.md').includes(version)) {
  problems.push(`docs/store/NEXT.md does not mention ${version}`);
}

if (problems.length) {
  process.stderr.write(`\n[release-public] Not ready for ${version}:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
  process.exit(1);
}

process.stdout.write(`[release-public] ${version}: versions, tool count, CHANGELOG and store listing agree. Running release:check …\n`);
const check = spawnSync(process.execPath, [path.join(root, 'scripts', 'release-check.mjs')], { cwd: root, stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);

process.stdout.write(`
[release-public] Automatic checks passed. Still to do, in order (docs/RELEASE_CHECKLIST.md):
  1. npm run test:e2e and npm run test:e2e:real-timers on this commit (3 GB free memory or more).
  2. The production-like check: npm pack, npm i -g the tarball, plain "browserzap setup", the store-id build in a
     clean profile; panel before the bridge, extension reload, doctor without an agent, upgrade over the last release.
  3. Store screenshots if the panel or pages changed (scripts/store-screenshots.mjs).
  4. Upload the store-package.yml zip for this commit; record docs/store/${version}/LISTING.md; submit.
  5. After the store shows ${version} Published: tag v${version}, approve npm-release, deploy the website.
`);
