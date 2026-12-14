/**
 * Perf wave 1, fix round 2: independent E2E tests (V3) for artifacts/perf-wave1/FIXES-2.md.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave1-fix2.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, not by the implementer. Two kinds of test:
 * - engine-level: page-engine operations called directly in a real page (through chrome.scripting from the side panel,
 *   in the extension's isolated world, the same way the worker calls them), with spies installed in that world;
 * - behaviour: element_click / browser_close_tab through MCP, checked against the page itself.
 * Fixtures: fixtures/site/v3/.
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

const tabOf = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => (x.url || x.pendingUrl || '').includes(${JSON.stringify(marker)})); return t ? { id: t.id, groupId: t.groupId, active: t.active } : null; })`,
);
const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);
const overlayHosts = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = new Set();
  const walk = (node) => {
    if (node.nodeType === 1) for (const k of ['note', 'handoff', 'cursor', 'control', 'approval']) if (Object.hasOwn(node.attrs, `data-browserzap-${k}`)) found.add(k);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return [...found];
});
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

/** The viewport centre of an element of the page (main world, independent of BrowserZap). */
const centreOf = (marker, selector) => stack.pageEval(marker, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);

// ─── R2-01 (engine): hitCheck { guard } re-arms at the measured point; hitGuard { disarm } ends it ────────────

e2e('R2-01 engine: a second hitCheck { guard } moves the guard to the new point; the old point is not looked at', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/guard-engine.html?v3=arm');
    const found = await engineOp('v3=arm', 'resolve', { target: { role: 'button', name: 'Target' }, purpose: 'click' });
    assert.ok(found.ref, JSON.stringify(found));
    const first = await engineOp('v3=arm', 'hitCheck', { ref: found.ref, point: found.point, guard: true });
    assert.equal(first.ok, true, JSON.stringify(first));
    const p1 = first.point;
    // The target moves; the next sample re-arms at its new point.
    await stack.pageEval('v3=arm', `document.getElementById('t').style.left = '300px'`);
    const second = await engineOp('v3=arm', 'hitCheck', { ref: found.ref, point: p1, guard: true });
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.moved, true);
    const p2 = second.point;
    assert.ok(Math.abs(p2.x - p1.x) > 100, `moved: ${JSON.stringify([p1, p2])}`);
    // A press at the first point (now "Under") is not this guard's business: it goes through.
    await stack.clickAt('v3=arm', p1.x, p1.y);
    await until(async () => (await clicksOn('v3=arm')).includes('under'), { what: 'the press at the old point reaching "Under"', timeout: 2000 });
    assert.equal((await engineOp('v3=arm', 'hitGuard', {})).outcome, 'waiting', 'still armed at the second point');
    // A neighbour now covers the second point: that press is cancelled.
    await stack.pageEval('v3=arm', `document.getElementById('cover').style.display = 'block'`);
    await stack.clickAt('v3=arm', p2.x, p2.y);
    await sleep(150);
    assert.equal((await engineOp('v3=arm', 'hitGuard', {})).outcome, 'blocked');
    assert.deepEqual(await clicksOn('v3=arm'), ['under'], 'the cover never got the press');
  } finally {
    await mcp.stop();
  }
});

e2e('R2-01 engine: hitGuard { disarm: true } leaves no guard; a press at the armed point is not cancelled', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/guard-engine.html?v3=disarm');
    await stack.pageEval('v3=disarm', `document.getElementById('t').style.left = '300px'`);
    const found = await engineOp('v3=disarm', 'resolve', { target: { role: 'button', name: 'Target' }, purpose: 'click' });
    const armed = await engineOp('v3=disarm', 'hitCheck', { ref: found.ref, point: found.point, guard: true });
    assert.equal(armed.ok, true, JSON.stringify(armed));
    const disarmed = await engineOp('v3=disarm', 'hitGuard', { disarm: true });
    assert.equal(disarmed.outcome, 'none', JSON.stringify(disarmed));
    // The person's own click at that point, on something else, goes through.
    await stack.pageEval('v3=disarm', `document.getElementById('cover').style.display = 'block'`);
    await stack.clickAt('v3=disarm', armed.point.x, armed.point.y);
    await until(async () => (await clicksOn('v3=disarm')).includes('cover'), { what: 'the person\'s click reaching "Cover"', timeout: 2000 });
    assert.equal((await engineOp('v3=disarm', 'hitGuard', {})).outcome, 'none');
  } finally {
    await mcp.stop();
  }
});

// ─── R2-01 (behaviour) ───────────────────────────────────────────────────────

// Runs in which the late shift happened (the first trusted press arrived on the neighbour). The page only shifts on a
// cursor move made after the drawer stopped; now and then the aim settles while the drawer is still sliding, the only
// move comes before the stop, and the press reaches the target with no shift (final-e2e-full.log run 4/5:
// moves [[731,false,"target"]]). Such a run is still checked for safety (never the neighbour; ok = one click on the
// target) but does not count; the check after the loop requires the scenario in most runs.
let lateShiftRuns = 0;
let drawerRuns = 0;

for (let run = 1; run <= 5; run += 1) {
  e2e(`R2-01: a drawer that shifts again after the last sample never gets its neighbour clicked (run ${run}/5)`, async (t) => {
    const mcp = await connect();
    const marker = `v3=late${run}`;
    try {
      await go(mcp, `v3/late-shift.html?${marker}`);
      // Foreground: the page's 150 ms freeze timer must not be throttled.
      await stack.activate(marker);
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Drawer target' }, timeoutMs: 3000 });
      const presses = await stack.pageEval(marker, 'window.__presses');
      const clicks = await clicksOn(marker);
      const timeline = await stack.pageEval(marker, 'JSON.stringify({ host: window.__hostAt, frozen: window.__frozenAt, moves: window.__moves })');
      t.diagnostic(`outcome ${r.ok ? 'ok' : r.error?.code} "${r.ok ? '' : r.summary}" presses ${presses.join(',')} clicks ${clicks.join(',')} timeline ${timeline}`);
      assert.equal(clicks.includes('neighbour'), false, `never the neighbour: ${clicks.join(',')}`);
      drawerRuns += 1;
      // The scenario happened when the first trusted press arrived on the neighbour (the late shift).
      if (presses[0] === 'neighbour') lateShiftRuns += 1;
      else t.diagnostic(`scenario not reached (no late shift): presses ${presses.join(',')}`);
      if (r.ok) assert.deepEqual(clicks, ['target'], 'an ok is exactly one click on the target');
      else {
        assert.equal(r.error.code, 'TARGET_NOT_INTERACTABLE', r.summary);
        assert.deepEqual(clicks, [], 'a refusal clicked nothing');
      }
    } finally {
      await mcp.stop();
      await stack.closePage(marker).catch(() => {});
    }
  });
}

e2e('R2-01: the late shift happened in at least 3 of the 5 drawer runs', () => {
  assert.equal(drawerRuns, 5, 'all five drawer runs reached their checks');
  assert.ok(lateShiftRuns >= 3, `late shift in ${lateShiftRuns} of 5 runs`);
});

e2e('R2-01: after a "kept moving" refusal, presses along the target\'s path within 1.5 s reach their own element', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/keeps-moving.html?v3=keeps');
    await stack.activate('v3=keeps');
    // The runner's centre travels x = 50..170 at y = 140 (viewport), over "Lane".
    const lane = await centreOf('v3=keeps', '#lane');
    let refused = null;
    for (let i = 0; i < 5 && !refused; i += 1) {
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Runner' }, timeoutMs: 400 });
      t.diagnostic(`attempt ${i}: ${r.ok ? 'ok' : `${r.error?.code} ${r.summary}`}`);
      if (!r.ok && /kept moving/.test(r.summary ?? r.error?.message ?? '')) refused = Date.now();
    }
    assert.ok(refused, 'a "kept moving" refusal');
    const before = (await clicksOn('v3=keeps')).length;
    await stack.pageEval('v3=keeps', `window.__stop(); document.getElementById('runner').style.display = 'none'`);
    const xs = [];
    for (let x = 48; x <= 172; x += 4) xs.push(x);
    for (const x of xs) await stack.clickAt('v3=keeps', x, lane.y);
    const took = Date.now() - refused;
    await sleep(200);
    const added = (await clicksOn('v3=keeps')).slice(before);
    t.diagnostic(`${xs.length} presses in ${took} ms after the refusal; lane got ${added.filter((c) => c === 'lane').length}`);
    assert.deepEqual(added, xs.map(() => 'lane'), 'every press reached the lane: no guard left armed');
  } finally {
    await mcp.stop();
  }
});

// ─── R2-09: a navigating click onto a slow in-app error page ────────────────

e2e('R2-09: a click that navigates to a slow in-app error page (HTTP 200) returns SITE_ERROR', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/slow-error-start.html?v3=slowerr');
    const r = await mcp.call('element_click', { target: { role: 'link', name: 'Open the report' } });
    t.diagnostic(`${r.ok ? 'ok' : r.error?.code}: ${r.summary} ${JSON.stringify(r.evidence?.timings ?? r.error?.evidence?.timings ?? {})}`);
    assert.equal(r.ok, false, r.summary);
    assert.equal(r.error.code, 'SITE_ERROR', r.summary);
  } finally {
    await mcp.stop();
  }
});

// ─── R2-05 (engine): a failing lookup measures only near misses ─────────────

const SPY = `() => {
  const g = globalThis;
  g.__v3Measured = [];
  if (g.__v3Spied) return true;
  g.__v3Spied = true;
  for (const key of ['checkVisibility', 'getBoundingClientRect']) {
    const original = Element.prototype[key];
    Element.prototype[key] = function (...a) { if (g.__v3Measured) g.__v3Measured.push((this.textContent || '').trim()); return original.apply(this, a); };
  }
  return true;
}`;

e2e('R2-05 engine: a failing lookup on 2 000 controls measures only the near misses, and lists the visible ones in order', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/near-miss.html?v3=near');
    await engineOp('v3=near', 'resolve', { target: { role: 'button', name: 'Item 1' }, purpose: 'click' });
    await inEngineWorld('v3=near', SPY);
    const miss = await engineOp('v3=near', 'resolve', { target: { role: 'button', name: 'Submit ord' }, purpose: 'click' });
    const measured = await inEngineWorld('v3=near', '() => { const m = globalThis.__v3Measured; globalThis.__v3Measured = null; return m; }');
    assert.equal(miss.ok, false);
    assert.equal(miss.code, 'TARGET_NOT_FOUND', JSON.stringify(miss));
    assert.deepEqual((miss.candidates ?? []).map((c) => c.name), ['Submit order', 'Submit order B', 'Submit order D'],
      'visible near misses, in DOM order');
    const items = measured.filter((name) => /^Item \d+$/.test(name));
    assert.equal(items.length, 0, `no "Item" button measured (${items.length} of ${measured.length} measurements)`);
  } finally {
    await mcp.stop();
  }
});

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

// ─── R2-03: the finished note on kept tabs ───────────────────────────────────

for (let run = 1; run <= 5; run += 1) {
  e2e(`R2-03: a helper tab the person dragged out gets the finished note (run ${run}/5)`, async (t) => {
    const mcp = await connect();
    const marker = `v3=dragout${run}`;
    try {
      await go(mcp, `bench2/click.html?v3=dragmain${run}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
      const helper = await tabOf(marker);
      await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((t) => t.status)`)) === 'complete', { what: 'helper loaded' });
      await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
      const r = await mcp.call('browser_close_tab', { all: true });
      assert.equal(r.ok, true, r.summary);
      assert.equal(r.kept, 1, r.summary);
      await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
      const hosts = await until(async () => { const h = await overlayHosts(marker); return h.includes('note') ? h : null; }, { what: 'the finished note', timeout: 4000 }).catch(() => null);
      t.diagnostic(`hosts: ${JSON.stringify(hosts)}`);
      assert.ok(hosts, 'the dragged-out tab shows the finished note while the agent is still connected');
      assert.deepEqual(hosts, ['note'], `only the note: ${hosts.join(',')}`);
    } finally {
      await mcp.stop();
      await stack.closePage(marker).catch(() => {});
    }
  });
}

e2e('R2-03: a tab the person shared keeps the finished note after close-all', async (t) => {
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/click.html?v3=shared`)}, active: true }).then((t) => t.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    assert.equal((await mcp.call('element_click', { target: { name: 'Add item' } })).ok, true);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.kept, 1, r.summary);
    await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
    // The cursor and the Stop pill fade out before their hosts go: wait for the note alone.
    let last = null;
    const hosts = await until(async () => { last = await overlayHosts('v3=shared'); return last.length === 1 && last[0] === 'note' ? last : null; }, { what: 'the finished note alone', timeout: 6000 }).catch(() => null);
    t.diagnostic(`hosts: ${JSON.stringify(hosts ?? last)}`);
    assert.ok(hosts, `the shared tab shows the finished note and no agent overlay (last: ${JSON.stringify(last)})`);
  } finally {
    await mcp.stop();
    await stack.closePage('v3=shared').catch(() => {});
  }
});

e2e('R2-03: a hand-off tab the person typed in keeps the finished note when the agent goes away', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'form.html?v3=typed');
    const refused = await mcp.call('field_fill', { target: { label: 'Password' }, value: 'never-typed' });
    assert.equal(refused.state, 'needs_user', refused.summary);
    await until(() => stack.pageEval('v3=typed', `document.querySelector('[data-browserzap-handoff]') !== null`), { what: 'the "Your turn" card' });
    await stack.userInput('v3=typed', [{ type: 'typed-by-the-person' }]);
    await mcp.stop();
    await until(async () => (await tabsWith('v3=typed')) === 1, { what: 'the typed tab kept' });
    await stack.activate('v3=typed');
    const hosts = await until(async () => { const h = await overlayHosts('v3=typed'); return h.includes('note') && !h.includes('handoff') ? h : null; }, { what: 'the finished note and no hand-off card', timeout: 8000 }).catch(() => null);
    t.diagnostic(`hosts: ${JSON.stringify(hosts)}`);
    assert.ok(hosts, 'the kept hand-off tab shows the finished note');
    assert.equal(await stack.pageEval('v3=typed', `document.getElementById('password').value`), 'typed-by-the-person', 'the person\'s text stays');
  } finally {
    await mcp.stop();
    await stack.closePage('v3=typed').catch(() => {});
  }
});

