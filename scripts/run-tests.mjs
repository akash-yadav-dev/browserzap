/**
 * Run one test suite: every file under <dir> whose name ends with <suffix>.
 *
 *   node scripts/run-tests.mjs <dir> <suffix> [lane flags] [node --test flags…]
 *
 * Lists the files itself and hands them to `node --test` explicitly, so the
 * suite does not depend on a Node version's glob support.
 *
 * Lane flags (see docs/TESTING.md):
 *   --fast            the before-a-commit subset (scripts/e2e-lanes.mjs)
 *   --e2e-limits      load extension-e2e/ and use the 2–3 s test timers
 *   --real-timers     load extension/ and use the production timers
 *   --rerun-failures  let node re-run failed tests and keep the state file
 *   --per-file        one `node --test` process per file, one after another: a busy or small machine runs the whole
 *                     suite without one long process holding every file's memory (0.9.1: the full run was stopped
 *                     for low memory twice, while every file passed on its own)
 *
 * Every run writes a per-file/per-test timing summary to
 * artifacts/e2e-timings.json and reserves artifacts/e2e-failures/ for bundles.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FAST } from './e2e-lanes.mjs';

const argv = process.argv.slice(2);
const positional = [];
const nodeFlags = [];
let fast = false;
let e2eLimits = false;
let realTimers = false;
let rerunFailures = false;
let perFile = false;

for (const arg of argv) {
  if (arg === '--fast') fast = true;
  else if (arg === '--e2e-limits') e2eLimits = true;
  else if (arg === '--real-timers') realTimers = true;
  else if (arg === '--rerun-failures') rerunFailures = true;
  else if (arg === '--per-file') perFile = true;
  else if (arg.startsWith('--')) nodeFlags.push(arg);
  else positional.push(arg);
}

const [dir, suffix] = positional;
if (!dir || !suffix) {
  process.stderr.write('Usage: node scripts/run-tests.mjs <dir> <suffix> [lane flags] [node --test flags]\n');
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

const allFiles = collect(dir).sort();
const files = fast ? allFiles.filter((file) => FAST.has(path.basename(file))) : allFiles;
if (files.length === 0) {
  process.stderr.write(`No ${suffix} files under ${dir}${fast ? ' in the fast lane' : ''}\n`);
  process.exit(1);
}

// A missing build must never look like a green run (the harness would skip
// every file). Say which build the lane needs.
const neededBuild = e2eLimits ? path.join('extension-e2e', 'manifest.json') : path.join('extension', 'manifest.json');
if ((e2eLimits || realTimers) && !fs.existsSync(neededBuild)) {
  process.stderr.write(
    `[e2e] ${e2eLimits ? 'extension-e2e/' : 'extension/'} is not built. ` +
      `Run "npm run ${e2eLimits ? 'build:e2e' : 'build'}" first.\n`,
  );
  process.exit(2);
}

const has = (prefix) => nodeFlags.some((flag) => flag === prefix || flag.startsWith(`${prefix}=`));
if (!has('--test-timeout')) nodeFlags.push(`--test-timeout=${realTimers ? 900_000 : 180_000}`);
if (!has('--test-reporter')) nodeFlags.push('--test-reporter=./scripts/e2e-reporter.mjs', '--test-reporter-destination=stdout');
if (rerunFailures && !has('--test-rerun-failures')) nodeFlags.push('--test-rerun-failures=artifacts/e2e-rerun.json');

const timingsPath = path.join('artifacts', 'e2e-timings.json');
fs.mkdirSync(path.dirname(timingsPath), { recursive: true });
fs.mkdirSync(path.join('artifacts', 'e2e-failures'), { recursive: true });
// Do not report the previous run's numbers if this one dies before its reporter.
fs.rmSync(timingsPath, { force: true });

const env = {
  ...process.env,
  BROWSERZAP_E2E_LIMITS: e2eLimits ? '1' : '0',
  BROWSERZAP_E2E_FAST: fast ? '1' : '0',
  BROWSERZAP_E2E_TIMINGS: timingsPath,
};

process.stdout.write(
  `[e2e] ${files.length} file(s), ${e2eLimits ? 'E2E limits (extension-e2e)' : 'production timers (extension)'}` +
    `${fast ? ', fast lane' : ''}\n`,
);
const started = Date.now();
let result;
let merged = null;
if (perFile) {
  // Each file in its own process; the timing summaries are merged so the report below reads the same.
  merged = { files: [], tests: 0, failed: 0, totalMs: 0 };
  let failedFiles = 0;
  for (const file of files) {
    process.stdout.write(`\n[e2e] ${path.basename(file)}\n`);
    fs.rmSync(timingsPath, { force: true });
    const one = spawnSync(process.execPath, ['--test', ...nodeFlags, file], { stdio: 'inherit', env });
    if (one.status !== 0) failedFiles += 1;
    try {
      const part = JSON.parse(fs.readFileSync(timingsPath, 'utf8'));
      merged.files.push(...part.files);
      merged.tests += part.tests;
      merged.failed += part.failed;
      merged.totalMs += part.totalMs;
    } catch {
      merged.files.push({ file, tests: 0, failed: 1, ms: 0 });
      merged.failed += 1;
    }
  }
  merged.files.sort((a, b) => b.ms - a.ms);
  fs.writeFileSync(timingsPath, JSON.stringify(merged, null, 2));
  result = { status: failedFiles ? 1 : 0 };
} else {
  result = spawnSync(process.execPath, ['--test', ...nodeFlags, ...files], { stdio: 'inherit', env });
}
const wallMs = Date.now() - started;

if (fs.existsSync(timingsPath)) {
  try {
    const summary = merged ?? JSON.parse(fs.readFileSync(timingsPath, 'utf8'));
    const rows = summary.files.map((file) => {
      const name = path.basename(file.file);
      return `  ${name.padEnd(28)} ${String(file.tests).padStart(3)} tests  ${String(file.failed).padStart(2)} failed  ${(file.ms / 1000).toFixed(1)} s`;
    });
    process.stdout.write(`\n[e2e] per-file durations (slowest first):\n${rows.join('\n')}\n`);
    process.stdout.write(
      `[e2e] ${summary.tests} test(s), ${summary.failed} failed, ` +
        `${(summary.totalMs / 1000).toFixed(1)} s summed over files (overlaps when files run concurrently), ` +
        `${(wallMs / 1000).toFixed(1)} s wall\n` +
        `[e2e] timing summary: ${timingsPath}\n`,
    );
  } catch (error) {
    process.stderr.write(`[e2e] could not read ${timingsPath}: ${error.message}\n`);
  }
}

process.exit(result.status ?? 1);
