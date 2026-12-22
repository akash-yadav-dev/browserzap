/**
 * The hit guard: the dispatch-time check that a trusted press lands on the element the agent named and never on
 * something that moved or covered it (0.9.3). Moving targets (a sliding target, a layout shift, a drawer), the guard's
 * ids in a real page (page-engine ops called through chrome.scripting from the side panel, in the extension's isolated
 * world, as the worker calls them) and its refusals. A press the page swallows is in press-unseen.e2e.mjs.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e hit-guard.e2e.mjs --test-concurrency=1 --e2e-limits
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

/** Run `func(...args)` (source text) in the extension's isolated world of the tab whose URL contains `marker`. */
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

async function armTarget(marker, guardId) {
  const found = await engineOp(marker, 'resolve', { target: { role: 'button', name: 'Target' }, purpose: 'click' });
  assert.ok(found.ref, JSON.stringify(found));
  const armed = await engineOp(marker, 'hitCheck', { ref: found.ref, point: found.point, guard: true, guardId });
  assert.equal(armed.ok, true, JSON.stringify(armed));
  return { found, armed };
}

// ─── Engine: guard ids in a real page ────────────────────────────────────────

e2e('V3-1 engine: arm id 2, then a stale disarm with id 1: id 2 is still waiting and still guards its point', async () => {
  const mcp = await connect();
  const marker = 'v4=disarm';
  try {
    await go(mcp, `v3/guard-engine.html?${marker}`);
    const { armed } = await armTarget(marker, 2);
    const stale = await engineOp(marker, 'hitGuard', { disarm: true, guardId: 1 });
    assert.equal(stale.ok, true);
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'waiting');
    // The guard is still live: a press at its point on something else is cancelled.
    await stack.pageEval(marker, `document.getElementById('cover').style.left = '0px'; document.getElementById('cover').style.display = 'block'`);
    await stack.clickAt(marker, armed.point.x, armed.point.y);
    await sleep(150);
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'blocked');
    assert.deepEqual(await clicksOn(marker), [], 'the cover never got the press');
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1 engine: arm id 2, then a late arm with id 1 is ignored; a read with id 1 is none, id 2 still waiting', async () => {
  const mcp = await connect();
  const marker = 'v4=latearm';
  try {
    await go(mcp, `v3/guard-engine.html?${marker}`);
    const { found, armed } = await armTarget(marker, 2);
    // A late check of a refused attempt, at another point (the target moved meanwhile).
    await stack.pageEval(marker, `document.getElementById('t').style.left = '300px'`);
    const late = await engineOp(marker, 'hitCheck', { ref: found.ref, point: armed.point, guard: true, guardId: 1 });
    assert.equal(late.ok, true, JSON.stringify(late));
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 1 })).outcome, 'none');
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'waiting');
    // The guard did not move to the late check's point: a press there on the target is not "hit" for id 2.
    await stack.clickAt(marker, late.point.x, late.point.y);
    await until(async () => (await clicksOn(marker)).includes('t'), { what: 'the press reaching Target', timeout: 2000 });
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'waiting', 'id 2 still waits at its own point');
    await engineOp(marker, 'hitGuard', { disarm: true, guardId: 2 });
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1 engine: arm id 2, a trusted press on the target: read id 1 is none, id 2 is hit once, then none', async () => {
  const mcp = await connect();
  const marker = 'v4=hit';
  try {
    await go(mcp, `v3/guard-engine.html?${marker}`);
    const { armed } = await armTarget(marker, 2);
    await stack.clickAt(marker, armed.point.x, armed.point.y);
    await until(async () => (await clicksOn(marker)).includes('t'), { what: 'the press reaching Target', timeout: 2000 });
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 1 })).outcome, 'none', 'another id never reads (or consumes) the hit');
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'hit');
    assert.equal((await engineOp(marker, 'hitGuard', { guardId: 2 })).outcome, 'none', 'reported once');
  } finally {
    await mcp.stop();
  }
});

// V4-1 (TEST-4.md), fixed in 570db0c (a disarm retires its id). Failed on 8320dab..b354c86: the disarm found no guard
// yet, then the aim armed one under the disarmed id, which stayed armed for GUARD_MS. Promoted from todo by the final
// verifier.
e2e('V3-1 engine: a disarm with the aim\'s own id that runs while that aim is still gliding leaves no guard', async (t) => {
  // The worker sends the disarm when the aim does not answer within AIM_TIMEOUT_MS. aimAndCheck awaits the cursor
  // glide before its hitCheck arms the guard, so on a busy page the disarm can run in the page during that await.
  const mcp = await connect();
  const marker = 'v4=aimrace';
  try {
    await go(mcp, `v3/guard-engine.html?${marker}`);
    await stack.activate(marker);
    const found = await engineOp(marker, 'resolve', { target: { role: 'button', name: 'Target' }, purpose: 'click' });
    const result = await inEngineWorld(marker, `async (ref, point) => {
      const run = globalThis.__browserzapEngine.run;
      // Move the cursor away first, so the aim really glides.
      await run('cursor', { phase: 'move', point: { x: 500, y: 400 }, label: 'x', marker: 'arrow' });
      const aiming = run('aimAndCheck', { point, label: 'click', marker: 'arrow', ref, guard: true, guardId: 77 });
      const disarm = run('hitGuard', { disarm: true, guardId: 77 });
      const aimed = await aiming;
      return { disarm, aimedOk: aimed && aimed.check && aimed.check.ok, point: aimed && aimed.check && aimed.check.point, after: run('hitGuard', { guardId: 77 }).outcome };
    }`, [found.ref, found.point]);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.aimedOk, true);
    assert.equal(result.after, 'none', 'the late aim must not re-arm a guard its own attempt already disarmed');
    // And the person's own press at that point, on something else, is not cancelled by a leftover guard.
    await stack.pageEval(marker, `document.getElementById('cover').style.left = '0px'; document.getElementById('cover').style.display = 'block'`);
    await stack.clickAt(marker, result.point.x, result.point.y);
    await until(async () => (await clicksOn(marker)).includes('cover'), { what: 'the press reaching the cover', timeout: 2000 });
  } finally {
    await mcp.stop();
  }
});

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

/** Which BrowserZap overlay hosts a page still carries (closed shadow roots; the host attributes are visible). */
// Read through CDP's pierced DOM like session-tabs.e2e.mjs does (updated by T1b: the page-world querySelector did not
// find the hosts).
const overlayHosts = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = new Set();
  const walk = (node) => {
    if (node.nodeType === 1) for (const k of ['note', 'handoff', 'cursor', 'control', 'approval']) if (Object.hasOwn(node.attrs, `data-browserzap-${k}`)) found.add(k);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return [...found];
});

// ─── A moving target never gets a wrong click ────────────────────────────────

for (const [variant, target, decoy] of [
  ['slide', 'Choose blue', 'red'],
  ['shift', 'Choose green', 'yellow'],
  ['drawer', 'Choose green', 'drawer-action'],
]) {
  e2e(`A7: a ${variant === 'slide' ? 'sliding target' : variant === 'shift' ? 'layout shift' : 'drawer sliding over the target'} never gets a wrong click`, async (t) => {
    const mcp = await connect();
    try {
      await go(mcp, `perf1/moving.html?${variant}=1&t1=${variant}`);
      const outcomes = [];
      for (let i = 0; i < 8; i += 1) {
        const seenBefore = (await stack.pageEval(`t1=${variant}`, 'window.__clicks')).length;
        const r = await mcp.call('element_click', { target: { role: 'button', name: target }, timeoutMs: 4000 });
        // V4 (fix round 3, V3-1): a press the hit guard never saw, with no other effect, is refused as
        // POSTCONDITION_NOT_MET with `pressUnseen`. That is a correct refusal only when nothing was clicked (checked
        // below); POSTCONDITION_NOT_MET without `pressUnseen` stays a failure.
        outcomes.push(r.ok ? 'ok' : r.error?.code === 'POSTCONDITION_NOT_MET' && r.evidence?.pressUnseen === true ? 'PRESS_UNSEEN' : r.error?.code);
        // V2: per call, an ok is exactly one press on the target, and a failure pressed nothing.
        const added = (await stack.pageEval(`t1=${variant}`, 'window.__clicks')).slice(seenBefore);
        // V3: every call's outcome before the checks, so a failing call can be read.
        t.diagnostic(`${variant} call ${i}: ${outcomes.at(-1)} added ${JSON.stringify(added)} ${JSON.stringify({ via: r.evidence?.clickVia, changed: r.evidence?.domChanged, guard: r.evidence?.guardPending, unseen: r.evidence?.pressUnseen, t: r.evidence?.timings })}`);
        const want = target === 'Choose blue' ? 'blue' : 'green';
        if (r.ok) assert.deepEqual(added, [want], `call ${i} ok but the page logged ${JSON.stringify(added)}`);
        else assert.deepEqual(added, [], `call ${i} failed (${r.error?.code}) but the page logged ${JSON.stringify(added)}`);
        if (r.ok) t.diagnostic(`${variant} #${i}: ${JSON.stringify({ via: r.evidence?.clickVia, hit: r.evidence?.hitCheck ?? r.evidence?.point ?? null, moved: r.evidence?.targetMoved ?? null, changed: r.evidence?.domChanged, t: r.evidence?.timings })}`);
      }
      const clicks = await stack.pageEval(`t1=${variant}`, 'window.__clicks');
      t.diagnostic(`${variant}: outcomes ${outcomes.join(',')}; page clicks ${clicks.join(',')}`);
      assert.equal(clicks.filter((id) => id === decoy).length, 0, `never "${decoy}": ${clicks.join(',')}`);
      // Every reported success really landed on the target.
      const wanted = target === 'Choose blue' ? 'blue' : 'green';
      assert.ok(clicks.filter((id) => id === wanted).length >= outcomes.filter((o) => o === 'ok').length,
        `each ok is a click on ${wanted} (${outcomes.join(',')} vs ${clicks.join(',')})`);
      assert.ok(outcomes.every((o) => ['ok', 'TARGET_NOT_INTERACTABLE', 'TARGET_NOT_FOUND', 'TIMEOUT', 'PRESS_UNSEEN'].includes(o)), outcomes.join(','));
    } finally {
      await mcp.stop();
    }
  });
}

// ─── Refusals: an invisible overlay, and a guard that never refuses a legitimate press ───

e2e('wrong clicks: a target under an invisible overlay is refused, and the overlay never receives the click (A7)', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=shield');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Publish now' }, timeoutMs: 2500 });
    assert.equal(r.ok, false, `clicked through a cover: ${r.summary}`);
    assert.ok(['TARGET_NOT_INTERACTABLE', 'TIMEOUT'].includes(r.error.code), `${r.error.code}: ${r.summary}`);
    assert.deepEqual(await clicksOn('t1=shield'), [], 'neither the shield nor the button got a click');
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-05: the hit guard never refuses a label, a click proxy, a shadow-root button, an icon inside a button, or a button under the Stop pill', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/guard.html?v2=guard');
    const cases = [
      [{ role: 'checkbox', name: 'Show hints' }, 'terms:true'],
      [{ role: 'checkbox', name: 'Dark mode' }, 'dark:true'],
      [{ role: 'checkbox', name: 'Compact rows' }, 'news:true'],
      [{ role: 'button', name: 'Save draft' }, 'icon-btn'],
      [{ role: 'button', name: 'Shadow save' }, 'shadow'],
      [{ role: 'button', name: 'Under the pill' }, 'under-pill'],
    ];
    for (const [target, expected] of cases) {
      if (target.name === 'Under the pill') {
        const hosts = await overlayHosts('v2=guard');
        t.diagnostic(`overlays on the page: ${hosts.join(',')}`);
        assert.ok(hosts.includes('control'), 'the Stop pill is drawn, so the last case really presses under it');
      }
      const before = (await stack.pageEval('v2=guard', 'window.__clicks')).length;
      const r = await mcp.call('element_click', { target });
      const added = (await stack.pageEval('v2=guard', 'window.__clicks')).slice(before);
      t.diagnostic(`${target.name}: ${r.ok ? 'ok' : r.error?.code} ${JSON.stringify(added)} ${r.ok ? '' : r.summary}`);
      assert.equal(r.ok, true, `${target.name}: ${r.summary}`);
      assert.deepEqual(added, [expected], `${target.name} pressed exactly once`);
    }
  } finally {
    await mcp.stop();
  }
});
