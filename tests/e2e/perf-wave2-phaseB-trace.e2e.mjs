/**
 * Perf wave 2, Phase B (0.9.3), tracing ON: with BROWSERZAP_TRACE set (here to a throwaway file) the bridge asks the
 * extension for `msg.trace === true` and a timed result carries `timings.receivedAt`; the trace file gets one JSON line
 * per hop. The tracing-OFF half is in perf-wave2-phaseB.e2e.mjs (no receivedAt anywhere).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave2-phaseB-trace.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Own file because trace.js reads the variable when it loads: one process cannot be both on and off. Written by the
 * test layer from the contract, not by the implementer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

const TRACE_FILE = path.join(os.tmpdir(), `browserzap-phaseB-trace-${process.pid}.jsonl`);
fs.rmSync(TRACE_FILE, { force: true });
// Set before the stack starts: the harness requires the bridge in this process, and the MCP server child inherits it.
process.env.BROWSERZAP_TRACE = TRACE_FILE;

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
  fs.rmSync(TRACE_FILE, { force: true });
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, {});
    await fn(t);
  });
}

const traceRows = () => (fs.existsSync(TRACE_FILE) ? fs.readFileSync(TRACE_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

e2e('B-trace: with BROWSERZAP_TRACE set a timed result carries timings.receivedAt and the trace file has the hops of the call', async (t) => {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  try {
    await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
    assert.equal((await mcp.call('browser_navigate', { url: `${base}/bench2/click.html?pb=trace-on` })).ok, true);
    const before = Date.now();
    const click = await mcp.call('element_click', { target: { role: 'button', name: 'Add item' } });
    const after = Date.now();
    assert.equal(click.ok, true, click.summary);
    const tm = click.evidence.timings;
    assert.equal(typeof tm.total, 'number');
    assert.ok(Number.isInteger(tm.receivedAt), `receivedAt ${tm.receivedAt}`);
    assert.ok(tm.receivedAt >= before - 2000 && tm.receivedAt <= after + 2000, `receivedAt ${tm.receivedAt} is a wall-clock time inside the call (${before}..${after})`);

    const key = await mcp.call('browser_press_key', { key: 'Tab' });
    assert.equal(key.ok, true, key.summary);
    assert.ok(Number.isInteger(key.evidence?.timings?.receivedAt), JSON.stringify(key.evidence?.timings));

    // The hops of the click, in order, all stamped with ids and a time.
    await until(() => traceRows().some((r) => r.hop === 'exec.result'), { what: 'exec.result in the trace file' });
    const rows = traceRows();
    const hops = new Set(rows.map((r) => r.hop));
    t.diagnostic(`hops: ${[...hops].join(', ')}`);
    for (const hop of ['exec.start', 'exec.send', 'bridge.in', 'bridge.to_ext', 'bridge.from_ext', 'bridge.to_agent', 'exec.result']) {
      assert.ok(hops.has(hop), `hop ${hop} is traced`);
    }
    for (const row of rows) {
      assert.ok(Number.isFinite(row.t) && Number.isInteger(row.pid) && typeof row.hop === 'string', JSON.stringify(row));
    }
    const clickStart = rows.find((r) => r.hop === 'exec.start' && r.action === 'click');
    assert.ok(clickStart, 'the click was traced at the MCP server');
    const chain = rows.filter((r) => r.id === clickStart.id).sort((x, y) => x.t - y.t);
    const order = ['exec.start', 'exec.send', 'bridge.in', 'bridge.to_ext', 'bridge.from_ext', 'bridge.to_agent', 'exec.result'];
    const seen = chain.map((r) => r.hop).filter((h) => order.includes(h));
    assert.deepEqual(seen, order, `one call's hops in order: ${seen.join(' > ')}`);
    // The extension's stamp sits between the bridge handing it the call and the bridge hearing back.
    const toExt = chain.find((r) => r.hop === 'bridge.to_ext').t;
    const fromExt = chain.find((r) => r.hop === 'bridge.from_ext').t;
    assert.ok(tm.receivedAt >= toExt - 50 && tm.receivedAt <= fromExt + 50, `receivedAt ${tm.receivedAt} in ${toExt}..${fromExt}`);
  } finally {
    await mcp.stop();
  }
});

e2e('B-trace: a result that is not timed (list tabs) does not gain a timings.receivedAt', async () => {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  try {
    await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
    const tabs = await mcp.call('browser_list_tabs', {});
    assert.equal(tabs.ok, true);
    assert.equal(tabs.evidence?.timings?.receivedAt, undefined, JSON.stringify(tabs.evidence?.timings));
  } finally {
    await mcp.stop();
  }
});
