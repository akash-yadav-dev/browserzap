/**
 * The parallel E2E runner's rules (phase 4c): how many files run at once, which run alone, and in what order.
 *
 * The numbers are measured (scripts/e2e-workers.mjs): one ordinary file takes 1.0-1.2 GB of free memory at its peak.
 * A small machine must stay at one worker (a past full run was stopped twice for low memory), and a stale entry in
 * the lane tables must not hide a renamed file.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COST_S, SERIAL } from '../scripts/e2e-lanes.mjs';
import {
  ADMIT_FREE_BYTES, AUTO_MAX_WORKERS, GB, MIN_AUTO_CPUS, RESERVE_BYTES, WORKER_BUDGET_BYTES,
  chooseWorkers, mayStart, parseWorkers, planFiles,
} from '../scripts/e2e-workers.mjs';

test('parseWorkers: a whole number, "auto" or nothing; anything else is refused', () => {
  assert.equal(parseWorkers(undefined), undefined);
  assert.equal(parseWorkers(''), undefined);
  assert.equal(parseWorkers('auto'), 'auto');
  assert.equal(parseWorkers('2'), 2);
  assert.equal(parseWorkers(' 3 '), 3);
  for (const bad of ['0', '-1', '1.5', 'two', '2x']) assert.throws(() => parseWorkers(bad), /workers must be/, bad);
});

test('chooseWorkers: auto stays at 1 until the reserve plus two budgets are free, and never passes the cap', () => {
  const at = (freeGb, extra = {}) => chooseWorkers({ requested: 'auto', freeBytes: freeGb * GB, ...extra }).workers;
  assert.equal(at(0.5), 1, 'less free memory than the reserve still gives one worker (the run itself decides to wait)');
  assert.equal(at(2.5), 1, 'this machine at the start of 4c: 2.5 GB free');
  const twoNeed = (RESERVE_BYTES + 2 * WORKER_BUDGET_BYTES) / GB;
  assert.equal(at(twoNeed - 0.01), 1);
  assert.equal(at(twoNeed), 2);
  assert.equal(at(64), AUTO_MAX_WORKERS, 'plenty of memory: the cap, not the machine, sets the count');
  assert.equal(at(64, { fileCount: 1 }), 1, 'one file needs one worker');
  // Absolute numbers, so a changed budget, reserve or cap fails here and is a decision, not a drift.
  assert.equal(at(4.49), 1, '4.49 GB free is below 1.5 GB reserve + 2 x 1.5 GB');
  assert.equal(at(4.5), 2);
  assert.equal(at(64), 2, 'the automatic choice is capped at the two workers the suite was shown stable at');
});

test('chooseWorkers: auto stays at 1 on a machine with few CPUs and on the production-timer lane', () => {
  const at = (extra) => chooseWorkers({ requested: 'auto', freeBytes: 64 * GB, ...extra }).workers;
  assert.equal(MIN_AUTO_CPUS, 8);
  assert.equal(at({ cpus: 7 }), 1, 'timing-bound files were only measured in parallel on 12 CPUs');
  assert.equal(at({ cpus: 8 }), 2);
  assert.equal(at({ cpus: 12, e2eLimits: false }), 1, 'production timers were never run two files at a time');
  assert.equal(chooseWorkers({ requested: 2, freeBytes: 64 * GB, cpus: 2, e2eLimits: false }).workers, 2, 'an explicit count still wins');
});

test('chooseWorkers: an explicit count wins over free memory but not over the number of files', () => {
  assert.deepEqual(chooseWorkers({ requested: 3, freeBytes: 1 * GB, fileCount: 33 }), { workers: 3, source: 'requested' });
  assert.equal(chooseWorkers({ requested: 4, freeBytes: 64 * GB, fileCount: 2 }).workers, 2);
  assert.equal(chooseWorkers({ requested: 1, freeBytes: 64 * GB }).workers, 1);
});

test('mayStart: a lone file always starts, a second one only with room', () => {
  assert.equal(mayStart({ running: 0, freeBytes: 0 }), true);
  assert.equal(mayStart({ running: 1, freeBytes: ADMIT_FREE_BYTES - 1 }), false);
  assert.equal(mayStart({ running: 1, freeBytes: ADMIT_FREE_BYTES }), true);
  assert.equal(ADMIT_FREE_BYTES, 3 * GB, 'a second file needs its own 1.5 GB budget above the 1.5 GB reserve');
  assert.equal(mayStart({ running: 1, freeBytes: 2.99 * GB }), false);
});

test('planFiles: serial files are split off, each part slowest first, unknown files count as average', () => {
  const files = ['d/a.e2e.mjs', 'd/b.e2e.mjs', 'd/c.e2e.mjs', 'd/new.e2e.mjs', 'd/alone.e2e.mjs'];
  const cost = { 'a.e2e.mjs': 10, 'b.e2e.mjs': 100, 'c.e2e.mjs': 40, 'alone.e2e.mjs': 5 };
  const plan = planFiles(files, { cost, serial: new Set(['alone.e2e.mjs']) });
  assert.deepEqual(plan.serial, ['d/alone.e2e.mjs']);
  // the average of the known costs is 38.75: new.e2e.mjs lands between c (40) and a (10)
  assert.deepEqual(plan.parallel, ['d/b.e2e.mjs', 'd/c.e2e.mjs', 'd/new.e2e.mjs', 'd/a.e2e.mjs']);
  assert.equal(plan.parallel.length + plan.serial.length, files.length, 'no file is dropped or duplicated');
});

test('the lane tables name real E2E files (a renamed file must not silently lose its place)', () => {
  const real = new Set(fs.readdirSync(path.join(import.meta.dirname, 'e2e')).filter((n) => n.endsWith('.e2e.mjs')));
  for (const name of SERIAL) assert.ok(real.has(name), `SERIAL names ${name}, which is not a file under tests/e2e`);
  for (const name of Object.keys(COST_S)) assert.ok(real.has(name), `COST_S names ${name}, which is not a file under tests/e2e`);
  for (const name of real) assert.ok(name in COST_S, `${name} has no entry in COST_S (scripts/e2e-lanes.mjs)`);
});
