/**
 * The change report after a click or key press and what it costs on a large page (0.9.3): no baseline walk on a page
 * whose last walk found 2 000 controls, the report on a small page, and a click on a 10 000-control page whose clock
 * ticks. Engine-level tests call page-engine operations in a real page through chrome.scripting from the side panel (in
 * the extension's isolated world, as the worker calls them); the behaviour tests go through MCP and are checked against
 * the page itself.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e change-report.e2e.mjs --test-concurrency=1 --e2e-limits
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep } from './harness.mjs';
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

function e2e(name, fnOrOptions, maybeFn) {
  const [fn, options] = typeof fnOrOptions === 'function' ? [fnOrOptions, maybeFn ?? {}] : [maybeFn, fnOrOptions];
  test(name, options, async (t) => {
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

const clicksOn = (marker) => stack.pageEval(marker, 'window.__clicks');

/**
 * Run `func(...args)` in the extension's isolated world of the first tab whose URL contains `marker`: the world the
 * page engine lives in. `func` is source text of a function expression.
 */
async function inEngineWorld(marker, func, args = []) {
  return stack.panelEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((x) => (x.url || '').includes(${JSON.stringify(marker)}));
    if (!tab) throw new Error('no tab ${marker}');
    if (!(await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => !!globalThis.__browserzapEngine }))[0].result) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ['engine.js'] });
    }
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: ${func}, args: ${JSON.stringify(args)} });
    return frame.result;
  })()`);
}
const engineOp = (marker, op, args = {}) =>
  inEngineWorld(marker, '(op, args) => globalThis.__browserzapEngine.run(op, args)', [op, args]);

// ─── R2-06 (engine): no baseline walk on a known large page ─────────────────

const WALK_SPY = `() => {
  const g = globalThis;
  g.__v3Walks = 0;
  if (!g.__v3WalkSpied) {
    g.__v3WalkSpied = true;
    const original = Document.prototype.createTreeWalker;
    Document.prototype.createTreeWalker = function (...a) { g.__v3Walks += 1; return original.apply(this, a); };
  }
  return true;
}`;
const walks = (marker) => inEngineWorld(marker, '() => globalThis.__v3Walks');

async function rememberWalks(marker) {
  // Change the DOM so the cached index no longer applies, then take the baseline.
  await stack.pageEval(marker, `document.getElementById('log').textContent = 'm' + Math.random()`);
  await sleep(100);
  await inEngineWorld(marker, WALK_SPY);
  await engineOp(marker, 'keyContext', { remember: false });
  const plain = await walks(marker);
  await stack.pageEval(marker, `document.getElementById('log').textContent = 'n' + Math.random()`);
  await sleep(100);
  await inEngineWorld(marker, WALK_SPY);
  await engineOp(marker, 'keyContext', { remember: true });
  return { plain, remembered: await walks(marker) };
}

e2e('R2-06 engine: on a page whose last walk found 2 000 controls, the baseline does not walk and the report says large page', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/huge-clock.html?rows=1000&v3=big');
    const found = await engineOp('v3=big', 'resolve', { target: { role: 'button', name: 'Edit row 5' }, purpose: 'click' });
    assert.ok(found.ref, JSON.stringify(found));
    const { plain, remembered } = await rememberWalks('v3=big');
    t.diagnostic(`tree walks: keyContext ${plain}, keyContext + remember ${remembered}`);
    assert.equal(remembered, plain, 'remember adds no walk on a known large page');
    const report = await engineOp('v3=big', 'changeReport', {});
    assert.equal(report.skipped, 'large page', JSON.stringify(report));
  } finally {
    await mcp.stop();
  }
});

e2e('R2-06 engine: on a 100-control page the report still works', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/huge-clock.html?rows=50&v3=small');
    await engineOp('v3=small', 'resolve', { target: { role: 'button', name: 'Edit row 5' }, purpose: 'click' });
    await engineOp('v3=small', 'keyContext', { remember: true });
    await stack.pageEval('v3=small', `(() => { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Fresh control'; document.body.prepend(b); })()`);
    await sleep(100);
    const report = await engineOp('v3=small', 'changeReport', {});
    assert.equal(report.skipped, undefined, JSON.stringify(report));
    assert.deepEqual(report.report?.added?.map((a) => a.name), ['Fresh control'], JSON.stringify(report));
  } finally {
    await mcp.stop();
  }
});

e2e('R2-06: a click on a 10 000-control page with a ticking clock succeeds, with no TIMEOUT and no change report', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/huge-clock.html?v3=huge');
    const outcomes = [];
    for (const name of ['Edit row 4000', 'Edit row 12', 'Edit row 2500']) {
      // Let the clock tick between clicks so the cached index never applies.
      await sleep(1100);
      const clickStarted = Date.now();
      // timeoutMs 15 s: the first lookup on this page names 10 000 controls in one engine call (2-5 s here, on main
      // too), and the default 5 s target wait sometimes runs out on main as well (V3: 1 of 4 runs). The claim under
      // test is that the aim and the change baseline add no TIMEOUT, not the cost of the lookup.
      const r = await mcp.call('element_click', { target: { role: 'button', name }, timeoutMs: 15000 });
      outcomes.push(`${name}: ${r.ok ? 'ok' : r.error?.code} ${Date.now() - clickStarted} ms ${JSON.stringify(r.evidence?.timings ?? r.error?.evidence?.timings ?? r.timings ?? {})}`);
      t.diagnostic(outcomes.at(-1));
      assert.equal(r.ok, true, `${name}: ${r.summary}`);
      assert.equal(r.evidence?.changes, undefined, 'no change report on a large page');
    }
    assert.deepEqual(await clicksOn('v3=huge'), ['row4000', 'row12', 'row2500']);
  } finally {
    await mcp.stop();
  }
});

e2e('A12: a click and a key press report the controls they added and removed, value-free', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/changes.html?t1=changes');
    const open = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    assert.equal(open.ok, true, open.summary);
    const added = open.evidence.changes?.added ?? [];
    assert.ok(added.some((c) => c.role === 'checkbox' && c.name === 'Include archived'), JSON.stringify(open.evidence.changes));
    assert.ok(added.some((c) => c.role === 'button' && c.name === 'Reset filters'));
    for (const c of added) {
      assert.deepEqual(Object.keys(c).sort(), ['name', 'ref', 'role'], 'ref, role and name only');
      assert.match(c.ref, /^e\d+/);
    }
    const close = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    assert.ok((close.evidence.changes?.removed ?? []).some((c) => c.name === 'Include archived'), JSON.stringify(close.evidence.changes));

    // A ref from the change report is usable at once, without page_inspect.
    const reopen = await mcp.call('element_click', { target: { role: 'button', name: 'Show more options' } });
    const box = reopen.evidence.changes.added.find((c) => c.role === 'checkbox');
    const ticked = await mcp.call('element_click', { target: { ref: box.ref } });
    assert.equal(ticked.ok, true, ticked.summary);

    assert.equal((await mcp.call('field_fill', { target: { label: 'New tag' }, value: 'urgent' })).ok, true);
    const key = await mcp.call('browser_press_key', { key: 'Enter' });
    assert.equal(key.ok, true, key.summary);
    assert.ok((key.evidence.changes?.added ?? []).some((c) => c.role === 'button' && c.name === 'Tag urgent'), JSON.stringify(key.evidence));
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-03: a click on a 5 000-control page does not wait out the 500 ms conclude, and SITE_ERROR is still found', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/large-error.html?v2=large');
    const concludes = [];
    for (const name of ['Count once', 'Edit row 2400', 'Edit row 1200', 'Count once', 'Edit row 7']) {
      const r = await mcp.call('element_click', { target: { role: 'button', name } });
      assert.equal(r.ok, true, r.summary);
      concludes.push(r.evidence.timings?.conclude);
    }
    t.diagnostic(`conclude ms: ${concludes.join(',')}`);
    assert.ok(concludes.every((ms) => typeof ms === 'number' && ms < 450), `conclude stays under its 500 ms bound: ${concludes.join(',')}`);
    const broken = await mcp.call('element_click', { target: { role: 'button', name: 'Break the app' } });
    t.diagnostic(`break: ${broken.error?.code ?? 'ok'} ${JSON.stringify(broken.evidence?.timings ?? {})}`);
    assert.equal(broken.ok, false, broken.summary);
    assert.equal(broken.error.code, 'SITE_ERROR', broken.summary);
    assert.deepEqual((await stack.pageEval('v2=large', 'window.__clicks')).filter((c) => c === 'break'), ['break'], 'clicked once');
  } finally {
    await mcp.stop();
  }
});
