/**
 * Perf wave 2, Phase B (0.9.3): independent tests for bridge-server/trace.js.
 *
 * `trace(hop, id, extra)` appends `{t,pid,hop,id,...extra}` JSON lines to the file named by BROWSERZAP_TRACE and does
 * nothing when it is unset (no file, no throw, even for an unwritable path); the module exports { trace, enabled }.
 * trace.js reads the variable when it loads, so every case runs in a child process with its own environment.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TRACE_JS = path.resolve(import.meta.dirname, '..', 'bridge-server', 'trace.js');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-trace-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

/** Run a script in a child that loads trace.js with `env` (BROWSERZAP_TRACE removed unless given). */
function child(script, env = {}) {
  const clean = { ...process.env };
  delete clean.BROWSERZAP_TRACE;
  const result = spawnSync(process.execPath, ['-e', `const t = require(${JSON.stringify(TRACE_JS)});\n${script}`], {
    env: { ...clean, ...env }, encoding: 'utf8', windowsHide: true,
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('trace.js exports exactly { trace, enabled }', () => {
  const out = child('console.log(JSON.stringify({ keys: Object.keys(t).sort(), trace: typeof t.trace, enabled: t.enabled }))');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { keys: ['enabled', 'trace'], trace: 'function', enabled: false });
});

test('unset: trace() is a no-op: no file, no output, no throw, returns undefined', () => {
  const marker = path.join(sandbox, 'must-not-exist.jsonl');
  const out = child(`
    const r = [t.trace('a', '1'), t.trace('b', '2', { x: 1 }), t.trace(undefined, undefined, undefined), t.trace('c', null, null)];
    console.log(JSON.stringify({ enabled: t.enabled, r }));
  `, {});
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stderr, '');
  assert.deepEqual(JSON.parse(out.stdout), { enabled: false, r: [null, null, null, null] });
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readdirSync(sandbox), [], 'nothing was created in the sandbox either');
});

test('an empty BROWSERZAP_TRACE counts as unset', () => {
  const out = child('t.trace("a","1"); console.log(t.enabled)', { BROWSERZAP_TRACE: '' });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, 'false');
});

test('set: one JSON line per call with t (epoch ms), pid, hop, id and the extra fields', () => {
  const file = path.join(sandbox, 'one.jsonl');
  const before = Date.now();
  const out = child(`t.trace('exec.start', 'sess-1', { action: 'click' }); t.trace('bridge.in', 'sess-1'); console.log(process.pid + ' ' + t.enabled)`, { BROWSERZAP_TRACE: file });
  const after = Date.now();
  assert.equal(out.status, 0, out.stderr);
  const [pid, enabled] = out.stdout.split(' ');
  assert.equal(enabled, 'true');
  const rows = lines(file);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => [r.hop, r.id]), [['exec.start', 'sess-1'], ['bridge.in', 'sess-1']]);
  assert.equal(rows[0].action, 'click');
  assert.equal(rows[1].action, undefined);
  for (const row of rows) {
    assert.equal(row.pid, Number(pid));
    assert.ok(Number.isInteger(row.t) && row.t >= before - 1000 && row.t <= after + 1000, `t ${row.t} is an epoch ms near now`);
  }
  assert.ok(rows[1].t >= rows[0].t, 'stamps do not go backwards');
});

test('set: lines are appended, an existing file is kept, and several processes can share one file', () => {
  const file = path.join(sandbox, 'shared.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ t: 1, pid: 0, hop: 'old', id: 'x' })}\n`);
  for (const name of ['a', 'b']) {
    const out = child(`t.trace('hop-${name}', '${name}', { n: 1 })`, { BROWSERZAP_TRACE: file });
    assert.equal(out.status, 0, out.stderr);
  }
  const rows = lines(file);
  assert.deepEqual(rows.map((r) => r.hop), ['old', 'hop-a', 'hop-b']);
  assert.notEqual(rows[1].pid, rows[2].pid, 'each line carries its own process id');
});

test('set: a value that cannot be serialised or a huge extra does not throw', () => {
  const file = path.join(sandbox, 'odd.jsonl');
  const out = child(`
    const cyc = {}; cyc.self = cyc;
    t.trace('cyclic', '1', cyc);
    t.trace('big', '2', { blob: 'x'.repeat(200000) });
    t.trace('after', '3');
    console.log('ok');
  `, { BROWSERZAP_TRACE: file });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, 'ok');
  const rows = lines(file);
  assert.ok(rows.some((r) => r.hop === 'after'), 'later calls still write');
});

test('set but unwritable: enabled is true, trace() never throws and the process is unaffected', () => {
  const missing = path.join(sandbox, 'no-such-dir', 'deeper', 'trace.jsonl');
  const asDir = path.join(sandbox, 'a-directory');
  fs.mkdirSync(asDir);
  for (const target of [missing, asDir]) {
    const out = child(`
      t.trace('a', '1', { x: 1 }); t.trace('b', '2');
      console.log('alive ' + t.enabled);
    `, { BROWSERZAP_TRACE: target });
    assert.equal(out.status, 0, `${target}: ${out.stderr}`);
    assert.equal(out.stdout, 'alive true');
    assert.equal(out.stderr, '', 'and prints nothing');
  }
  assert.equal(fs.existsSync(path.join(sandbox, 'no-such-dir')), false, 'it does not create directories');
});
