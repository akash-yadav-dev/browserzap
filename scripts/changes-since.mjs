#!/usr/bin/env node
/**
 * Every commit since the last public release, grouped by the part of the product it touched, as Markdown: the
 * starting point for the CHANGELOG entry, the website changelog and the store listing (docs/RELEASE_CHECKLIST.md §1).
 *
 *   npm run release:changes              since the newest v* tag
 *   npm run release:changes -- v0.7.0    since a given tag
 */

import { spawnSync } from 'node:child_process';

const git = (...args) => {
  const out = spawnSync('git', args, { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr.trim() || `git ${args.join(' ')} failed`);
  return out.stdout.trim();
};

const since = process.argv[2] ?? git('describe', '--tags', '--abbrev=0', '--match', 'v*');

const AREAS = [
  ['Extension (page, panel, worker)', /^src\//],
  ['Companion (bridge, MCP server, CLI)', /^bridge-server\//],
  ['Website', /^web\//],
  ['Store listing', /^docs\/store\//],
  ['Tests', /^(tests|fixtures)\//],
  ['Docs', /^(docs|README|CHANGELOG|AGENTS)/],
  ['Tooling', /^(scripts|\.github|package)/],
];

const commits = git('log', '--no-merges', '--format=%h%x09%s', `${since}..HEAD`).split('\n').filter(Boolean);
const groups = new Map(AREAS.map(([name]) => [name, []]));
groups.set('Other', []);

for (const line of commits) {
  const [hash, subject] = line.split('\t');
  const files = git('show', '--name-only', '--format=', hash).split('\n').filter(Boolean);
  const area = AREAS.find(([, re]) => files.some((f) => re.test(f)))?.[0] ?? 'Other';
  groups.get(area).push(`- ${subject} (${hash})`);
}

process.stdout.write(`# Changes since ${since} (${commits.length} commits)\n`);
for (const [name, items] of groups) {
  if (items.length) process.stdout.write(`\n## ${name}\n\n${items.join('\n')}\n`);
}
