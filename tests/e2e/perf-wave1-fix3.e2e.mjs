/**
 * Perf wave 1, fix round 3: independent E2E tests (V4) for artifacts/perf-wave1/FIXES-3.md (V3-1).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave1-fix3.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, not by the implementer.
 * - engine-level: the hit guard's ids in a real page (page-engine ops called through chrome.scripting from the side
 *   panel, in the extension's isolated world, as the worker calls them);
 * - behaviour: element_click on a page that swallows the press before the guard sees it (fixtures/site/v4/), and the
 *   guard's own false-refusal cases (labels, a click proxy, a shadow root, an icon in a button, under the Stop pill),
 *   checked against the page itself.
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

// ─── Behaviour: a page that swallows the press before the guard sees it ──────

async function clickOn(mcp, marker, name) {
  const before = (await clicksOn(marker)).length;
  const r = await mcp.call('element_click', { target: { role: 'button', name }, timeoutMs: 3000 });
  const added = (await clicksOn(marker)).slice(before);
  return { r, added };
}
/** V4-2 (bf52f74): an unconfirmed press has its own likely cause and never blames a missing element. */
function assertUnconfirmedWording(r) {
  assert.equal(r.evidence?.likelyCause, 'press_unconfirmed', r.summary);
  assert.doesNotMatch(r.summary, /not on this page/);
  assert.match(r.summary, /no effect that confirms/);
  assert.match(r.nextAction ?? '', /page_inspect/);
}
/** V4-3 (ea47d67): a click that opened a dialog or added a control never also says nothing changed. */
function assertChangedWording(r) {
  assert.ok(r.evidence?.appeared || r.evidence?.changes, `an effect was reported: ${JSON.stringify(r.evidence)}`);
  assert.match(r.summary, /the page changed/);
  assert.doesNotMatch(r.summary, /no page change was observed/);
  assert.equal(r.evidence?.noObservableChange, undefined, 'noObservableChange is absent when a dialog or controls appeared');
}
const describe = ({ r, added }) => `${r.ok ? 'ok' : r.error?.code} unseen=${r.evidence?.pressUnseen} dispatched=${r.evidence?.clickDispatched} added=${JSON.stringify(added)} "${r.summary}"`;

e2e('V3-1: a swallowed press with no visible effect is POSTCONDITION_NOT_MET + pressUnseen, never ok (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-quiet';
  try {
    await go(mcp, `v4/swallow.html?${marker}`);
    for (let i = 0; i < 3; i += 1) {
      for (const name of ['Quiet save', 'Text save']) {
        const out = await clickOn(mcp, marker, name);
        t.diagnostic(`${name} #${i}: ${describe(out)}`);
        // The click event itself still reaches the button (only the press is swallowed): this is the documented
        // false refusal of FIXES-3 ("Risks"): a real click that only changed text is not confirmed.
        assert.equal(out.r.ok, false, `${name}: an unseen press with no effect is never ok`);
        assert.equal(out.r.error.code, 'POSTCONDITION_NOT_MET', out.r.summary);
        assert.equal(out.r.evidence?.pressUnseen, true);
        assert.equal(out.r.evidence?.clickDispatched, true);
        assert.match(out.r.summary, /not confirmed/);
        assertUnconfirmedWording(out.r);
      }
    }
    assert.ok(await stack.pageEval(marker, 'window.__presses') >= 6, 'the presses really arrived (and were swallowed)');
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1: a swallowed press that opened a dialog or added a control is ok + pressUnseen (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-effect';
  try {
    await go(mcp, `v4/swallow.html?${marker}`);
    for (let i = 0; i < 3; i += 1) {
      const dialog = await clickOn(mcp, marker, 'Open dialog');
      t.diagnostic(`Open dialog #${i}: ${describe(dialog)} appeared=${JSON.stringify(dialog.r.evidence?.appeared)}`);
      assert.equal(dialog.r.ok, true, dialog.r.summary);
      assert.equal(dialog.r.evidence?.pressUnseen, true);
      assert.deepEqual(dialog.added, ['dialog']);
      assertChangedWording(dialog.r);
      await stack.pageEval(marker, `document.getElementById('dlg').close()`);
      const add = await clickOn(mcp, marker, 'Add row');
      t.diagnostic(`Add row #${i}: ${describe(add)} changes=${JSON.stringify(add.r.evidence?.changes)}`);
      assert.equal(add.r.ok, true, add.r.summary);
      assert.equal(add.r.evidence?.pressUnseen, true);
      assert.deepEqual(add.added, ['add']);
      assertChangedWording(add.r);
    }
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1: a page that swallows the whole click: refused as not confirmed, and the page did nothing (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-all';
  try {
    await go(mcp, `v4/swallow.html?all=1&${marker}`);
    for (let i = 0; i < 3; i += 1) {
      for (const name of ['Quiet save', 'Add row', 'Open dialog']) {
        const out = await clickOn(mcp, marker, name);
        t.diagnostic(`${name} #${i}: ${describe(out)}`);
        assert.deepEqual(out.added, []);
        assert.equal(out.r.ok, false, `${name}: nothing happened, so never ok`);
        assert.equal(out.r.error.code, 'POSTCONDITION_NOT_MET', out.r.summary);
        assert.equal(out.r.evidence?.pressUnseen, true);
        assertUnconfirmedWording(out.r);
      }
    }
  } finally {
    await mcp.stop();
  }
});

// ─── The guard's false-refusal cases, repeated ───────────────────────────────

e2e('V3-1: labels, a click proxy, a hidden checkbox behind a label, a shadow root, an icon in a button and a button under the Stop pill are never refused (x5)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=guard';
  const counts = { ok: 0, refused: 0, unseenOk: 0 };
  try {
    await go(mcp, `v2/guard.html?${marker}`);
    const cases = [
      [{ role: 'checkbox', name: 'Show hints' }, 'terms'],
      [{ role: 'checkbox', name: 'Dark mode' }, 'dark'],
      [{ role: 'checkbox', name: 'Compact rows' }, 'news'],
      [{ role: 'button', name: 'Save draft' }, 'icon-btn'],
      [{ role: 'button', name: 'Shadow save' }, 'shadow'],
      [{ role: 'button', name: 'Under the pill' }, 'under-pill'],
    ];
    for (let round = 0; round < 5; round += 1) {
      for (const [target, expected] of cases) {
        const before = (await clicksOn(marker)).length;
        const r = await mcp.call('element_click', { target });
        const added = (await clicksOn(marker)).slice(before);
        t.diagnostic(`round ${round} ${target.name}: ${r.ok ? 'ok' : r.error?.code} unseen=${r.evidence?.pressUnseen} ${JSON.stringify(added)}${r.ok ? '' : ` "${r.summary}"`}`);
        if (r.ok) counts.ok += 1; else counts.refused += 1;
        if (r.ok && r.evidence?.pressUnseen) counts.unseenOk += 1;
        assert.equal(r.ok, true, `${target.name}: ${r.summary}`);
        assert.equal(r.evidence?.pressUnseen, undefined, `${target.name}: the guard saw the press`);
        assert.equal(added.length, 1, `${target.name} pressed exactly once: ${JSON.stringify(added)}`);
        assert.ok(added[0].startsWith(expected), `${target.name}: ${JSON.stringify(added)}`);
      }
    }
  } finally {
    t.diagnostic(`counts ${JSON.stringify(counts)}`);
    await mcp.stop();
  }
});
