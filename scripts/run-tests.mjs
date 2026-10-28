/**
 * Run one test suite: every file under <dir> whose name ends with <suffix>.
 *
 *   node scripts/run-tests.mjs <dir> <suffix> [node --test flags…]
 *
 * Lists the files itself and hands them to `node --test` explicitly, so the
 * suite does not depend on a Node version's glob support.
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
