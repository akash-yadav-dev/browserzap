/**
 * The waiting core (ADR-007: poll, settle, the fail-fast target wait, the navigation follow) under a fake clock and a fake engine.
 *
 * Written by the test layer, not by the implementers, to attack the claims in REPORT-A.md / DECISIONS-A.md:
 * - poll() never sleeps past its budget, backs off, honours retryInMs and cancellation (ADR-007);
 * - settleBeforeAction() counts only the settle view (main-frame Document/XHR/Fetch), is bounded by SETTLE_MAX_MS
 *   and records `timings.settle` (A5);
 * - shouldFailFast() and untilTargetReady(): TARGET_NOT_FOUND gives up after ~1 s only on a quiet page with near
 *   misses and no caller bound; everything else waits its full budget (A8/A9);
 * - the narrowed navigation follow after a click (A4): skipped for an SPA click, kept for a link/submit or when the
 *   main frame starts loading.
 *
 * The extension modules touch `chrome` at import, so a small stand-in is installed first. Tests marked `todo` pin a
 * behaviour T1 found wrong (see artifacts/perf-wave1/TEST-1.md); they report without failing the suite.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
// webpack's DefinePlugin substitutes this; the production build is what is tested.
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
/** Every unknown namespace answers with events for `on*` and resolved no-op functions otherwise. */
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
let engineHandler = () => ({ ok: true });
const chromeStub = loose('chrome');
Object.assign(chromeStub, {
  scripting: {
    executeScript: async ({ args }) => [{ result: await engineHandler(args?.[0], args?.[1] ?? {}) }],
  },
  storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: chromeEvent('storage.onChanged') },
  debugger: {
    onEvent: chromeEvent('chrome.debugger.onEvent'),
    onDetach: chromeEvent('chrome.debugger.onDetach'),
    // Every fake tab's main frame is "main" (network.ts reads it from the tab's page target).
    getTargets: async () => Array.from({ length: 400 }, (_, tabId) => ({ tabId, type: 'page', id: 'main' })),
    sendCommand: (_t, _m, _p, cb) => cb?.({}),
  },
});
globalThis.chrome = new Proxy(chromeStub, {
  get(target, key) { return target[key]; },
});
const fire = (name, ...args) => { for (const fn of listeners.get(name) ?? []) fn(...args); };
const cdpEvent = (tabId, method, params) => fire('chrome.debugger.onEvent', { tabId }, method, params);

const { poll } = await import('../src/actions/polling.ts');
const { settleBeforeAction } = await import('../src/actions/settle.ts');
const { shouldFailFast, untilTargetReady, FAIL_FAST_MS } = await import('../src/actions/engine-client.ts');
const { trackTab, networkState } = await import('../src/actions/network.ts');
const { observeAfter } = await import('../src/actions/verify.ts');
const { LIMITS } = await import('../src/types/limits.ts');

/** Virtual time: sleeping advances it at once; `cost` adds time to every engine call. */
function fakeClock(start = 1_000_000) {
  let t = start;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async (ms, signal) => {
      if (signal?.aborted) { const e = new Error('cancelled'); e.code = 'CANCELLED'; throw e; }
      sleeps.push(ms);
      t += ms;
    },
    advance: (ms) => { t += ms; },
    sleeps,
    elapsedSince: (s) => t - s,
  };
}

// ─── poll ────────────────────────────────────────────────────────────────────

test('poll: a check that is done at once returns without sleeping', async () => {
  const clock = fakeClock();
  const out = await poll({ budgetMs: 1000, intervalMs: 40, clock }, async () => ({ done: true, value: 7 }));
  assert.deepEqual(out, { done: true, value: 7, elapsedMs: 0 });
  assert.deepEqual(clock.sleeps, []);
});

test('poll: backs off to maxIntervalMs and never starts a sleep that would end after the budget', async () => {
  const clock = fakeClock();
  const start = clock.now();
  let checks = 0;
  const out = await poll({ budgetMs: 1000, intervalMs: 40, maxIntervalMs: 250, clock }, async () => { checks += 1; return { done: false, value: checks }; });
  assert.equal(out.done, false);
  assert.equal(out.value, checks);
  assert.deepEqual(clock.sleeps.slice(0, 4), [40, 80, 160, 250], 'doubling, capped');
  assert.ok(clock.sleeps.every((ms) => ms <= 250));
  assert.ok(clock.now() - start <= 1000, `never past the budget (${clock.now() - start} ms)`);
});

test('poll: retryInMs looks again soon without backing off', async () => {
  const clock = fakeClock();
  let n = 0;
  await poll({ budgetMs: 500, intervalMs: 40, maxIntervalMs: 250, clock }, async () => {
    n += 1;
    return n < 4 ? { done: false, retryInMs: 10 } : { done: true };
  });
  assert.deepEqual(clock.sleeps, [10, 10, 10]);
});

test('poll: a cancelled call stops the wait', async () => {
  const clock = fakeClock();
  const controller = new AbortController();
  let n = 0;
  await assert.rejects(poll({ budgetMs: 10_000, intervalMs: 40, clock, signal: controller.signal }, async () => {
    n += 1;
    if (n === 2) controller.abort();
    return { done: false };
  }));
  assert.equal(n, 2);
});

test('poll (sleepFirst, the post-action watch): no check starts after the budget; the last one lands on it', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const at = [];
  const out = await poll({ budgetMs: 1000, intervalMs: 40, maxIntervalMs: 250, sleepFirst: true, clock }, async (elapsed) => { at.push(elapsed); return { done: false }; });
  assert.ok(at.every((e) => e <= 1000), `checks at ${at.join(', ')} ms`);
  assert.ok(clock.now() - start <= 1000);
  // The final sleep is cut to what is left, so the watch still looks at the page at the end of its budget.
  assert.equal(at.at(-1), 1000, `checks at ${at.join(', ')} ms`);
  assert.equal(out.done, false);
});

test('poll (sleepFirst): a budget of 0 still makes its one check, and a done check returns at once', async () => {
  const clock = fakeClock();
  const at = [];
  await poll({ budgetMs: 0, intervalMs: 40, sleepFirst: true, clock }, async (elapsed) => { at.push(elapsed); return { done: false }; });
  assert.equal(at.length, 1, `checks at ${at.join(', ')} ms`);

  const clock2 = fakeClock();
  const out = await poll({ budgetMs: 1000, intervalMs: 40, sleepFirst: true, clock: clock2 }, async () => ({ done: true, value: 'x' }));
  assert.deepEqual([out.done, out.value, out.elapsedMs], [true, 'x', 40]);
});

// ─── settleBeforeAction ──────────────────────────────────────────────────────

const net = (over = {}) => ({ tracked: true, pending: 0, quietMs: 9999, started: 0, navigations: 0, settle: { pending: 0, quietMs: 9999 }, ...over });

test('settle: no network view (debugger not attached) waits for nothing and says so in timings', async () => {
  const clock = fakeClock();
  const ctx = { tabId: 1, timings: {} };
  assert.equal(await settleBeforeAction(ctx, { read: () => net({ tracked: false }), clock }), 0);
  assert.equal(ctx.timings.settle, 0);
  assert.deepEqual(clock.sleeps, []);
});

test('settle: busy scripts and images do not hold an action, only the settle view does (A5)', async () => {
  const clock = fakeClock();
  const ctx = { tabId: 1, timings: {} };
  const read = () => net({ pending: 12, quietMs: 0, settle: { pending: 0, quietMs: 800 } });
  assert.equal(await settleBeforeAction(ctx, { read, clock }), 0);
});

test('settle: waits for an XHR to end and then SETTLE_QUIET_MS of quiet', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const endsAt = start + 700;
  const read = () => {
    const now = clock.now();
    return now < endsAt ? net({ settle: { pending: 1, quietMs: 0 } }) : net({ settle: { pending: 0, quietMs: now - endsAt } });
  };
  const ctx = { tabId: 1, timings: {} };
  const waited = await settleBeforeAction(ctx, { read, clock });
  assert.ok(waited >= 700 + LIMITS.SETTLE_QUIET_MS && waited <= 700 + LIMITS.SETTLE_QUIET_MS + 250, `waited ${waited} ms`);
  assert.equal(ctx.timings.settle, waited);
});

test('settle: a page that never goes quiet is bounded by SETTLE_MAX_MS', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const ctx = { tabId: 1, timings: {} };
  const waited = await settleBeforeAction(ctx, { read: () => net({ settle: { pending: 3, quietMs: 0 } }), clock });
  assert.equal(waited, LIMITS.SETTLE_MAX_MS);
  assert.ok(clock.now() - start <= LIMITS.SETTLE_MAX_MS, `virtual time used ${clock.now() - start} ms`);
});

// ─── shouldFailFast (pure) ───────────────────────────────────────────────────

const miss = { ok: false, code: 'TARGET_NOT_FOUND', candidates: [{ ref: 'e1' }] };
const quietNet = { tracked: true, settle: { pending: 0, quietMs: 5000 } };
const base = { result: miss, allowed: true, elapsedMs: FAIL_FAST_MS, domQuietMs: FAIL_FAST_MS, network: quietNet };

test('fail fast: only a not-found with near misses, after 1 s, on a quiet page, when allowed', () => {
  assert.equal(FAIL_FAST_MS, 1000);
  assert.equal(shouldFailFast(base), true);
  assert.equal(shouldFailFast({ ...base, allowed: false }), false, 'the caller set timeoutMs or used a ref');
  assert.equal(shouldFailFast({ ...base, result: { ...miss, candidates: [] } }), false, 'no near misses: maybe not rendered yet');
  assert.equal(shouldFailFast({ ...base, result: { ...miss, candidates: undefined } }), false);
  assert.equal(shouldFailFast({ ...base, result: { ok: false, code: 'TARGET_NOT_INTERACTABLE', candidates: [{}] } }), false, 'a covered/disabled target is waited for');
  assert.equal(shouldFailFast({ ...base, result: { ok: true } }), false);
  assert.equal(shouldFailFast({ ...base, elapsedMs: FAIL_FAST_MS - 1 }), false);
  assert.equal(shouldFailFast({ ...base, domQuietMs: FAIL_FAST_MS - 1 }), false, 'the DOM is still changing');
  assert.equal(shouldFailFast({ ...base, network: { tracked: false, settle: { pending: 0, quietMs: 0 } } }), false, 'network not visible');
  assert.equal(shouldFailFast({ ...base, network: { tracked: true, settle: { pending: 1, quietMs: 0 } } }), false, 'a request in flight');
});

// ─── untilTargetReady with a fake engine ─────────────────────────────────────

function fakeEngine(clock, answer, costMs = 5) {
  const calls = [];
  return {
    calls,
    call: async (tabId, op, args, timeoutMs) => {
      calls.push({ at: clock.now(), op, timeoutMs });
      clock.advance(costMs);
      return answer(clock.now(), calls.length);
    },
  };
}

test('target wait: a target that appears at 1.5 s is clicked at once, and the wait is reported', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const eng = fakeEngine(clock, (now) => (now - start >= 1500 ? { ok: true, mutations: 3 } : { ok: false, code: 'TARGET_NOT_FOUND', message: 'No button', mutations: 1 }));
  const ctx = { tabId: 1, timings: {} };
  const out = await untilTargetReady(ctx, 'resolve', {}, 5000, { failFast: true }, { clock, call: eng.call, network: () => net() });
  assert.equal(out.result.ok, true);
  assert.ok(out.waitedMs >= 1500 && out.waitedMs < 1800, `waited ${out.waitedMs}`);
  assert.ok(ctx.timings.resolve >= 1500);
});

test('target wait: a wrong name on a quiet page fails after ~1 s with near misses (A8)', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const eng = fakeEngine(clock, () => ({ ok: false, code: 'TARGET_NOT_FOUND', message: 'No button "Sav"', candidates: [{ ref: 'e2', name: 'Save' }], mutations: 4 }));
  const out = await untilTargetReady({ tabId: 1 }, 'resolve', {}, 5000, { failFast: true }, { clock, call: eng.call, network: () => net() });
  assert.equal(out.failedFast, true);
  const spent = clock.now() - start;
  assert.ok(spent >= 1000 && spent < 1400, `gave up after ${spent} ms`);
  assert.match(out.result.message, /pass timeoutMs to wait the full time/);
});

test('target wait: the same miss on a page whose DOM keeps changing waits the full budget', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const eng = fakeEngine(clock, (_now, n) => ({ ok: false, code: 'TARGET_NOT_FOUND', message: 'No', candidates: [{}], mutations: n }));
  const out = await untilTargetReady({ tabId: 1 }, 'resolve', {}, 5000, { failFast: true }, { clock, call: eng.call, network: () => net() });
  assert.equal(out.failedFast, undefined);
  assert.ok(clock.now() - start >= 4700, `waited ${clock.now() - start} ms`);
});

test('target wait: the same miss while a request is in flight waits the full budget', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const eng = fakeEngine(clock, () => ({ ok: false, code: 'TARGET_NOT_FOUND', message: 'No', candidates: [{}], mutations: 1 }));
  await untilTargetReady({ tabId: 1 }, 'resolve', {}, 5000, { failFast: true }, { clock, call: eng.call, network: () => net({ settle: { pending: 1, quietMs: 0 } }) });
  assert.ok(clock.now() - start >= 4700);
});

test('target wait: an explicit bound (failFast off) is always honoured', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const eng = fakeEngine(clock, () => ({ ok: false, code: 'TARGET_NOT_FOUND', message: 'No', candidates: [{}], mutations: 1 }));
  const out = await untilTargetReady({ tabId: 1 }, 'resolve', {}, 3000, { failFast: false }, { clock, call: eng.call, network: () => net() });
  assert.equal(out.failedFast, undefined);
  assert.ok(clock.now() - start >= 2700);
  assert.match(out.result.message, /waited \d+ ms/);
});

test('target wait: ambiguity and staleness are never waited for', async () => {
  for (const code of ['AMBIGUOUS_TARGET', 'STALE_SNAPSHOT']) {
    const clock = fakeClock();
    const eng = fakeEngine(clock, () => ({ ok: false, code, message: code }));
    const out = await untilTargetReady({ tabId: 1 }, 'resolve', {}, 5000, { failFast: true }, { clock, call: eng.call, network: () => net() });
    assert.equal(out.result.code, code);
    assert.equal(eng.calls.length, 1, `${code}: one look`);
  }
});

test('target wait: a frozen page fails with TIMEOUT inside the budget, and no engine call outlasts the wait', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const calls = [];
  const call = async (tabId, op, args, timeoutMs) => {
    calls.push(timeoutMs);
    clock.advance(timeoutMs);
    const err = new (await import('../src/actions/results.ts')).ActionFailure('TIMEOUT', 'busy');
    throw err;
  };
  await assert.rejects(
    untilTargetReady({ tabId: 1 }, 'resolve', {}, 4000, { failFast: true }, { clock, call, network: () => net() }),
    (err) => err.code === 'TIMEOUT' && /did not respond/.test(err.message),
  );
  assert.ok(calls.every((ms) => ms <= 4000), `per-call bounds ${calls.join(', ')}`);
  assert.ok(clock.now() - start <= 4000 + 1000 + 40, `spent ${clock.now() - start} ms`);
});

// ─── The narrowed navigation follow (A4), through observeAfter ───────────────

let tabSeq = 100;
/** A fake page: `observe` answers with a document that changed once and then stays quiet. */
async function setupFollow({ docAfter = 'doc-1', navigateAt = null } = {}) {
  const tabId = ++tabSeq;
  trackTab(tabId);
  await new Promise((r) => setTimeout(r, 5)); // network.ts learns the main frame id asynchronously
  const started = Date.now();
  engineHandler = (op) => {
    if (op !== 'observe') return { ok: true };
    const moved = navigateAt !== null && Date.now() - started >= navigateAt;
    return { ok: true, docId: moved ? 'doc-2' : docAfter, url: moved ? 'http://site.test/next' : 'http://site.test/a', title: 't', readyState: 'complete', mutations: 6, changes: 1, changeQuietMs: 400 };
  };
  return tabId;
}
const before = (tabId, over = {}) => {
  const n = networkState(tabId);
  return { docId: 'doc-1', mutations: 5, url: 'http://site.test/a', ref: 'e1', networkStarted: n.started, networkNavigations: n.navigations, networkWrites: n.writes, mayNavigate: false, ...over };
};
const fetchStarted = (tabId, id = 'r1', method = 'GET') => cdpEvent(tabId, 'Network.requestWillBeSent', { requestId: id, type: 'Fetch', request: { url: 'http://site.test/api', method } });

test('follow: an SPA click that fetched data returns without the navigation follow (A4)', async () => {
  const tabId = await setupFollow();
  const b = before(tabId);
  fetchStarted(tabId);
  const ctx = { tabId, timings: {} };
  const t0 = Date.now();
  const ev = await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ev.navigated, false);
  assert.equal(ev.requestsStarted, 1);
  assert.equal(ctx.timings.follow, undefined, 'no follow ran');
  assert.ok(Date.now() - t0 < LIMITS.NAVIGATION_FOLLOW_MS, `returned after ${Date.now() - t0} ms`);
});

test('follow: a link or submit control still follows after a request (B-02)', async () => {
  const tabId = await setupFollow({ navigateAt: 600 });
  const b = before(tabId, { mayNavigate: true });
  fetchStarted(tabId);
  const ctx = { tabId, timings: {} };
  const ev = await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ev.navigated, true, 'the late navigation is reported');
  assert.ok(ctx.timings.follow > 0);
});

test('follow: a plain button whose page starts a main-frame navigation is followed', async () => {
  const tabId = await setupFollow({ navigateAt: 500 });
  const b = before(tabId);
  fetchStarted(tabId);
  cdpEvent(tabId, 'Page.frameRequestedNavigation', { frameId: 'main' });
  const ctx = { tabId, timings: {} };
  const ev = await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ev.navigated, true);
});

test('follow: an embedded frame loading is not a navigation signal', async () => {
  const tabId = await setupFollow();
  // Teach the tracker the main frame id the way Chrome reports it, then load an ad frame.
  cdpEvent(tabId, 'Network.requestWillBeSent', { requestId: 'doc', type: 'Document', frameId: 'main', request: { url: 'http://site.test/a' } });
  const b = before(tabId);
  fetchStarted(tabId, 'r2');
  cdpEvent(tabId, 'Page.frameStartedLoading', { frameId: 'ad-frame' });
  const ctx = { tabId, timings: {} };
  await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ctx.timings.follow, undefined, 'an ad frame does not cost the follow (only when the main frame id is known)');
});

// Was a todo (T1 finding, A4). Owner rule N-6, fixed by a933297 (R1-04): follow when the click sent a main-frame
// request that may write (not GET/HEAD/OPTIONS); read-only traffic still skips the follow.
test('follow: a plain button that posts, then navigates 400 ms after the page settled, is reported as navigated', async () => {
  // The page reacts at once (the DOM change is quiet 400 ms later), then script calls location.assign at ~900 ms.
  const tabId = await setupFollow({ navigateAt: 900 });
  const b = before(tabId);
  fetchStarted(tabId, 'r1', 'POST');
  setTimeout(() => cdpEvent(tabId, 'Page.frameRequestedNavigation', { frameId: 'main' }), 850);
  const ctx = { tabId, timings: {} };
  const ev = await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ev.navigated, true);
  assert.ok(ctx.timings.follow > 0, 'the follow ran');
});

test('follow: a plain button whose only request is a GET does not follow, even if the page navigates later (N-6)', async () => {
  const tabId = await setupFollow({ navigateAt: 900 });
  const b = before(tabId);
  fetchStarted(tabId, 'r1', 'GET');
  const ctx = { tabId, timings: {} };
  const t0 = Date.now();
  const ev = await observeAfter(ctx, b, undefined, 1500);
  assert.equal(ev.navigated, false);
  assert.equal(ctx.timings.follow, undefined, 'no follow ran');
  assert.ok(Date.now() - t0 < 900, `returned after ${Date.now() - t0} ms`);
});
