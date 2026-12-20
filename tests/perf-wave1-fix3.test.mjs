/**
 * Perf wave 1, fix round 3: independent tests (V4) for the V3-1 claims in artifacts/perf-wave1/FIXES-3.md.
 *
 * Written by the test layer, not by the implementer. Each block attacks one claim:
 * - guard ids: every engine call of one click attempt (aim, every re-sample, the disarm, the read) carries the same
 *   `guardId`, and a later attempt uses a larger one (input.ts, fake engine + recording CDP stub);
 * - strict reading after the press: `none` -> `pressUnseen`, a `Navigating` error -> confirmed, a TIMEOUT ->
 *   `guardPending` (never success);
 * - the concluding read carries the id and returns the raw guard outcome (site.ts);
 * - the in-page guard (src/engine/hit-guard.ts, with a stand-in `window`): a stale disarm or arm never touches the
 *   current guard, and a read with another id answers `none` without consuming the current outcome.
 *
 * The same in a real page (with a trusted press) is in tests/e2e/perf-wave1-fix3.e2e.mjs.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { underClock } from './helpers/clock.mjs';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

// ─── A minimal chrome stand-in (as in perf-wave1-fix2.test.mjs) ──────────────

function chromeEvent() {
  return { addListener: () => {}, removeListener: () => {}, hasListener: () => false };
}
function loose() {
  return new Proxy(function stub() {}, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (Object.hasOwn(target, key)) return target[key];
      if (key.startsWith('on')) return (target[key] = chromeEvent());
      if (key === 'lastError') return undefined;
      return (target[key] = loose());
    },
    apply: () => Promise.resolve(undefined),
  });
}

let engineCalls = [];
let engineHandler = () => ({ ok: true });
let cdpCalls = [];

const chromeStub = loose();
Object.assign(chromeStub, {
  scripting: {
    executeScript: async ({ args }) => {
      engineCalls.push([args?.[0], args?.[1] ?? {}]);
      return [{ result: await engineHandler(args?.[0], args?.[1] ?? {}) }];
    },
  },
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: { get: async () => ({}), set: async () => {} },
    onChanged: chromeEvent(),
  },
  debugger: {
    onEvent: chromeEvent(),
    onDetach: chromeEvent(),
    getTargets: async () => Array.from({ length: 400 }, (_, tabId) => ({ tabId, type: 'page', id: 'main' })),
    attach: (_t, _v, cb) => cb?.(),
    detach: (_t, cb) => cb?.(),
    sendCommand: (_t, method, params, cb) => { cdpCalls.push([method, params]); cb?.({}); },
  },
});
globalThis.chrome = chromeStub;

// The in-page guard only needs `window` to add and remove its capture listeners.
globalThis.window ??= { addEventListener: () => {}, removeEventListener: () => {} };

const { clickResolved } = await import('../src/actions/input.ts');
const { concludeReads } = await import('../src/actions/site.ts');
const guardModule = await import('../src/engine/hit-guard.ts');

const flush = () => new Promise((r) => setImmediate(r));
const never = () => new Promise(() => {});
let nextTab = 300;
function context() {
  return { tabId: nextTab++, signal: new AbortController().signal, allowedOrigins: null, timings: {}, approve: async () => ({ status: 'approved' }), challengeCleared: () => false };
}
const target = () => ({ ref: 'r1', role: 'button', name: 'Choose green', point: { x: 100, y: 50 } });
const presses = () => cdpCalls.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed');
const guardCalls = () => engineCalls.filter(([op, a]) => op === 'aimAndCheck' || op === 'hitCheck' || op === 'hitGuard' || (op === 'conclude' && a.guard));
function reset() {
  engineCalls = [];
  cdpCalls = [];
}

/** A target that moves once and then rests: aim, two re-samples, the press, then the read answers `read`. */
function movingThenRead(read) {
  let sample = 0;
  return (op) => {
    if (op === 'aimAndCheck') return { ok: true, mutations: 1, check: { ok: true, point: { x: 105, y: 50 }, moved: true, mutations: 1 } };
    if (op === 'hitCheck') { sample += 1; return { ok: true, point: { x: 110, y: 50 }, moved: sample < 2, mutations: 1 }; }
    if (op === 'hitGuard') return typeof read === 'function' ? read() : { ok: true, outcome: read };
    return { ok: true };
  };
}

// ─── (a) one id per attempt, on every call of that attempt ──────────────────

test('V3-1 (a): aim, every re-sample and the read carry the same guardId; a second click uses a larger id', async () => {
  reset();
  engineHandler = movingThenRead('hit');
  const first = await clickResolved(context(), target());
  assert.equal(first.via, 'trusted');
  const calls = guardCalls();
  assert.deepEqual(calls.map(([op]) => op), ['aimAndCheck', 'hitCheck', 'hitCheck', 'hitGuard'], JSON.stringify(calls));
  const ids = calls.map(([, a]) => a.guardId);
  assert.equal(typeof ids[0], 'number', `the aim carries an id: ${JSON.stringify(calls[0][1])}`);
  for (const id of ids) assert.equal(id, ids[0], `same id on every call: ${JSON.stringify(ids)}`);
  for (const [op, a] of calls.slice(1, 3)) assert.equal(a.guard, true, `${op} re-arms`);
  assert.equal(presses().length, 1);

  reset();
  engineHandler = movingThenRead('hit');
  await clickResolved(context(), target());
  const second = guardCalls().map(([, a]) => a.guardId);
  assert.ok(second[0] > ids[0], `the next attempt's id is larger (${ids[0]} -> ${second[0]})`);
  for (const id of second) assert.equal(id, second[0]);
});

test('V3-1 (a): a refused attempt disarms with its own id, and the retry arms with a larger one', async () => {
  reset();
  engineHandler = (op) => {
    if (op === 'aimAndCheck') return { ok: true, check: { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: 'covered' } };
    return { ok: true, outcome: 'none' };
  };
  await assert.rejects(clickResolved(context(), target()), (err) => err.code === 'TARGET_NOT_INTERACTABLE');
  await flush();
  const aimId = engineCalls.find(([op]) => op === 'aimAndCheck')[1].guardId;
  const disarm = engineCalls.filter(([op, a]) => op === 'hitGuard' && a.disarm === true);
  assert.equal(disarm.length, 1);
  assert.equal(typeof aimId, 'number');
  assert.equal(disarm[0][1].guardId, aimId, 'the disarm names the refused attempt\'s guard');

  reset();
  engineHandler = movingThenRead('hit');
  await clickResolved(context(), target());
  const retryId = engineCalls.find(([op]) => op === 'aimAndCheck')[1].guardId;
  assert.ok(retryId > aimId, `retry id ${retryId} > refused id ${aimId}`);
});

test('V3-1 (a): an aim TIMEOUT disarms with that attempt\'s id; nothing pressed', async (t) => {
  reset();
  engineHandler = (op) => (op === 'aimAndCheck' ? never() : { ok: true, outcome: 'none' });
  await underClock(t, () => assert.rejects(clickResolved(context(), target()), (err) => err.code === 'TIMEOUT'));
  await flush();
  const aimId = engineCalls.find(([op]) => op === 'aimAndCheck')[1].guardId;
  const disarm = engineCalls.filter(([op, a]) => op === 'hitGuard' && a.disarm === true);
  assert.equal(presses().length, 0);
  assert.deepEqual(disarm.map(([, a]) => a.guardId), [aimId]);
});

test('V3-1 (a): an offset click (no re-check) arms no guard and sends no id', async () => {
  reset();
  engineHandler = movingThenRead('hit');
  const out = await clickResolved(context(), target(), 'click', false);
  assert.equal(out.via, 'trusted');
  assert.equal(out.guardId, undefined);
  assert.ok(engineCalls.every(([, a]) => a.guardId === undefined), JSON.stringify(engineCalls));
  assert.equal(engineCalls.some(([op]) => op === 'hitGuard'), false);
});

// ─── (b) the strict reading of the guard after the press ────────────────────

test('V3-1 (b): a read answering `hit` is confirmed: no pressUnseen, no guardPending', async () => {
  reset();
  engineHandler = movingThenRead('hit');
  const out = await clickResolved(context(), target());
  assert.equal(out.pressUnseen, undefined);
  assert.equal(out.guardPending, undefined);
  assert.equal(typeof out.guardId, 'number');
});

test('V3-1 (b): a read answering `none` (the guard never saw the press) returns pressUnseen: true', async () => {
  reset();
  engineHandler = movingThenRead('none');
  const out = await clickResolved(context(), target());
  assert.equal(out.pressUnseen, true, JSON.stringify(out));
  assert.notEqual(out.guardPending, true);
  assert.equal(presses().length, 1, 'the press was sent (the caller decides with other evidence)');
});

test('V3-1 (b): a read answering `waiting` returns guardPending: true with the id for the concluding read', async () => {
  reset();
  engineHandler = movingThenRead('waiting');
  const out = await clickResolved(context(), target());
  assert.equal(out.guardPending, true);
  assert.equal(out.pressUnseen, undefined);
  const readId = engineCalls.findLast(([op]) => op === 'hitGuard')[1].guardId;
  assert.equal(out.guardId, readId);
});

test('V3-1 (b): a read that rejects with a navigation (frame removed) is confirmed: {}', async () => {
  reset();
  engineHandler = movingThenRead(() => { throw new Error('Frame with ID 0 was removed.'); });
  const out = await clickResolved(context(), target());
  assert.equal(out.via, 'trusted');
  assert.equal(out.pressUnseen, undefined, JSON.stringify(out));
  assert.equal(out.guardPending, undefined, JSON.stringify(out));
});

test('V3-1 (b): a read that times out (busy page) returns guardPending: true, never plain success', async (t) => {
  reset();
  engineHandler = movingThenRead(() => never());
  const started = Date.now();
  const out = await underClock(t, () => clickResolved(context(), target()));
  assert.equal(out.guardPending, true, JSON.stringify(out));
  assert.equal(out.pressUnseen, undefined);
  assert.ok(Date.now() - started < 1500, 'bounded by the bookkeeping timeout');
});

test('V3-1 (b): a read answering `blocked` still refuses the click (nothing clicked)', async () => {
  reset();
  engineHandler = movingThenRead('blocked');
  await assert.rejects(clickResolved(context(), target()), (err) => err.code === 'TARGET_NOT_INTERACTABLE');
});

// ─── (c) the concluding read ────────────────────────────────────────────────

test('V3-1 (c): concludeReads(tab, false, 123) sends { guard: true, guardId: 123 } and returns the raw guard', async () => {
  for (const outcome of ['hit', 'none', 'waiting']) {
    reset();
    engineHandler = (op) => (op === 'conclude' ? { ok: true, siteError: null, report: null, guard: outcome } : { ok: true });
    const out = await concludeReads(nextTab++, false, 123);
    const [op, args] = engineCalls[0];
    assert.equal(op, 'conclude');
    assert.equal(args.guard, true);
    assert.equal(args.guardId, 123);
    assert.equal(out.guard, outcome, `returns guard ${outcome}`);
    assert.equal(out.blocked, undefined);
  }
  reset();
  engineHandler = (op) => (op === 'conclude' ? { ok: true, siteError: null, report: null, guard: 'blocked' } : { ok: true });
  const blocked = await concludeReads(nextTab++, false, 7);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.guard, 'blocked');
  // No guard asked: no guard keys sent.
  reset();
  engineHandler = (op) => (op === 'conclude' ? { ok: true, siteError: null, report: null } : { ok: true });
  const plain = await concludeReads(nextTab++, true);
  assert.equal(engineCalls[0][1].guard, undefined);
  assert.equal(engineCalls[0][1].guardId, undefined);
  assert.equal(plain.guard, undefined);
});

// ─── (d) the in-page guard with ids (src/engine/hit-guard.ts) ───────────────

const el = {};
const point = { x: 10, y: 10 };
const { armHitGuard, disarmHitGuard, hitGuardOutcome } = guardModule;

test('V3-1 (d): a stale disarm (older id) leaves the current guard armed', () => {
  assert.equal(armHitGuard(el, null, point, 1001), true);
  assert.equal(armHitGuard(el, null, point, 1002), true);
  disarmHitGuard(1001);
  assert.equal(hitGuardOutcome(1002), 'waiting', 'id 1002 is still armed');
  disarmHitGuard(1002);
  assert.equal(hitGuardOutcome(1002), 'none');
});

test('V3-1 (d): a late arm with an older id is ignored; a read with that id answers none', () => {
  assert.equal(armHitGuard(el, null, point, 2002), true);
  assert.equal(armHitGuard(el, null, { x: 99, y: 99 }, 2001), false, 'the late, older arm is refused');
  assert.equal(hitGuardOutcome(2001), 'none');
  assert.equal(hitGuardOutcome(2002), 'waiting', 'the newer guard is untouched');
  disarmHitGuard(2002);
});

test('V3-1 (d): a read with a different id answers none and does not consume nor end the current guard', () => {
  assert.equal(armHitGuard(el, null, point, 3001), true);
  assert.equal(hitGuardOutcome(2999), 'none');
  assert.equal(hitGuardOutcome(9999), 'none');
  assert.equal(hitGuardOutcome(3001), 'waiting');
  disarmHitGuard(3001);
});

test('V3-1 (d): the same id may re-arm (a re-sample), and without an id calls act on any guard (engine tests)', () => {
  assert.equal(armHitGuard(el, null, point, 4001), true);
  assert.equal(armHitGuard(el, null, { x: 12, y: 10 }, 4001), true, 're-sample of the same attempt re-arms');
  assert.equal(hitGuardOutcome(), 'waiting');
  disarmHitGuard();
  assert.equal(hitGuardOutcome(4001), 'none');
});

// ─── V4-1 (fix round 4): a disarm retires its id (src/engine/hit-guard.ts) ─────
// Ids here are above every id the (d) tests used, as the module state is shared.

test('V4-1 (d): a disarm that arrives before its own aim arms retires the id: the late arm is refused, nothing is armed', () => {
  disarmHitGuard(5001);
  assert.equal(armHitGuard(el, null, point, 5001), false, 'the late aim of a disarmed attempt does not arm');
  assert.equal(hitGuardOutcome(5001), 'none');
  assert.equal(hitGuardOutcome(), 'none', 'no guard of any id is armed');
});

test('V4-1 (d): a retry (newer id) after a retired id arms normally', () => {
  assert.equal(armHitGuard(el, null, point, 5002), true);
  assert.equal(hitGuardOutcome(5002), 'waiting');
  disarmHitGuard(5002);
  assert.equal(hitGuardOutcome(5002), 'none');
});

test('V4-1 (d): a stale disarm of an older id does not block a re-sample of the live attempt', () => {
  assert.equal(armHitGuard(el, null, point, 6002), true);
  disarmHitGuard(6001);
  assert.equal(hitGuardOutcome(6002), 'waiting', 'the stale disarm left the live guard alone');
  assert.equal(armHitGuard(el, null, { x: 11, y: 10 }, 6002), true, 're-sample of the live attempt re-arms');
  assert.equal(hitGuardOutcome(6002), 'waiting');
  disarmHitGuard(6002);
  assert.equal(armHitGuard(el, null, point, 6002), false, 'once disarmed, that id never arms again');
});

// ─── V4-2 (fix round 4): an unconfirmed press has its own likely cause ───────

const { withDiagnosis } = await import('../src/actions/diagnosis.ts');
const { trackTab, untrackTab } = await import('../src/actions/network.ts');

function unconfirmed(evidence) {
  return {
    success: false,
    code: 'POSTCONDITION_NOT_MET',
    error: 'Pressed button "Save", but the press was not seen reaching it and the page showed no effect, so the click is not confirmed.',
    data: {
      summary: 'Pressed button "Save", but the press was not seen reaching it and the page showed no effect, so the click is not confirmed.',
      evidence,
    },
  };
}

test('V4-2: pressUnseen on an idle, tracked page is press_unconfirmed, never "not on this page"', async () => {
  const ctx = context();
  trackTab(ctx.tabId);
  try {
    engineHandler = (op) => (op === 'busyState' ? { readyState: 'complete', indicator: null } : { ok: true });
    const out = await withDiagnosis('click', ctx, unconfirmed({ pressUnseen: true, clickDispatched: true }));
    assert.equal(out.data.evidence.likelyCause, 'press_unconfirmed');
    assert.doesNotMatch(out.data.summary, /not on this page/);
    assert.match(out.data.summary, /no effect that confirms it reached the element/);
    // Without pressUnseen the same idle page still means the element is missing.
    const plain = await withDiagnosis('click', ctx, unconfirmed({}));
    assert.equal(plain.data.evidence.likelyCause, 'not_on_page');
    assert.match(plain.data.summary, /not on this page/);
  } finally {
    untrackTab(ctx.tabId);
  }
});

test('V4-2: pressUnseen with no network view (unknown) is press_unconfirmed; a loading page keeps its own cause', async () => {
  engineHandler = (op) => (op === 'busyState' ? { readyState: 'complete', indicator: null } : { ok: true });
  const untracked = await withDiagnosis('click', context(), unconfirmed({ pressUnseen: true }));
  assert.equal(untracked.data.evidence.likelyCause, 'press_unconfirmed');
  engineHandler = (op) => (op === 'busyState' ? { readyState: 'loading', indicator: null } : { ok: true });
  const ctx = context();
  trackTab(ctx.tabId);
  try {
    const loading = await withDiagnosis('click', ctx, unconfirmed({ pressUnseen: true }));
    assert.equal(loading.data.evidence.likelyCause, 'downloading');
  } finally {
    untrackTab(ctx.tabId);
  }
});

test.after(async () => {
  // Let every fake tab go, so no per-tab timer keeps the test process alive (as in perf-wave1-fix2.test.mjs).
  const { markDetached } = await import('../src/actions/input.ts');
  for (let tabId = 300; tabId < nextTab; tabId++) markDetached(tabId);
});
