/**
 * Run one test suite: every file under <dir> whose name ends with <suffix>.
 *
 *   node scripts/run-tests.mjs <dir> <suffix> [more suffixes…] [lane flags] [node --test flags…]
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
 *   --workers=<n|auto>  E2E lanes: run n files at once, each in its own process (docs/TESTING.md, "Parallel files").
 *                     Also BROWSERZAP_E2E_WORKERS; the flag wins. `auto` (the default) is 1 unless free memory covers
 *                     the reserve plus two measured per-file budgets (4.5 GB), then 2. Files in SERIAL
 *                     (scripts/e2e-lanes.mjs) always run alone, after the parallel part. 1 is the single process below.
 *
 * Every run writes a per-file/per-test timing summary to
 * artifacts/e2e-timings.json and reserves artifacts/e2e-failures/ for bundles.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COST_S, FAST, SERIAL } from './e2e-lanes.mjs';
import { ADMIT_FREE_BYTES, GB, chooseWorkers, mayStart, parseWorkers, planFiles } from './e2e-workers.mjs';

const argv = process.argv.slice(2);
const positional = [];
const nodeFlags = [];
let fast = false;
let e2eLimits = false;
let realTimers = false;
let rerunFailures = false;
let perFile = false;
let workersArg;

for (const arg of argv) {
  if (arg === '--fast') fast = true;
  else if (arg === '--e2e-limits') e2eLimits = true;
  else if (arg === '--real-timers') realTimers = true;
  else if (arg === '--rerun-failures') rerunFailures = true;
  else if (arg === '--per-file') perFile = true;
  else if (arg.startsWith('--workers=')) workersArg = arg.slice('--workers='.length);
  else if (arg.startsWith('--')) nodeFlags.push(arg);
  else positional.push(arg);
}

const [dir, suffix, ...moreSuffixes] = positional;
const suffixes = [suffix, ...moreSuffixes];
if (!dir || !suffix) {
  process.stderr.write('Usage: node scripts/run-tests.mjs <dir> <suffix> [more suffixes] [lane flags] [node --test flags]\n');
  process.exit(2);
}

function collect(folder) {
  const out = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) out.push(...collect(full));
    else if (suffixes.some((end) => entry.name.endsWith(end))) out.push(full);
  }
  return out;
}

const allFiles = collect(dir).sort();
const files = fast ? allFiles.filter((file) => FAST.has(path.basename(file))) : allFiles;
if (files.length === 0) {
  process.stderr.write(`No ${suffixes.join(" or ")} files under ${dir}${fast ? ' in the fast lane' : ''}\n`);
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

let requestedWorkers;
try {
  requestedWorkers = parseWorkers(workersArg ?? process.env.BROWSERZAP_E2E_WORKERS);
} catch (error) {
  process.stderr.write(`[e2e] ${error.message}\n`);
  process.exit(2);
}
// Side by side only for the E2E lanes (they need a build); the unit suite has its own --test-concurrency.
const isE2eLane = e2eLimits || realTimers;
const freeAtStart = os.freemem();
const chosen = isE2eLane
  ? chooseWorkers({ requested: requestedWorkers, freeBytes: freeAtStart, fileCount: files.length, cpus: os.cpus().length, e2eLimits })
  : { workers: 1, source: 'unit' };
const workers = rerunFailures ? 1 : chosen.workers; // the rerun state file is one file shared by every process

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
if (isE2eLane) {
  process.stdout.write(
    `[e2e] workers: ${workers} (${chosen.source === 'requested' ? 'asked for' : 'chosen from free memory'}; ` +
      `${(freeAtStart / GB).toFixed(1)} GB free, ${os.cpus().length} CPUs${rerunFailures && chosen.workers > 1 ? '; --rerun-failures keeps it at 1' : ''})\n`,
  );
}
const started = Date.now();
let result;
let merged = null;
if (workers > 1) {
  ({ result, merged } = await runWorkers(files, workers));
} else if (perFile) {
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


/**
 * Files side by side: `workers` files at a time, each in its own `node --test` process, the longest first, then the
 * SERIAL files alone. A file's whole output is printed in one piece when it ends (headed by its name, worker and
 * time), so lines of two files never interleave. A file is not started beside a running one while free memory is under
 * ADMIT_FREE_BYTES; it waits, and a lone file always starts (the old behaviour).
 */
async function runWorkers(list, count) {
  const plan = planFiles(list, { cost: COST_S, serial: SERIAL });
  const partsDir = path.join('artifacts', 'e2e-timings-parts');
  fs.rmSync(partsDir, { recursive: true, force: true });
  fs.mkdirSync(partsDir, { recursive: true });
  const outcomes = [];
  const summary = {
    generatedAt: new Date().toISOString(),
    limits: e2eLimits ? 'e2e' : 'production', // the same fields scripts/e2e-reporter.mjs writes for a one-process run
    files: [], tests: 0, failed: 0, totalMs: 0, cases: [],
  };
  const live = new Set();
  let running = 0;
  let interrupted = false;
  let nextWorkerId = 0;

  const killAll = () => {
    interrupted = true;
    for (const child of live) {
      if (process.platform === 'win32') {
        // /T takes Chromium and the helpers with the test process; a plain kill() leaves them (harness killTree).
        try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
      } else {
        try { child.kill('SIGTERM'); } catch { /* gone */ }
      }
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { killAll(); process.exit(130); });

  // Claims a slot: the check and `running += 1` happen in one synchronous step, so two workers starting together cannot
  // both see `running === 0` and skip the memory check.
  async function claimSlot() {
    let said = false;
    for (;;) {
      if (interrupted) return false;
      if (mayStart({ running, freeBytes: os.freemem() })) { running += 1; return true; }
      if (!said) {
        process.stdout.write(`[e2e] waiting for memory: ${(os.freemem() / GB).toFixed(1)} GB free, need ${(ADMIT_FREE_BYTES / GB).toFixed(1)} GB beside a running file\n`);
        said = true;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  // A file's output is held until it ends, so say every minute which files are still running (an idle-output timeout
  // in CI must not take a long file for a hung run).
  const heartbeat = setInterval(() => {
    if (live.size) process.stdout.write(`[e2e] still running: ${[...live].map((c) => `${c.bzFile} (${Math.round((Date.now() - c.bzStarted) / 1000)} s)`).join(', ')}\n`);
  }, 60_000);
  heartbeat.unref();

  function runFile(file, worker, index) {
    const timings = path.join(partsDir, `${index}-${path.basename(file)}.json`);
    const fileStarted = Date.now();
    process.stdout.write(`[e2e] start  ${path.basename(file)} (worker ${worker})\n`);
    return new Promise((resolve) => {
      const child = spawn(process.execPath, ['--test', ...nodeFlags, file], {
        env: { ...env, BROWSERZAP_E2E_TIMINGS: timings },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      child.bzFile = path.basename(file);
      child.bzStarted = fileStarted;
      live.add(child);
      const chunks = [];
      child.stdout.on('data', (chunk) => chunks.push(chunk));
      child.stderr.on('data', (chunk) => chunks.push(chunk));
      let finished = false;
      const finish = (status) => {
        // A failed spawn emits 'error' and then 'close': count the file once, or `running` goes negative.
        if (finished) return;
        finished = true;
        live.delete(child);
        running -= 1;
        const ms = Date.now() - fileStarted;
        let part = null;
        try { part = JSON.parse(fs.readFileSync(timings, 'utf8')); } catch { /* the process died before its reporter */ }
        const ok = status === 0 && part !== null && part.failed === 0;
        process.stdout.write(
          `\n[e2e] ${ok ? 'done  ' : 'FAILED'} ${path.basename(file)} (worker ${worker}, ${(ms / 1000).toFixed(1)} s)\n` +
            `${Buffer.concat(chunks).toString('utf8').replace(/\s+$/, '')}\n`,
        );
        if (part) {
          summary.files.push(...part.files);
          summary.tests += part.tests;
          summary.failed += part.failed;
          summary.totalMs += part.totalMs;
          summary.cases.push(...(part.cases ?? []));
        } else {
          summary.files.push({ file, tests: 0, failed: 1, ms });
          summary.failed += 1;
        }
        outcomes.push({ file, ok });
        resolve();
      };
      child.on('error', () => finish(1));
      child.on('close', (status) => finish(status));
    });
  }

  async function pull(queue, worker) {
    while (queue.length && !interrupted) {
      if (!(await claimSlot())) break;
      const file = queue.shift();
      if (!file) { running -= 1; break; }
      await runFile(file, worker, nextWorkerId++);
    }
  }

  const parallel = [...plan.parallel];
  await Promise.all(Array.from({ length: Math.min(count, parallel.length) || 1 }, (_, i) => pull(parallel, i + 1)));
  const alone = [...plan.serial];
  if (alone.length) {
    process.stdout.write(`\n[e2e] running alone (serial set, scripts/e2e-lanes.mjs): ${alone.map((f) => path.basename(f)).join(', ')}\n`);
    await pull(alone, 1);
  }

  clearInterval(heartbeat);
  summary.files.sort((a, b) => b.ms - a.ms);
  fs.writeFileSync(timingsPath, JSON.stringify(summary, null, 2));
  fs.rmSync(partsDir, { recursive: true, force: true });
  const failedFiles = outcomes.filter((o) => !o.ok).map((o) => o.file);
  if (failedFiles.length) {
    process.stdout.write(`\n[e2e] ${failedFiles.length} file(s) failed. Re-run each one alone before calling it a flake (a pass alone and a fail beside another file is a parallel-isolation bug):\n`);
    for (const file of failedFiles) {
      process.stdout.write(`  node scripts/run-tests.mjs ${dir} ${path.basename(file)} --test-concurrency=1 ${e2eLimits ? '--e2e-limits' : '--real-timers'}\n`);
    }
  }
  return { result: { status: failedFiles.length || interrupted ? 1 : 0 }, merged: summary };
}

process.exit(result.status ?? 1);
