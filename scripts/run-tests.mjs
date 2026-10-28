/**
 * Run a test suite on every supported Node version.
 *
 *   node scripts/run-tests.mjs <dir> <suffix> [node --test flags…]
 *
 * Node 20's test runner does not expand glob patterns ("tests/**\/*.test.mjs"
 * is taken as a file name), so this lists the files itself and hands them to
 * `node --test` explicitly. The package supports node >= 20 (CI checks 20, 22
 * and 24).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [dir, suffix, ...flags] = process.argv.slice(2);
if (!dir || !suffix) {
  process.stderr.write('Usage: node scripts/run-tests.mjs <dir> <suffix> [node --test flags]\n');
  process.exit(2);
}

function collect(folder) {
  const out = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) out.push(...collect(full));
    else if (entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

const files = collect(dir).sort();
if (files.length === 0) {
  process.stderr.write(`No ${suffix} files under ${dir}\n`);
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...flags, ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
