#!/usr/bin/env node
/**
 * Cross-platform replacement for upstream's `rm -rf dist extension`.
 *
 * Upstream's package.json used `rm -rf` and `cp -r`, which do not exist on
 * Windows — `npm run build` failed there with "'rm' is not recognized".
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['dist', 'extension'].map((name) => path.join(root, name));

for (const target of targets) {
  if (!fs.existsSync(target)) continue;
  fs.rmSync(target, { recursive: true, force: true });
  process.stdout.write(`[clean] removed ${path.relative(root, target)}\n`);
}

process.stdout.write('[clean] done\n');
