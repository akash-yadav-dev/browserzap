/**
 * Perf wave 1, fix round 2: independent tests (V3) for the claims in artifacts/perf-wave1/FIXES-2.md.
 *
 * Written by the test layer, not by the implementer. Each block attacks one finding:
 * - R2-01: the moving-target re-sample re-arms the hit guard where the press goes, and every refusal before the press
 *   disarms it (input.ts, with a fake engine and a recording CDP stub);
 * - R2-09: the site-error check is retried on its own whenever the joint conclude call fails, with main's 3 s bound;
 * - R2-02: approvals and panel run changes are broadcast urgently; an ended panel run drops its pending approvals;
 * - R2-07: each emulation clear is bounded at 2 s; the wait for a running finish is bounded and cancellable.
 *
 * The engine-side halves (hit guard re-arm/disarm in a real page, R2-05 near-miss measuring, R2-06 walk skip) need a
 * real DOM and are in tests/e2e/perf-wave1-fix2.e2e.mjs.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { underClock } from './helpers/clock.mjs';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

// ─── A minimal chrome stand-in (as in perf-wave1-waiting.test.mjs) ───────────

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
      return [{ result: await engineHandler(args?.[0], args?.[1] ?? {}) }];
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

const { clickResolved, trustedClickPoint, STABLE_BUDGET_MS } = await import('../src/actions/input.ts');
const { doDrag } = await import('../src/pointer/actions.ts');
const { doSelectText } = await import('../src/selection/actions.ts');
const { concludeReads, siteErrorOn, SITE_ERROR_TIMEOUT_MS } = await import('../src/actions/site.ts');
const { createApprovals } = await import('../src/background/approvals.ts');
const { createWorkflowPanel } = await import('../src/background/workflow-panel.ts');
const { resetViewport } = await import('../src/actions/emulation.ts');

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

test('R2-02: dropPendingApprovals removes only that session\'s pending records, wakes waiters, broadcasts urgently', async () => {
  const a = approvalsWithSpy();
  const panelApproval = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  const agentApproval = await a.makeApprover({ id: 'agent-1', name: 'Agent' }, new AbortController().signal)(request);
  a.broadcasts.length = 0;
  // A waiter on the panel approval (the call that comes back with its approvalId waits up to APPROVAL_HOLD_MS).
  const started = Date.now();
  const waiting = a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request, panelApproval.approvalId);
  await flush();
  a.dropPendingApprovals('panel');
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
  a.dropPendingApprovals('panel');
  assert.notEqual((await asking).status, 'approved');
  assert.equal(a.approvals.size, 0, 'no card is left for a run that ended');
});

test('R2-02: a drop with nothing pending does not broadcast', () => {
  const a = approvalsWithSpy();
  a.dropPendingApprovals('panel');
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
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'background', 'service-worker.ts'), 'utf8');
  const bound = src.match(/const FINISH_WAIT_MS = ([\d_]+);/);
  const fn = src.match(/function waitForFinish\([\s\S]*?\r?\n\}\r?\n/);
  assert.ok(bound && fn, 'service-worker.ts defines FINISH_WAIT_MS and waitForFinish');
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
  const { src } = loadWaitForFinish();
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

test.after(async () => {
  // Let every fake tab go, so no per-tab timer keeps the test process alive.
  const { markDetached } = await import('../src/actions/input.ts');
  for (let tabId = 100; tabId < nextTab; tabId++) markDetached(tabId);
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

test('a cancelled call never takes away the approval of a live one', async () => {
  const a = approvalsWithSpy();
  const live = await a.makeApprover({ id: 'panel', name: 'Panel' }, new AbortController().signal)(request);
  const dead = new AbortController();
  dead.abort();
  await a.makeApprover({ id: 'panel', name: 'Panel' }, dead.signal)(request);
  assert.equal(a.approvals.get(live.approvalId)?.status, 'pending', 'the live request still waits for the person');
});
