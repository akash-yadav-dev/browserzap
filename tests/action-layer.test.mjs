/**
 * The extension's action layer under a fake page (a recording engine stand-in) and a recording CDP stub: what a click, a
 * drag and a text selection do before, during and after the trusted press, how the page-side hit guard follows the
 * attempt, how the site-error check is concluded, how approvals and panel runs are broadcast and held, and how the
 * emulation clears and the finish wait are bounded.
 *
 * - R2-01: the moving-target re-sample re-arms the hit guard where the press goes, and every refusal before the press
 *   disarms it (input.ts, with a fake engine and a recording CDP stub);
 * - R2-09: the site-error check is retried on its own whenever the joint conclude call fails, with main's 3 s bound;
 * - R2-02: approvals and panel run changes are broadcast urgently; an ended panel run drops its pending approvals;
 * - R2-07: each emulation clear is bounded at 2 s; the wait for a running finish is bounded and cancellable;
 * - SEC-C1: a press steps the overlay parts aside first;
 * - V3-1 / V4-1 / V4-2: guard ids, the strict reading after the press, the in-page guard (src/engine/hit-guard.ts, with a
 *   stand-in `window`), and the cause named for an unconfirmed press;
 * - approval hold: the first-call hold in approvals.ts (B7, D-B12).
 *
 * The engine-side halves (hit guard re-arm/disarm in a real page, R2-05 near-miss measuring, R2-06 walk skip) need a
 * real DOM and are in tests/e2e/hit-guard.e2e.mjs, tests/e2e/change-report.e2e.mjs and tests/e2e/duplicates.e2e.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { underClock } from './helpers/clock.mjs';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

// ─── A minimal chrome stand-in ───────────────────────────────────────────────

const listeners = new Map();
function chromeEvent(name) {
  return {
    addListener: (fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
    removeListener: () => {},
    hasListener: () => false,
  };
}
function loose(prefix) {
  return new Proxy(function stub() {}, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (Object.hasOwn(target, key)) return target[key];
      if (key.startsWith('on')) return (target[key] = chromeEvent(`${prefix}.${key}`));
      if (key === 'lastError') return undefined;
      return (target[key] = loose(`${prefix}.${key}`));
    },
    apply: () => Promise.resolve(undefined),
  });
}

/** Every engine call, in order: [op, args]. */
let engineCalls = [];
let engineHandler = () => ({ ok: true });
/** What `pressTarget` says when a test's handler does not: no control lies under either point. */
const NOTHING_UNDER = { ok: true, start: null, end: null, same: false };
/** Every CDP command, in order: [method, params]. `cdpHandler` returning undefined answers `{}` at once. */
let cdpCalls = [];
/** Yields and presses in the order they were sent, across both lists above. */
let sent = [];
let cdpHandler = () => undefined;
const notifications = [];
/** Every `chrome.storage.local.set` payload. */
const storageWrites = [];

const chromeStub = loose('chrome');
Object.assign(chromeStub, {
  scripting: {
    executeScript: async ({ args }) => {
      engineCalls.push([args?.[0], args?.[1] ?? {}]);
      if (args?.[0] === 'cursor' && args[1]?.phase === 'yield') sent.push('yield asked');
      const result = await engineHandler(args?.[0], args?.[1] ?? {});
      return [{ result: args?.[0] === 'pressTarget' && result?.ok && !('same' in result) ? NOTHING_UNDER : result }];
    },
  },
  storage: {
    local: { get: async () => ({}), set: async (v) => { storageWrites.push(v); } },
    session: { get: async () => ({}), set: async () => {} },
    onChanged: chromeEvent('storage.onChanged'),
  },
  notifications: { create: (id) => notifications.push(['create', id]), clear: async (id) => { notifications.push(['clear', id]); return true; } },
  debugger: {
    onEvent: chromeEvent('chrome.debugger.onEvent'),
    onDetach: chromeEvent('chrome.debugger.onDetach'),
    getTargets: async () => Array.from({ length: 400 }, (_, tabId) => ({ tabId, type: 'page', id: 'main' })),
    attach: (_t, _v, cb) => cb?.(),
    detach: (_t, cb) => cb?.(),
    sendCommand: (_t, method, params, cb) => {
      cdpCalls.push([method, params]);
      if (params?.type === 'mousePressed') sent.push('pressed');
      if (cdpHandler(method, params) === 'hang') return;
      cb?.({});
    },
  },
});
globalThis.chrome = chromeStub;

// The in-page hit guard (V3-1 (d) below) only needs `window` to add and remove its capture listeners.
globalThis.window ??= { addEventListener: () => {}, removeEventListener: () => {} };

const { clickResolved, trustedClickPoint, STABLE_BUDGET_MS } = await import('../src/actions/input.ts');
const { doDrag } = await import('../src/pointer/actions.ts');
const { doSelectText } = await import('../src/selection/actions.ts');
const { doPressKey } = await import('../src/actions/keyboard.ts');
const { concludeReads, siteErrorOn, SITE_ERROR_TIMEOUT_MS } = await import('../src/actions/site.ts');
const { createApprovals } = await import('../src/background/approvals.ts');
const { createWorkflowPanel } = await import('../src/background/workflow-panel.ts');
const { resetViewport } = await import('../src/actions/emulation.ts');
const guardModule = await import('../src/engine/hit-guard.ts');

const flush = () => new Promise((r) => setImmediate(r));
const never = () => new Promise(() => {});
let nextTab = 100;

function context() {
  return { tabId: nextTab++, signal: new AbortController().signal, allowedOrigins: null, timings: {}, approve: async () => ({ status: 'approved' }), challengeCleared: () => false };
}
const target = () => ({ ref: 'r1', role: 'button', name: 'Choose green', point: { x: 100, y: 50 } });
const presses = () => cdpCalls.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed');
const disarms = () => engineCalls.filter(([op, a]) => op === 'hitGuard' && a.disarm === true);
const resamples = () => engineCalls.filter(([op]) => op === 'hitCheck');

function reset() {
  engineCalls = [];
  cdpCalls = [];
  sent = [];
  cdpHandler = () => undefined;
}

// ─── R2-01: re-arm on every re-sample, disarm on every refusal ───────────────

test('R2-01: a moving target is re-sampled with guard: true at the last measured point, and pressed there', async () => {
  reset();
  const points = [{ x: 110, y: 50 }, { x: 120, y: 50 }, { x: 120, y: 50 }];
  let sample = 0;
  engineHandler = (op) => {
    if (op === 'aimAndCheck') return { ok: true, mutations: 3, check: { ok: true, point: { x: 105, y: 50 }, moved: true, mutations: 3 } };
    if (op === 'hitCheck') {
      const point = points[Math.min(sample, points.length - 1)];
      const moved = sample < 1;
      sample += 1;
      return { ok: true, point, moved, mutations: 3 };
    }
    if (op === 'hitGuard') return { ok: true, outcome: 'hit' };
    return { ok: true };
  };
  const out = await clickResolved(context(), target());
  assert.equal(out.via, 'trusted');
  const checks = resamples();
  assert.ok(checks.length >= 2, `re-sampled (${checks.length})`);
  for (const [, args] of checks) assert.equal(args.guard, true, `every re-sample re-arms the guard: ${JSON.stringify(args)}`);
  // Each re-sample measures from the previous sample's point.
  assert.deepEqual(checks[0][1].point, { x: 105, y: 50 });
  assert.deepEqual(checks[1][1].point, { x: 110, y: 50 });
  const pressed = presses();
  assert.equal(pressed.length, 1);
  // The press goes to the last re-sample's point, which is where that sample armed the guard.
  assert.deepEqual({ x: pressed[0][1].x, y: pressed[0][1].y }, { x: 120, y: 50 });
  assert.equal(disarms().length, 0, 'a press that was sent is not disarmed');
});

test('R2-01: "kept moving" is refused with nothing pressed, and the guard is disarmed', async (t) => {
  reset();
  let x = 100;
  engineHandler = (op) => {
    if (op === 'aimAndCheck') return { ok: true, check: { ok: true, point: { x, y: 50 }, moved: true, mutations: 1 } };
    if (op === 'hitCheck') { x += 7; return { ok: true, point: { x, y: 50 }, moved: true, mutations: 1 }; }
    return { ok: true, outcome: 'none' };
  };
  const started = Date.now();
  await underClock(t, () => assert.rejects(clickResolved(context(), target()), (err) => {
    assert.equal(err.code, 'TARGET_NOT_INTERACTABLE');
    assert.match(err.message, /kept moving/);
    return true;
  }));
  assert.ok(Date.now() - started < STABLE_BUDGET_MS + 1000, 'bounded by the stable budget');
  await flush();
  assert.equal(presses().length, 0, 'nothing pressed');
  assert.equal(disarms().length, 1, 'hitGuard { disarm: true } sent once');
  // The disarm comes after the last re-sample that armed the guard.
  const lastArm = engineCalls.findLastIndex(([op]) => op === 'hitCheck');
  const disarm = engineCalls.findIndex(([op, a]) => op === 'hitGuard' && a.disarm === true);
  assert.ok(disarm > lastArm, 'disarm after the last arm');
});

test('R2-01: a first-check failure (covered) is refused and disarmed', async () => {
  reset();
  engineHandler = (op) => {
    if (op === 'aimAndCheck') return { ok: true, check: { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: 'button "Choose green" is covered by div.' } };
    return { ok: true, outcome: 'none' };
  };
  await assert.rejects(clickResolved(context(), target()), (err) => err.code === 'TARGET_NOT_INTERACTABLE');
  await flush();
  assert.equal(presses().length, 0);
  assert.equal(disarms().length, 1);
});

test('R2-01: a re-sample that fails (covered mid-move) is refused and disarmed', async () => {
  reset();
  engineHandler = (op) => {
    if (op === 'aimAndCheck') return { ok: true, check: { ok: true, point: { x: 100, y: 50 }, moved: true, mutations: 1 } };
    if (op === 'hitCheck') return { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: 'covered' };
    return { ok: true, outcome: 'none' };
  };
  await assert.rejects(clickResolved(context(), target()), (err) => err.code === 'TARGET_NOT_INTERACTABLE');
  await flush();
  assert.equal(presses().length, 0);
  assert.equal(disarms().length, 1);
});

test('R2-01: an aim that does not answer is refused with TIMEOUT, nothing pressed, and the guard is disarmed', async (t) => {
  reset();
  engineHandler = (op) => (op === 'aimAndCheck' ? never() : { ok: true, outcome: 'none' });
  // The 1.5 s aim limit passes on a mock clock; it still has to fire for the call to end.
  await underClock(t, () => assert.rejects(clickResolved(context(), target()), (err) => {
    assert.equal(err.code, 'TIMEOUT');
    return true;
  }));
  await flush();
  assert.equal(presses().length, 0);
  assert.equal(disarms().length, 1, 'the late aim may still arm the guard, so it is disarmed');
});

test('R2-01: an offset click (no re-check) sends no disarm when its aim times out', async (t) => {
  reset();
  engineHandler = (op) => (op === 'aimAndCheck' ? never() : { ok: true, outcome: 'none' });
  await underClock(t, () => assert.rejects(clickResolved(context(), target(), 'click', false), (err) => err.code === 'TIMEOUT'));
  await flush();
  assert.equal(disarms().length, 0);
});

// ─── R2-09: the site-error check is always retried, with main's bound ───────

test('R2-09: SITE_ERROR_TIMEOUT_MS is main\'s 3 s', () => {
  assert.equal(SITE_ERROR_TIMEOUT_MS, 3000);
});

test('R2-09: a failed joint conclude without a report (a navigating click) still asks the site-error check', async (t) => {
  reset();
  const site = { kind: 'app-error', status: null, title: 'Something went wrong' };
  engineHandler = (op) => {
    if (op === 'conclude') return never();
    if (op === 'siteError') return { ok: true, siteError: site };
    return { ok: true };
  };
  const out = await underClock(t, () => concludeReads(nextTab++, false));
  assert.deepEqual(out.site, site, 'the site error is found on its own');
  assert.equal(out.report, null);
  assert.deepEqual(engineCalls.map(([op]) => op), ['conclude', 'siteError']);
});

test('R2-09: the site-error check alone waits up to 3 s (a slow error page answering at ~1.2 s is reported)', async (t) => {
  reset();
  const site = { kind: 'app-error', status: null, title: 'Broken' };
  engineHandler = (op) => {
    if (op === 'conclude') return never();
    if (op === 'siteError') return new Promise((r) => setTimeout(() => r({ ok: true, siteError: site }), 1200));
    return { ok: true };
  };
  // Mock clock (setTimeout and Date): the limits fire at their exact mock times, so the bounds below are exact.
  const started = Date.now();
  const out = await underClock(t, () => concludeReads(nextTab++, true));
  assert.deepEqual(out.site, site);
  assert.ok(Date.now() - started < 2500);
  // And siteErrorOn alone gives up at ~3 s, never hangs.
  engineHandler = () => never();
  const t0 = Date.now();
  assert.equal(await underClock(t, () => siteErrorOn(nextTab++)), null);
  const took = Date.now() - t0;
  assert.ok(took >= 2900 && took < 4000, `siteErrorOn bounded at 3 s (${took} ms)`);
});

test('R2-09: a joint conclude that answers is used as is (no second call)', async () => {
  reset();
  engineHandler = (op) => (op === 'conclude' ? { ok: true, siteError: null, report: null } : { ok: true });
  const out = await concludeReads(nextTab++, false);
  assert.equal(out.site, null);
  assert.deepEqual(engineCalls.map(([op]) => op), ['conclude']);
});

// ─── R2-02: urgent broadcasts, ended run drops its approvals ────────────────

function approvalsWithSpy() {
  const broadcasts = [];
  const api = createApprovals({ addLog: (e) => e, broadcastState: (urgent) => broadcasts.push(urgent) });
  return { ...api, broadcasts };
}
const request = { fingerprint: 'button|send order', origin: 'http://shop.test', summary: 'Click button "Send order"', risk: 'consequential' };

test('R2-02: a new approval and a decision broadcast urgently', async () => {
  const a = approvalsWithSpy();
  const first = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  assert.equal(first.status, 'pending');
  assert.deepEqual(a.broadcasts, [true], 'new request: urgent');
  a.decideApproval('panel', first.approvalId, true);
  assert.deepEqual(a.broadcasts, [true, true], 'decision: urgent');
});

test('R2-02: dropApprovals removes only that session\'s records, wakes waiters, broadcasts urgently', async () => {
  const a = approvalsWithSpy();
  const panelApproval = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  const agentApproval = await a.makeApprover({ id: 'agent-1', name: 'Agent' }, new AbortController().signal)(request);
  a.broadcasts.length = 0;
  // A waiter on the panel approval (the call that comes back with its approvalId waits up to APPROVAL_HOLD_MS).
  const started = Date.now();
  const waiting = a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request, panelApproval.approvalId);
  await flush();
  a.dropApprovals('panel');
  const woke = await waiting;
  assert.ok(Date.now() - started < 1000, 'the waiter woke at once');
  assert.notEqual(woke.status, 'approved');
  assert.deepEqual(a.broadcasts, [true]);
  assert.equal(a.approvalsFor('panel').length, 0, 'panel approval gone');
  assert.equal(a.approvalsFor('agent-1').length, 1, 'the agent\'s approval is untouched');
  assert.equal(a.approvalsFor('agent-1')[0].id, agentApproval.approvalId);
  assert.ok(notifications.some(([k, id]) => k === 'clear' && id === `approval-${panelApproval.approvalId}`));
  // A dropped approval can no longer be approved into use.
  a.decideApproval('panel', panelApproval.approvalId, true);
  const again = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request, panelApproval.approvalId);
  assert.equal(again.status, 'pending', 'a fresh request, not an approval');
  assert.notEqual(again.approvalId, panelApproval.approvalId);
});

test('SEC-H9: an expired approval cannot be decided, and "Always allow" is never written from it', async () => {
  const a = approvalsWithSpy();
  const first = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  assert.equal(first.status, 'pending');
  storageWrites.length = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60 * 1000;
  try {
    a.decideApproval('panel', first.approvalId, true, true);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(storageWrites, [], 'nothing remembered from a stale card');
  assert.equal(a.approvals.has(first.approvalId), false, 'the stale record is gone');
  const again = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request, first.approvalId);
  assert.notEqual(again.status, 'approved', 'the stale approval cannot be used');
});

test('a call cancelled while the permissions are read leaves no approval behind', async () => {
  const a = approvalsWithSpy();
  const cancel = new AbortController();
  const asking = a.makeApprover({ id: 'panel', name: 'Panel' }, cancel.signal)(request);
  cancel.abort();
  a.dropApprovals('panel');
  assert.notEqual((await asking).status, 'approved');
  assert.equal(a.approvals.size, 0, 'no card is left for a run that ended');
});

test('R2-02: a drop with nothing pending does not broadcast', () => {
  const a = approvalsWithSpy();
  a.dropApprovals('panel');
  assert.deepEqual(a.broadcasts, []);
});

test('R2-02: the panel feed marks status changes urgent and calls runEnded once per ended run', () => {
  const changed = [];
  let ended = 0;
  const panel = createWorkflowPanel({ send: () => {}, connected: () => true, changed: (u) => changed.push(u), runEnded: () => { ended += 1; }, log: () => {} });
  const ev = (data) => panel.onBridge({ type: 'panel_event', data });
  ev({ runId: 'r1', status: 'running', step: 1 });
  ev({ runId: 'r1', status: 'running', step: 2 });
  ev({ runId: 'r1', status: 'waiting', step: 2 });
  ev({ runId: 'r1', status: 'cancelled', step: 2 });
  ev({ runId: 'r1', status: 'cancelled', step: 2 });
  assert.deepEqual(changed, [true, false, true, true, false]);
  assert.equal(ended, 1, 'cancelled calls runEnded once');
  ev({ runId: 'r2', status: 'running' });
  ev({ runId: 'r2', status: 'failed' });
  ev({ runId: 'r3', status: 'completed' });
  assert.equal(ended, 3, 'failed and completed end runs too');
  assert.deepEqual(changed.slice(5), [true, true, true]);
});

// ─── R2-07: bounded clears, bounded and cancellable finish wait ─────────────

test('R2-07: resetViewport with CDP clears that never answer returns in ~2 s in all, however many clears there are', async (t) => {
  reset();
  cdpHandler = (method) => (method.startsWith('Emulation.') ? 'hang' : undefined);
  const started = Date.now();
  const out = await underClock(t, () => resetViewport(nextTab++, true));
  const took = Date.now() - started;
  const clears = cdpCalls.filter(([m]) => m.startsWith('Emulation.')).length;
  assert.ok(clears >= 3, 'every clear was sent, none waited for the one before it');
  assert.ok(took >= 1900, `the clears waited their bound (${took} ms for ${clears})`);
  // Before phase 3b-2 the clears went one after the other and this was clears x 2 s; the bound is now one limit.
  assert.ok(took < 2000 + 1500, `all clears are bounded together at ~2 s (${took} ms for ${clears})`);
  assert.equal(out.wasActive, false);
});

/**
 * waitForFinish is internal to the service worker (not exported; the worker cannot be imported here). Its source is
 * taken from the file and run on its own, so the bound and the cancel are tested as written.
 */
function loadWaitForFinish() {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'background', 'calls.ts'), 'utf8');
  const bound = src.match(/const FINISH_WAIT_MS = ([\d_]+);/);
  const fn = src.match(/function waitForFinish\([\s\S]*?\r?\n\}\r?\n/);
  assert.ok(bound && fn, 'calls.ts defines FINISH_WAIT_MS and waitForFinish');
  return { src, ms: Number(bound[1].replace(/_/g, '')), source: fn[0] };
}

test('R2-07: the finish wait is bounded at 15 s and a cancel ends it at once', async (t) => {
  const { ms, source } = loadWaitForFinish();
  assert.equal(ms, 15_000);
  const ts = (await import('typescript')).default;
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const waitForFinish = new Function('FINISH_WAIT_MS', `${js}\nreturn waitForFinish;`)(ms);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Never settles: TIMEOUT at 15 s, not before.
  let outcome = null;
  void waitForFinish(new Promise(() => {}), new AbortController().signal).then((o) => { outcome = o; });
  t.mock.timers.tick(14_999);
  await flush();
  assert.equal(outcome, null, 'still waiting at 14.999 s');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(outcome, 'timeout');

  // A cancel during the wait answers at once.
  const controller = new AbortController();
  let cancelled = null;
  void waitForFinish(new Promise(() => {}), controller.signal).then((o) => { cancelled = o; });
  t.mock.timers.tick(100);
  controller.abort();
  await flush();
  assert.equal(cancelled, 'cancelled');

  // Already cancelled, a finish that ends, a finish that fails.
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await waitForFinish(new Promise(() => {}), aborted.signal), 'cancelled');
  assert.equal(await waitForFinish(Promise.resolve(), new AbortController().signal), 'done');
  assert.equal(await waitForFinish(Promise.reject(new Error('x')), new AbortController().signal), 'done');
});

test('R2-07: the call is registered for cancel before it waits, and a refused wait replies without acting', () => {
  // waitForFinish lives in calls.ts (the bound is checked there); the handler that calls it stays in service-worker.ts.
  loadWaitForFinish();
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'background', 'service-worker.ts'), 'utf8');
  const handler = src.slice(src.indexOf('async function handleBridgeMessage'));
  // dca672e: the entry carries the session that sent the call, so a finish, an end, a takeover or a cancel of session `a` never
  // stops session `a-b`'s call (ids are only "<session>-<n>", and `a` is a prefix of `a-b`'s ids).
  const registered = handler.search(/inflight\.set\(message\.id, \{ controller, session: sessionId \}\)/);
  const waits = handler.indexOf('waitForFinish(finishingNow, controller.signal)');
  assert.ok(registered > 0 && waits > 0, 'both present');
  assert.ok(registered < waits, 'inflight.set comes before the wait');
  const refusal = handler.slice(waits, waits + 900);
  assert.match(refusal, /inflight\.delete\(message\.id\)/);
  assert.match(refusal, /'CANCELLED'/);
  assert.match(refusal, /'TIMEOUT'/);
  assert.match(refusal, /return;/);
});

// ─── SEC-C1: a press with no aim of its own still lets our overlay parts step aside first ───────────

test('SEC-C1: trustedClickPoint asks the page to step Stop, the card and Done aside before it presses', async () => {
  reset();
  engineHandler = () => ({ ok: true });
  await trustedClickPoint(nextTab++, { x: 40, y: 60 });
  const order = [];
  for (const [op, args] of engineCalls) if (op === 'cursor' && args.phase === 'yield') order.push('yield');
  assert.deepEqual(engineCalls.find(([op]) => op === 'cursor')[1], { phase: 'yield', points: [{ x: 40, y: 60 }] });
  assert.equal(order.length, 1);
  assert.equal(presses().length, 1);
  const yieldAt = engineCalls.findIndex(([op, a]) => op === 'cursor' && a.phase === 'yield');
  assert.equal(yieldAt, 0, 'the yield is the first thing the page is asked');
});

test('SEC-C1: when the page does not confirm the step-aside, nothing is pressed', async () => {
  reset();
  engineHandler = () => ({ ok: false, code: 'TIMEOUT', message: 'no answer' });
  await assert.rejects(trustedClickPoint(nextTab++, { x: 40, y: 60 }));
  assert.equal(presses().length, 0, 'a press that could land on Stop is never sent');
  engineHandler = () => ({ ok: true });
});

// The cursor's glide to a visible target also yields, so only a target the person cannot see (hidden) shows whether the
// press path asks by itself: the call sites in the drag and the text selection (SEC-C1).
const hiddenTarget = () => ({ ref: 'r1', role: 'textbox', name: 'Probe', point: { x: 120, y: 60 }, hidden: true, risk: 'reversible' });
const pressKit = () => ({
  checkPage: async () => ({ origin: 'http://site.test' }),
  settle: async () => ({ settledMs: 0, canvas: null, watchMs: 0 }),
  resolve: async () => hiddenTarget(),
  targetWait: () => 0,
  gate: () => {},
  approve: async () => {},
  describe: (r) => `${r.role} "${r.name}"`,
  caveat: () => '',
});
const beforeFirstPress = () => {
  const press = cdpCalls.findIndex(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed');
  assert.ok(press >= 0, 'the mouse was pressed');
  return press;
};
const yieldBeforePress = (start) => {
  const press = beforeFirstPress();
  assert.deepEqual(sent.slice(0, 2), ['yield asked', 'pressed'], 'the yield goes out before the press');
  const yields = engineCalls.filter(([op, a]) => op === 'cursor' && a.phase === 'yield');
  assert.equal(yields.length >= 1, true, 'the page was asked to step Stop, the card and Done aside');
  assert.deepEqual(yields[0][1].points, [start]);
  return press;
};

test('SEC-C1: a drag asks the page to step the overlays aside at its press point before it presses', async () => {
  reset();
  engineHandler = (op) => (op === 'observe' ? { docId: 'd', url: 'http://site.test/', mutations: 0 } : { ok: true });
  await doDrag('id1', context(), { from: { name: 'Probe' }, by: { dx: 40, dy: 0 } }, pressKit());
  yieldBeforePress({ x: 120, y: 60 });
});

test('SEC-C1: a text selection with the mouse asks the page to step the overlays aside at its press point before it presses', async () => {
  reset();
  engineHandler = (op) => {
    if (op === 'selectTextPrepare') return { ok: true, mode: 'range', start: { x: 130, y: 70 }, end: { x: 190, y: 70 } };
    if (op === 'selectTextCheck') return { ok: true, selected: true, fixed: false, selectedChars: 5 };
    return { ok: true };
  };
  await doSelectText('id2', context(), { target: { name: 'Probe' }, text: 'hello' }, pressKit());
  yieldBeforePress({ x: 130, y: 70 });
});

test('SEC-C1: a drag or a text selection the page did not confirm is never pressed', async () => {
  for (const act of [
    () => doDrag('id3', context(), { from: { name: 'Probe' }, by: { dx: 40, dy: 0 } }, pressKit()),
    () => doSelectText('id4', context(), { target: { name: 'Probe' }, text: 'hello' }, pressKit()),
  ]) {
    reset();
    engineHandler = (op, args) => {
      if (op === 'cursor' && args?.phase === 'yield') return { ok: false };
      if (op === 'selectTextPrepare') return { ok: true, mode: 'range', start: { x: 130, y: 70 }, end: { x: 190, y: 70 } };
      if (op === 'observe') return { docId: 'd', url: 'http://site.test/', mutations: 0 };
      return { ok: true };
    };
    await assert.rejects(act(), /did not confirm/);
    assert.equal(presses().length, 0);
  }
  engineHandler = () => ({ ok: true });
});

// ─── What lies under the pointer is judged, not only the named target (F3) ───────────────────────────────────────────

const control = (over = {}) => ({ ref: 'r9', role: 'button', name: 'Delete account', risk: 'destructive', draggable: false, ...over });

test('a drag that starts and ends on a risky control is a click on it: it asks, and says so in its result', async () => {
  reset();
  const asked = [];
  engineHandler = (op) => {
    if (op === 'observe') return { docId: 'd', url: 'http://site.test/', mutations: 0 };
    if (op === 'pressTarget') return { ok: true, start: control(), end: control(), same: true };
    return { ok: true };
  };
  const kit = { ...pressKit(), approve: async (_ctx, request) => { asked.push(request); } };
  const result = await doDrag('d1', context(), { from: { name: 'Probe' }, by: { dx: 0, dy: 0 } }, kit);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].risk, 'destructive');
  assert.match(asked[0].summary, /Click button "Delete account"/);
  assert.equal(result.data.evidence.risk, 'destructive');
  // Refused: nothing is pressed.
  reset();
  await assert.rejects(doDrag('d2', context(), { from: { name: 'Probe' }, by: { dx: 0, dy: 0 } }, { ...kit, approve: async () => { throw new Error('denied'); } }), /denied/);
  assert.equal(presses().length, 0);
});

test('a drag whose end changed while the person was deciding is not made', async () => {
  reset();
  let looks = 0;
  engineHandler = (op) => {
    if (op === 'pressTarget') { looks += 1; return { ok: true, start: null, end: control({ name: looks === 1 ? 'Move to trash' : 'Delete everything' }), same: false }; }
    return { ok: true, docId: 'd', url: 'http://site.test/', mutations: 0 };
  };
  await assert.rejects(doDrag('d3', context(), { from: { name: 'Probe' }, by: { dx: 40, dy: 0 } }, pressKit()), /changed while waiting/);
  assert.equal(presses().length, 0);
});

test('selecting the words on a risky control never presses it', async () => {
  reset();
  engineHandler = (op) => {
    if (op === 'selectTextPrepare') return { ok: true, mode: 'range', start: { x: 130, y: 70 }, end: { x: 190, y: 70 } };
    if (op === 'pressTarget') return { ok: true, start: control({ name: 'Pay now', risk: 'financial' }), end: control({ name: 'Pay now', risk: 'financial' }), same: true };
    if (op === 'selectTextCheck') return { ok: true, selected: true, fixed: true, selectedChars: 7 };
    return { ok: true };
  };
  const result = await doSelectText('s1', context(), { target: { name: 'Probe' }, text: 'Pay now' }, pressKit());
  assert.equal(presses().length, 0, 'no mouse press');
  assert.equal(result.data.evidence.method, 'set');
});

// ─── Typing several lines: each one is judged where it lands (F1) ────────────────────────────────────────────────────

/** Types `text`; `contexts(key, enters)` answers each look at the focused field. Returns the result and what was typed. */
async function typeLines(text, contexts, over = {}) {
  reset();
  const { get } = chromeStub.tabs;
  chromeStub.tabs.get = async (id) => ({ id, url: 'http://site.test/', title: '', active: true, status: 'complete' });
  let out = '';
  let enters = 0;
  cdpHandler = (method, p) => {
    if (method !== 'Input.dispatchKeyEvent' && method !== 'Input.insertText') return undefined;
    if (method === 'Input.insertText') out += p.text;
    else if (p.type === 'keyDown' && p.key === 'Enter') { out += '\n'; enters += 1; } else if (p.type === 'keyDown' && p.text) out += p.text;
    return undefined;
  };
  engineHandler = (op, args) => {
    if (op === 'keyContext') return { ok: true, docId: 'd', url: 'http://site.test/', focused: true, risk: 'reversible', ...contexts(args.key, enters) };
    if (op === 'observe') return { ok: true, docId: 'd', url: 'http://site.test/', mutations: 0 };
    return { ok: true };
  };
  const asked = [];
  const ctx = { ...context(), approve: async (request) => { asked.push(request); return { status: 'approved', by: 'bypass' }; }, ...over };
  try {
    return { result: await doPressKey('k1', ctx, { text }), out: () => out, asked };
  } catch (error) {
    return { error, out: () => out, asked };
  } finally {
    engineHandler = () => ({ ok: true });
    chromeStub.tabs.get = get;
  }
}
const submits = { role: 'button', name: 'Send', fingerprint: 'button|send', action: 'submits' };

test('typing stops when an Enter moves the focus to a password field, and the rest is not typed', async () => {
  const { result, out } = await typeLines('ana\nhunter2', (_key, enters) => (enters ? { sensitive: 'password field' } : {}), { bypass: { active: true } });
  assert.equal(result.success, false);
  assert.equal(result.code, 'POSTCONDITION_NOT_MET', 'never a code a workflow retries');
  assert.equal(out(), 'ana\n');
  assert.equal(result.data.evidence.typedChars, 4);
  assert.equal(result.data.evidence.lineBreaks, 1);
  assert.ok(!JSON.stringify(result).includes('hunter2'));
});

test('typing stops before an Enter that would now submit, press something else, or act in a new page', async () => {
  const submitting = await typeLines('one\ntwo\nthree', (key, enters) => (key === 'Enter' && enters === 1 ? { submits, risk: 'external_side_effect' } : {}), { bypass: { active: true } });
  assert.equal(submitting.result.code, 'POSTCONDITION_NOT_MET');
  assert.equal(submitting.out(), 'one\ntwo');
  const moved = await typeLines('one\ntwo', (_key, enters) => (enters ? { docId: 'other' } : {}));
  assert.equal(moved.out(), 'one\n');
  assert.match(moved.result.data.summary, /page moved on/);
  const lost = await typeLines('one\ntwo', (_key, enters) => (enters ? { focused: false } : {}));
  assert.equal(lost.out(), 'one\n');
});

test('a line break that submits is only allowed as the last character, in bypass mode', async () => {
  const at = () => ({ submits, risk: 'external_side_effect' });
  const last = await typeLines('shoes\n', at, { bypass: { active: true } });
  assert.equal(last.result.success, true, last.result?.data.summary);
  assert.equal(last.out(), 'shoes\n');
  assert.equal(last.result.data.evidence.risk, 'external_side_effect');
  assert.equal(last.asked.length, 1, 'Block still gets its say');
  for (const [text, over] of [['shoes\nnow', { bypass: { active: true } }], ['shoes\n\n', { bypass: { active: true } }], ['shoes\n', {}]]) {
    const refused = await typeLines(text, at, over);
    assert.equal(refused.error?.code, 'INVALID_ARGUMENT', JSON.stringify(text));
    assert.equal(refused.out(), '', 'nothing was typed');
    assert.equal(refused.asked.length, 0);
  }
});

test('words typed at a risky button are refused, in bypass mode too: every space would press it', async () => {
  const { error, out, asked } = await typeLines('delete all of it', (key) => (key === 'Space' ? { submits: { ...submits, name: 'Delete account', action: 'presses' }, risk: 'destructive' } : {}), { bypass: { active: true } });
  assert.equal(error?.code, 'INVALID_ARGUMENT');
  assert.equal(out(), '');
  assert.equal(asked.length, 0);
});

test('typing several lines in a normal editor goes through', async () => {
  const { result, out } = await typeLines('Dear Ana,\n\nThank you.', () => ({}));
  assert.equal(result.success, true, result.data.summary);
  assert.equal(out(), 'Dear Ana,\n\nThank you.');
  assert.equal(result.data.evidence.lineBreaks, 2);
  const cancelled = new AbortController();
  cancelled.abort();
  const stopped = await typeLines('one\ntwo', () => ({}), { signal: cancelled.signal });
  assert.equal(stopped.out(), '', 'a cancelled call types nothing');
});

test('Block on deleting also stops a control that is judged as a payment', async () => {
  const read = chromeStub.storage.local.get;
  chromeStub.storage.local.get = async () => ({ bz_permissions: { categories: { delete: 'block' } } });
  for (const fn of listeners.get('storage.onChanged') ?? []) fn({ bz_permissions: { newValue: { categories: { delete: 'block' } } } }, 'local');
  try {
    const approve = approvalsWithSpy().makeApprover({ id: 'agent-9', name: 'Agent' }, new AbortController().signal);
    const ask = (name) => approve({ fingerprint: `button|${name}`, origin: 'http://shop.test', summary: `Click button "${name}"`, risk: 'financial' });
    assert.equal((await ask('remove payment method')).status, 'blocked');
    assert.equal((await ask('pay now')).status, 'pending', 'a plain payment still asks');
  } finally {
    chromeStub.storage.local.get = read;
    for (const fn of listeners.get('storage.onChanged') ?? []) fn({ bz_permissions: { newValue: undefined } }, 'local');
  }
});

test('a cancelled call never takes away the approval of a live one', async () => {
  const a = approvalsWithSpy();
  const live = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  const dead = new AbortController();
  dead.abort();
  await a.makeApprover({ id: 'panel', name: 'Panel' }, dead.signal)(request);
  assert.equal(a.approvals.get(live.approvalId)?.status, 'pending', 'the live request still waits for the person');
});

// ─── Guard ids, the strict reading after the press, the in-page guard (perf wave 1, fix round 3) ───
// The same stub, `context()`, `target()`, `presses()`, `reset()` and tab counter as above; a click attempt's engine calls
// are what the checks below read.

const guardCalls = () => engineCalls.filter(([op, a]) => op === 'aimAndCheck' || op === 'hitCheck' || op === 'hitGuard' || (op === 'conclude' && a.guard));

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

// ─── The first-call approval hold (B7) ───────────────────────────────────────
// This section sits in its own block: its helpers (approvalsUnderTest, session, request, flush) are its own and do not touch
// the ones above.
{
const { createApprovals, FIRST_APPROVAL_HOLD_MS } = await import('../src/background/approvals.ts');

function approvalsUnderTest() {
  const log = [];
  const api = createApprovals({ addLog: (e) => { log.push(e); return e; }, broadcastState: () => {} });
  return { ...api, log };
}
const session = (id = 's1') => ({ id, name: 'Agent' });
const request = { fingerprint: 'button|send order', origin: 'http://shop.test', summary: 'Click button "Send order"', risk: 'consequential' };
const flush = () => new Promise((r) => setImmediate(r));

test('approval hold: without a watched panel nothing changes (pending at once)', async () => {
  const a = approvalsUnderTest();
  const started = Date.now();
  const out = await a.makeApprover(session(), new AbortController().signal)(request);
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 200);
});

test('approval hold: the person approves during the hold; the same call goes ahead, single use', async () => {
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal, { watched: () => true });
  const result = approver(request);
  await flush();
  const [pending] = a.approvalsFor('s1');
  assert.ok(pending, 'the panel lists it during the hold');
  a.decideApproval('s1', pending.id, true);
  assert.deepEqual(await result, { status: 'approved', by: 'person' });
  assert.equal(a.approvalsFor('s1').length, 0, 'single use: gone after approving');
});

test('approval hold: the agent cannot approve itself during the hold', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = approvalsUnderTest();
  const controller = new AbortController();
  const approver = a.makeApprover(session(), controller.signal, { watched: () => true });
  const first = approver(request);
  await flush();
  const [pending] = a.approvalsFor('s1');
  // 1. A decision for another session, or a second agent session, is ignored.
  a.decideApproval('s2', pending.id, true);
  assert.equal(a.approvals.get(pending.id).status, 'pending');
  const other = a.makeApprover(session('s2'), controller.signal);
  const otherTry = other(request, pending.id);
  // 2. The same agent re-sending the call with the id it guessed does not approve it either: it waits too.
  const sameTry = approver(request, pending.id);
  await flush();
  assert.equal(a.approvals.get(pending.id).status, 'pending');
  // 3. A fresh request from the agent supersedes the held one and wakes it, as `pending`, never `approved`.
  const superseding = approver({ ...request, fingerprint: 'button|send it now' });
  await flush();
  t.mock.timers.tick(FIRST_APPROVAL_HOLD_MS + 20_000);
  await flush();
  const outcomes = await Promise.all([first, otherTry, sameTry, superseding]);
  assert.ok(outcomes.every((o) => o.status !== 'approved'), JSON.stringify(outcomes));
  assert.equal(outcomes[0].status, 'pending');
});

test('approval hold: an unanswered hold ends with pending after FIRST_APPROVAL_HOLD_MS and the approval stays open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = approvalsUnderTest();
  const result = a.makeApprover(session(), new AbortController().signal, { watched: () => true })(request);
  await flush();
  let settled = false;
  result.then(() => { settled = true; });
  t.mock.timers.tick(FIRST_APPROVAL_HOLD_MS - 10);
  await flush();
  assert.equal(settled, false, 'still holding just before the end');
  t.mock.timers.tick(20);
  const out = await result;
  assert.equal(out.status, 'pending');
  assert.ok(out.approvalId);
  assert.equal(a.approvalsFor('s1').length, 1, 'the person can still approve it on the page card');
  assert.equal(FIRST_APPROVAL_HOLD_MS, 8000);
});

test('approval hold: a cancelled call ends the hold at once', async () => {
  const a = approvalsUnderTest();
  const controller = new AbortController();
  const started = Date.now();
  const result = a.makeApprover(session(), controller.signal, { watched: () => true })(request);
  await flush();
  controller.abort();
  const out = await result;
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 500);
});

// Was a todo (T1 finding, D-B12); fixed by a051c49 (R1-16): the hold re-checks watched() every 250 ms.
test('approval hold: closing the side panel during the hold ends it', async () => {
  const a = approvalsUnderTest();
  let open = true;
  setTimeout(() => { open = false; }, 300);
  const started = Date.now();
  const out = await a.makeApprover(session(), new AbortController().signal, { watched: () => open })(request);
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 1500, `held ${Date.now() - started} ms after the panel closed at 300 ms`);
});

// D-0.10-6: an agent that ended its turn, or forgot the id, must neither lose an answer nor make the person give it twice.
test('approval: a repeat without the id joins the open question, and picks up an answer given in between, once', async () => {
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal);
  const first = await approver(request);
  const joined = approver(request);
  await flush();
  assert.equal(a.approvalsFor('s1').length, 1, 'one question, not two');
  a.decideApproval('s1', first.approvalId, true);
  assert.equal((await joined).status, 'approved');

  const second = await approver(request);
  assert.equal(second.status, 'pending', 'the OK was for one press');
  a.decideApproval('s1', second.approvalId, true);
  assert.equal((await approver(request)).status, 'approved', 'answered while nobody waited');

  const third = await approver(request);
  a.decideApproval('s1', third.approvalId, false);
  assert.equal((await approver(request, third.approvalId)).status, 'denied', 'the call that asked gets the no');
  const fourth = await approver(request);
  a.decideApproval('s1', fourth.approvalId, false);
  assert.equal((await approver(request)).status, 'pending', 'a new call asks again');
});

// Security review of 0.9.3: an OK is for one question, on one page, in one tab, for one press.
test('approval: an OK is good only for the same sentence, control, page and tab', async () => {
  const asked = { ...request, fingerprint: 'button|delete', summary: 'Click button "Delete" in "Row 1"', docId: 'd1', url: 'http://shop.test/orders/1', ref: 'e1' };
  const others = [
    [{ ...asked, summary: 'Click button "Delete" in "Row 2"', ref: 'e2' }, {}, 'another row'],
    [{ ...asked, summary: 'Click button "Delete" in "Row 2"' }, {}, 'the same element, given another row by a list that reuses it'],
    [{ ...asked, ref: 'e2' }, {}, 'a look-alike with the same sentence, the first one still there'],
    [{ ...asked, docId: 'd2' }, {}, 'the page was loaded again'],
    [{ ...asked, url: 'http://shop.test/orders/2' }, {}, 'an app that changed its page without loading'],
    [asked, { tabId: 8 }, 'another tab'],
  ];
  for (const [other, options, why, withId] of others.flatMap((row) => [[...row, false], [...row, true]])) {
    const a = approvalsUnderTest();
    const ask = (question, more = {}, id = undefined) => a.makeApprover(session(), new AbortController().signal, { tabId: 7, gone: async () => false, ...more })(question, id);
    const first = await ask(asked);
    a.decideApproval('s1', first.approvalId, true);
    const answer = await ask(other, options, withId ? first.approvalId : undefined);
    assert.equal(answer.status, 'pending', why);
    assert.notEqual(answer.approvalId, first.approvalId, why);
    assert.equal((await ask(asked)).status, 'approved', `${why}: the OK still counts for what was asked`);
  }
});

test('approval: a page that redrew the button while the person read keeps their OK', async () => {
  const a = approvalsUnderTest();
  const gone = [];
  const approver = a.makeApprover(session(), new AbortController().signal, { tabId: 7, gone: async (ref) => { gone.push(ref); return true; } });
  const asked = { ...request, docId: 'd1', url: 'http://shop.test/', ref: 'e1' };
  const first = await approver(asked);
  a.decideApproval('s1', first.approvalId, true);
  assert.equal((await approver({ ...asked, ref: 'e9' }, first.approvalId)).status, 'approved');
  assert.deepEqual(gone, ['e1']);
});

test('approval: two calls that wait for one answer get one press, and a cancelled one leaves the OK for the next', async () => {
  const a = approvalsUnderTest();
  const first = await a.makeApprover(session(), new AbortController().signal)(request);
  const stopped = new AbortController();
  const cancelled = a.makeApprover(session(), stopped.signal)(request, first.approvalId);
  const pair = [1, 2].map(() => a.makeApprover(session(), new AbortController().signal)(request, first.approvalId));
  await flush();
  stopped.abort();
  a.decideApproval('s1', first.approvalId, true);
  assert.equal((await cancelled).status, 'pending');
  assert.deepEqual((await Promise.all(pair)).map((d) => d.status).sort(), ['approved', 'pending']);
  assert.equal(a.approvalsFor('s1').length, 1, 'the second call asks for itself');
});

test('approval: Block set after the OK was given wins', async () => {
  const change = (value) => { for (const fn of listeners.get('storage.onChanged') ?? []) fn({ bz_permissions: { newValue: value } }, 'local'); };
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal);
  const first = await approver(request);
  a.decideApproval('s1', first.approvalId, true);
  change({ categories: Object.fromEntries(['submit', 'send', 'delete', 'upload', 'payment'].map((c) => [c, 'block'])) });
  try {
    assert.equal((await approver(request, first.approvalId)).status, 'blocked');
  } finally {
    change(undefined);
  }
});

test('approval: when the person takes the tab, an OK nobody used is gone', async () => {
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal);
  const first = await approver(request);
  a.decideApproval('s1', first.approvalId, true);
  a.dropApprovals('s1');
  assert.equal((await approver(request, first.approvalId)).status, 'pending', 'asked again');
});

test('approval: an OK nobody picks up is said out loud; one that is used is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal);
  const stopped = () => a.log.filter((entry) => /had stopped waiting/.test(entry.action)).length;
  const used = await approver(request);
  a.decideApproval('s1', used.approvalId, true);
  await approver(request, used.approvalId);
  t.mock.timers.tick(5_000);
  assert.equal(stopped(), 0);
  const left = await approver(request);
  a.decideApproval('s1', left.approvalId, true);
  t.mock.timers.tick(5_000);
  assert.equal(stopped(), 1);
});
}

// ─── The agent-tab hold and the new-tab origin rule (audit 2b: SEC-M11, SEC-H5) ───
// The hold on an address the agent is opening is counted (agent-tab-urls.ts), and browser_new_tab keeps to the allowed
// origins (navigation.ts). This section sits in its own block; it needs only the stand-in and loader hook installed above.
{
const { holdAgentTabUrl, isAgentTabUrl } = await import('../src/background/agent-tab-urls.ts');

test('SEC-M11: two holds on one address: the first release does not free the second', () => {
  const a = holdAgentTabUrl('https://x.test/a');
  const b = holdAgentTabUrl('https://x.test/a');
  assert.equal(isAgentTabUrl('https://x.test/a'), true);
  a();
  assert.equal(isAgentTabUrl('https://x.test/a'), true, 'the second open is still being made');
  b();
  assert.equal(isAgentTabUrl('https://x.test/a'), false);
});

test('SEC-M11: a release is idempotent and another address is not held', () => {
  const a = holdAgentTabUrl('https://x.test/one');
  const b = holdAgentTabUrl('https://x.test/one');
  a(); a(); a();
  assert.equal(isAgentTabUrl('https://x.test/one'), true, 'a repeated release counts once');
  assert.equal(isAgentTabUrl('https://x.test/two'), false);
  assert.equal(isAgentTabUrl(undefined), false);
  b();
  assert.equal(isAgentTabUrl('https://x.test/one'), false);
});

// ─── SEC-H5: a new tab keeps to the allowed origins ─────────────────────────

const { newTabRefusal } = await import('../src/actions/navigation.ts');

test('SEC-H5: browser_new_tab: allowed origins apply, credentials and non-http addresses are refused', () => {
  assert.equal(newTabRefusal('https://app.test/x', null), null, 'no allowlist: any http(s) address');
  assert.equal(newTabRefusal('https://app.test/x', []), null, 'an empty allowlist is no allowlist');
  assert.equal(newTabRefusal('https://app.test/x', ['https://app.test']), null);
  const outside = newTabRefusal('https://evil.test/x', ['https://app.test']);
  assert.equal(outside?.code, 'POLICY_BLOCKED');
  assert.match(outside.message, /evil\.test/);
  assert.equal(newTabRefusal('javascript:alert(1)', null)?.code !== undefined, true);
  assert.notEqual(newTabRefusal('file:///c:/x', null), null);
  assert.notEqual(newTabRefusal('https://u:p@app.test/', null), null);
  assert.equal(newTabRefusal('https://app.test/x', 'not-a-list'), null, 'a malformed allowlist is treated as none, like everywhere else');
});
}

// ─── page_har: the cap is in bytes ───────────────────────────────────────────

test('page_har keeps a capture in another script under the size the bridge agrees to save, and reports its real size', async () => {
  const { buildHar } = await import('../src/actions/network-detail.ts');
  const { MAX_HAR_BYTES } = await import('../bridge-server/limits.js');
  const record = (i, text) => ({
    requestId: `har-${i}`, at: 1_700_000_000_000 + i, method: 'GET', url: `https://app.test/${i}`, status: 200,
    requestHeaders: [], responseHeaders: [{ name: 'x-note', value: text }],
    timing: { blocked: -1, dns: -1, connect: -1, ssl: -1, send: 0, wait: 1, receive: 1 },
  });
  // 3 bytes a character: counted as characters this fits the 4,000,000 cap with room to spare.
  const records = Array.from({ length: 200 }, (_, i) => record(i, '漢'.repeat(10_000)));
  const har = buildHar(1, records, 'ページ', 'https://app.test/', '0.0.0');
  assert.equal(har.bytes, Buffer.byteLength(har.json, 'utf8'));
  assert.ok(har.bytes <= MAX_HAR_BYTES, `${har.bytes} bytes would be refused by save: true`);
  assert.ok(har.dropped > 0 && har.entries > 100, 'the oldest give way, the newest stay');
  assert.equal(JSON.parse(har.json).log.entries.at(-1).request.url, 'https://app.test/199');

  const none = buildHar(1, [], '', 'https://app.test/', '0.0.0');
  assert.equal(none.bytes, Buffer.byteLength(none.json, 'utf8'));
});

// Last in the file on purpose: the file has top-level awaits further up, and node:test may run a root hook
// registered before one of them as soon as the tests registered so far finish (it then untracks tabs mid-test).
test.after(async () => {
  // Let every fake tab go, so no per-tab timer keeps the test process alive.
  const { markDetached } = await import('../src/actions/debugger.ts');
  for (let tabId = 100; tabId < nextTab; tabId++) markDetached(tabId);
});
