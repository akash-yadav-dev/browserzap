/**
 * How many E2E files may run at once, and in what order (phase 4c).
 *
 * One file's stack is Chromium (a browser, a GPU process, a renderer and the extension's worker per open tab), the
 * bridge, the MCP server, the fixture server and the test process. Measured on the 12-CPU, 15.7 GB development machine
 * with the system's own free-memory counter (docs/TESTING.md, "Parallel files"): an ordinary file takes 1.0-1.2 GB of
 * free memory at its peak (pointer 1.06, stress 1.13), and many-tabs (50 open tabs, 66 Chromium processes) 1.6 GB.
 * The numbers below are those peaks rounded up; they are budgets, not guesses at an average.
 *
 * Pure functions only, so the rule is unit-tested (tests/e2e-runner.test.mjs); the runner supplies free memory.
 */

export const GB = 2 ** 30;

/** Free memory one running file may take: the measured ordinary peak (about 1.2 GB) with headroom. */
export const WORKER_BUDGET_BYTES = 1.5 * GB;

/** Free memory always left for everything else on the machine (browser, editor, the OS). Below this no run starts. */
export const RESERVE_BYTES = 1.5 * GB;

/** The automatic choice never goes past this: two is the count the suite was shown stable at. */
export const AUTO_MAX_WORKERS = 2;

/** A file is started beside a running one only when its own budget fits above the reserve; otherwise it waits. */
export const ADMIT_FREE_BYTES = RESERVE_BYTES + WORKER_BUDGET_BYTES;

/**
 * `auto` picks more than one worker only on a machine with at least this many logical CPUs: the two-worker runs were
 * measured on 12, and several files assert timing bounds (request-holds, hit-guard, press-unseen) that CPU starvation
 * breaks. An explicit count still wins.
 */
export const MIN_AUTO_CPUS = 8;

/**
 * Parse BROWSERZAP_E2E_WORKERS / --workers=<n|auto>. `undefined` means "not asked"; anything else that is not a whole
 * number of at least 1 or `auto` is an error the runner reports.
 */
export function parseWorkers(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim().toLowerCase();
  if (text === 'auto') return 'auto';
  if (/^\d+$/.test(text) && Number(text) >= 1) return Number(text);
  throw new Error(`workers must be a whole number of at least 1, or "auto" (got "${value}")`);
}

/**
 * The worker count for this run.
 *
 * - an explicit number wins (capped at the file count: an idle worker helps nobody);
 * - `auto` (and the default) is floor((free - reserve) / budget), at least 1, at most AUTO_MAX_WORKERS. A machine with
 *   less than reserve + 2 budgets free (4.5 GB) therefore stays at 1 worker, which is the previous behaviour.
 * - `auto` also stays at 1 below MIN_AUTO_CPUS, and on the production-timer lane (`e2eLimits: false`), which was never
 *   measured in parallel.
 */
export function chooseWorkers({ requested, freeBytes, fileCount = Infinity, cpus = Infinity, e2eLimits = true }) {
  if (typeof requested === 'number') {
    return { workers: Math.max(1, Math.min(requested, fileCount)), source: 'requested' };
  }
  if (!e2eLimits) return { workers: 1, source: 'auto', reason: 'production timers run one file at a time' };
  if (cpus < MIN_AUTO_CPUS) return { workers: 1, source: 'auto', reason: `fewer than ${MIN_AUTO_CPUS} CPUs` };
  const fit = Math.floor((freeBytes - RESERVE_BYTES) / WORKER_BUDGET_BYTES);
  const workers = Math.max(1, Math.min(fit, AUTO_MAX_WORKERS, fileCount));
  return { workers, source: 'auto', fit };
}

/**
 * Split files into the part that may run side by side and the part that must run alone, each slowest first (the next
 * free worker takes the longest remaining file, so the run ends close to when the last long file does).
 * `cost` is seconds per file name from the earlier runs; a file it does not know is assumed to be average.
 */
export function planFiles(files, { cost = {}, serial = new Set(), basename = (f) => f.split(/[\\/]/).pop() } = {}) {
  const known = Object.values(cost);
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 60;
  const weight = (file) => cost[basename(file)] ?? fallback;
  const slowestFirst = (a, b) => weight(b) - weight(a) || String(a).localeCompare(String(b));
  return {
    parallel: files.filter((f) => !serial.has(basename(f))).sort(slowestFirst),
    serial: files.filter((f) => serial.has(basename(f))).sort(slowestFirst),
  };
}

/** Whether another file may start now: always when nothing runs (a lone file is the old behaviour), else with room. */
export function mayStart({ running, freeBytes }) {
  return running === 0 || freeBytes >= ADMIT_FREE_BYTES;
}
