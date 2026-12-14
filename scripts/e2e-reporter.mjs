/**
 * Node test reporter for the suites: the ordinary `spec` output on stdout, plus
 * a machine-readable summary at `BROWSERZAP_E2E_TIMINGS` (per-test and
 * per-file durations, pass/fail). `scripts/run-tests.mjs` prints the table and
 * keeps the file for before/after comparisons.
 *
 * Usage (from run-tests.mjs):
 *   node --test --test-reporter=./scripts/e2e-reporter.mjs \
 *        --test-reporter-destination=stdout <files>
 */

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spec } from 'node:test/reporters';

const OUTPUT = process.env.BROWSERZAP_E2E_TIMINGS || path.join('artifacts', 'e2e-timings.json');

export default async function* (source) {
  const tests = [];
  const files = new Map();

  async function* collect() {
    for await (const event of source) {
      const data = event.data ?? {};
      if (!data.file) {
        yield event;
        continue;
      }
      const details = data.details ?? {};
      const file = path.resolve(data.file).replace(/\\/g, '/');
      const ms = details.duration_ms ?? 0;
      const base = path.basename(file);
      const isFile = data.nesting === 0 && (data.name === base || String(data.name).replace(/\\/g, '/').endsWith(base));
      const entry = files.get(file) ?? { file, ms: 0, fileMs: 0, tests: 0, failed: 0 };

      if (event.type === 'test:complete' && isFile) {
        // The file's own duration includes stack boot, pairing and teardown.
        entry.fileMs = ms;
      } else if (event.type === 'test:pass' || event.type === 'test:fail') {
        if (isFile) {
          entry.fileMs = Math.max(entry.fileMs, ms);
        } else if (details.type === 'test') {
          tests.push({ file, name: data.name, ok: event.type === 'test:pass', ms, skip: Boolean(data.skip), todo: Boolean(data.todo) });
          entry.tests += 1;
          entry.ms += ms;
          // A `todo` test records a known bug and is expected to fail; it is not a failure of the run.
          if (event.type === 'test:fail' && !data.todo) entry.failed += 1;
        }
      }
      files.set(file, entry);
      yield event;
    }
  }

  for await (const chunk of Readable.from(collect()).compose(spec)) yield chunk;

  const rows = [...files.values()].map((entry) => ({ ...entry, ms: entry.fileMs || entry.ms }));
  const summary = {
    generatedAt: new Date().toISOString(),
    limits: process.env.BROWSERZAP_E2E_LIMITS === '1' ? 'e2e' : 'production',
    totalMs: rows.reduce((sum, file) => sum + file.ms, 0),
    tests: tests.reduce((n, t) => n + (t.skip ? 0 : 1), 0),
    failed: tests.filter((t) => !t.ok && !t.skip && !t.todo).length,
    files: rows.sort((a, b) => b.ms - a.ms),
    cases: tests,
  };
  fs.mkdirSync(path.dirname(path.resolve(OUTPUT)), { recursive: true });
  fs.writeFileSync(OUTPUT, `${JSON.stringify(summary, null, 2)}\n`);
}
