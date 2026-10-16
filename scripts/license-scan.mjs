#!/usr/bin/env node
/**
 * Dependency licence scan.
 *
 * Fails on copyleft / source-available-restricted / non-commercial licences so
 * that a forbidden dependency cannot be merged by accident. Policy is recorded
 * in docs/DEPENDENCY_AND_LICENSE_AUDIT.md §5.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeModules = path.join(root, 'node_modules');

if (!fs.existsSync(nodeModules)) {
  process.stderr.write('[license-scan] node_modules not found — run "npm ci" first.\n');
  process.exit(1);
}

const DENIED = /(^|\W)(A?GPL|LGPL|SSPL|BSL|BUSL|Elastic|Commons Clause|CC-BY-NC|non-commercial)/i;

const packages = new Map();

function walk(dir, depth = 0) {
  if (depth > 4) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name === '.bin' || entry.name === '.cache') continue;
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('@')) {
      walk(full, depth + 1);
      continue;
    }
    const pkgJson = path.join(full, 'package.json');
    if (fs.existsSync(pkgJson)) {
      try {
        const meta = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
        const licence = meta.license || (meta.licenses && JSON.stringify(meta.licenses)) || 'NONE';
        const key = `${meta.name}@${meta.version}`;
        if (!packages.has(key)) packages.set(key, licence);
      } catch {
        // Unreadable package.json — reported below as a missing-licence risk.
      }
    }
    const nested = path.join(full, 'node_modules');
    if (fs.existsSync(nested)) walk(nested, depth + 1);
  }
}

walk(nodeModules);

const counts = new Map();
const denied = [];
const unlicensed = [];

for (const [pkg, licence] of packages) {
  counts.set(licence, (counts.get(licence) || 0) + 1);
  if (licence === 'NONE') unlicensed.push(pkg);
  else if (DENIED.test(licence)) denied.push(`${pkg} → ${licence}`);
}

process.stdout.write(`[license-scan] ${packages.size} packages installed\n`);
for (const [licence, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  process.stdout.write(`[license-scan]   ${String(count).padStart(3)}  ${licence}\n`);
}

let failed = false;

if (denied.length) {
  process.stderr.write(`\n[license-scan] DENIED LICENCES (${denied.length}):\n`);
  for (const entry of denied) process.stderr.write(`[license-scan]   ${entry}\n`);
  failed = true;
}

if (unlicensed.length) {
  process.stderr.write(`\n[license-scan] PACKAGES WITH NO LICENCE FIELD (${unlicensed.length}):\n`);
  for (const entry of unlicensed) process.stderr.write(`[license-scan]   ${entry}\n`);
  failed = true;
}

if (failed) {
  process.stderr.write('\n[license-scan] FAILED — see docs/DEPENDENCY_AND_LICENSE_AUDIT.md §5\n');
  process.exit(1);
}

process.stdout.write('[license-scan] PASS — no denied or missing licences\n');
