/**
 * Perf wave 1, fix round 5: independent E2E tests for artifacts/perf-wave1/FIXES-5.md (F1 click waits for the requests
 * it started; F2/F6 `timings.prepare` / `timings.extension`; F7 close-all on the current build).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave1-fix5.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, not by the implementer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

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

async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

e2e('F1: an SPA click with no expect returns with the panel its lazy script draws, and reports timings.requests', async (t) => {
  const mcp = await connect();
  try {
    for (let run = 1; run <= 3; run++) {
      await go(mcp, `bench2/spa.html?fix5=spa${run}`);
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load details' } });
      assert.equal(r.ok, true, r.summary);
      const tm = r.evidence.timings ?? {};
      t.diagnostic(`run ${run}: ${JSON.stringify(tm)}`);
      const page = await mcp.call('page_inspect', { includeText: true, maxElements: 5 });
      assert.match(page.snapshot?.text ?? '', /Order details/, `run ${run}: the panel is drawn when the click returns`);
      assert.equal(typeof tm.requests, 'number', 'the hold is reported');
      assert.ok(tm.requests > 0 && tm.requests <= 1250, `requests ${tm.requests} within the 1.2 s follow budget`);
      assert.ok(tm.requests <= tm.observe, 'requests is part of observe');
      assert.equal(tm.follow, undefined, 'a GET-only click still runs no navigation follow');
      // F2/F6 instrumentation on an acting result.
      assert.equal(typeof tm.prepare, 'number');
      assert.equal(typeof tm.extension, 'number');
      assert.ok(tm.prepare <= tm.extension && tm.total <= tm.extension, JSON.stringify(tm));
    }
  } finally {
    await mcp.stop();
  }
});

e2e('F1: a click whose request takes 3 s is held at most about 1.2 s, then returns ok', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'fix5/slow-click.html?fix5=slow');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load slowly' } });
    const ms = Date.now() - started;
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    // The hold is capped at LIMITS.NAVIGATION_FOLLOW_MS (1,200 ms) and the cap is checked after each page read, so a busy
    // machine can overshoot it by one read: 1,484 ms (and 1,985 ms in total) failed a full run (wave 2, A1). The bounds
    // here only have to tell "held about 1.2 s" from "waited for the whole 3 s request".
    assert.ok(r.evidence.timings?.requests <= 2000, `held ${r.evidence.timings?.requests} ms`);
    assert.ok(ms < 3000, `returned after ${ms} ms, before the 3 s request ended`);
    assert.deepEqual(await stack.pageEval('fix5=slow', 'window.__clicks'), ['load'], 'clicked once');
  } finally {
    await mcp.stop();
  }
});

e2e('F1: a click that starts no request is not held and reports no timings.requests', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?fix5=plain');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Add item' } });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.timings?.requests, undefined, JSON.stringify(r.evidence.timings));
  } finally {
    await mcp.stop();
  }
});

e2e('F2/F6: timings.prepare and timings.extension are on acting results only', async () => {
  const mcp = await connect();
  try {
    const nav = await go(mcp, 'bench2/click.html?fix5=timings');
    const nt = nav.evidence?.timings;
    if (nt) assert.ok(typeof nt.extension === 'number' && nt.prepare <= nt.extension, JSON.stringify(nt));
    const tabs = await mcp.call('browser_list_tabs', {});
    assert.equal(tabs.ok, true);
    assert.equal(tabs.evidence?.timings?.prepare, undefined);
    assert.equal(tabs.evidence?.timings?.extension, undefined);
  } finally {
    await mcp.stop();
  }
});

e2e('F7: on the current build close-all still finishes the task: main and helper closed', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?fix5=close');
    const helper = await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?fix5=helper` });
    assert.equal(helper.ok, true, helper.summary);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.finished ?? r.evidence?.finished, true, JSON.stringify(r));
    assert.equal(r.closed ?? r.evidence?.closed, 2, JSON.stringify(r));
    const after = await mcp.call('browser_list_tabs', {});
    assert.equal((after.tabs ?? []).length, 0, after.summary);
  } finally {
    await mcp.stop();
  }
});
