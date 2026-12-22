/**
 * The debugger and emulation layer of the extension (src/actions/debugger.ts, input.ts, emulation.ts) against a chrome stand-in that
 * records its event listeners, keeps `chrome.storage.session` across a simulated worker restart, and lets a test hold an
 * attach or any debugger command open. Each block names its audit id; the page-side halves (a worker restart with a real
 * debugger, the Stop pill in a page) are in tests/e2e/ (scenarios, debug-tools, panel).
 *
 * - BUG-H3   one debugger attach per tab at a time, even when a detach lands mid-attach; a zoom keeps the hold the
 *            conditions share
 * - SEC-H10  a person's "Cancel" on the debugging bar survives a service-worker restart; a reset Chrome refused keeps
 *            the tab marked
 * - SEC-M11  a bad `page_emulate` latency names latencyMs only and is not half-applied
 * - perf 3b-1 / 3b-2  the screencast stop timer after a failed start; a reset sends its clears together
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

// ─── A chrome stand-in that records its event listeners and lets a test drive them ──────────────────────────────

const events = new Map();
function chromeEvent(name) {
  return {
    addListener: (fn) => { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); },
    removeListener: () => {},
    hasListener: () => false,
  };
}
const fire = (name, ...args) => { for (const fn of events.get(name) ?? []) fn(...args); };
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

/** What chrome.storage.session holds: survives a "worker restart" in a test by being a module-level object. */
let sessionStore = {};
/** A slow read of chrome.storage.session (a freshly started worker): the read is not done when the first action arrives. */
let storageSlow = false;
/** Every chrome.debugger.attach call; `attachGate` holds an attach open until a test lets it finish. */
let attachCalls = [];
let attachGate = null;
const sendLog = [];
const detachCalls = [];
let sendHandler = () => ({});

const chromeStub = loose('chrome');
Object.assign(chromeStub, {
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: {
      get: async (key) => (storageSlow ? new Promise((r) => setTimeout(r, 30)) : Promise.resolve()).then(() => typeof key === 'string' ? (key in sessionStore ? { [key]: structuredClone(sessionStore[key]) } : {}) : { ...sessionStore }),
      set: async (value) => { Object.assign(sessionStore, structuredClone(value)); },
    },
    onChanged: chromeEvent('storage.onChanged'),
  },
  runtime: { id: 'test-extension', getURL: (p = '') => `chrome-extension://test-extension/${p}`, onMessage: chromeEvent('runtime.onMessage'), onConnect: chromeEvent('runtime.onConnect') },
  debugger: {
    onEvent: chromeEvent('debugger.onEvent'),
    onDetach: chromeEvent('debugger.onDetach'),
    getTargets: async () => [],
    attach: (target, _v, cb) => {
      attachCalls.push(target.tabId);
      if (attachGate) attachGate.then(() => cb?.()); else cb?.();
    },
    detach: (target, cb) => { detachCalls.push(target.tabId); cb?.(); },
    sendCommand: (target, method, params, cb) => {
      sendLog.push([target.tabId, method]);
      const out = sendHandler(target.tabId, method, params);
      if (out instanceof Error) {
        chromeStub.runtime.lastError = { message: out.message };
        try { cb?.(); } finally { chromeStub.runtime.lastError = undefined; }
        return;
      }
      cb?.(out);
    },
  },
});
globalThis.chrome = chromeStub;

const flush = () => new Promise((r) => setImmediate(r));

// ─── BUG-H3 / SEC-H10: the debugger attach in debugger.ts ──────────────────────

test('SEC-H10: a worker restart retains Stop and handoff across more than 20 live sessions', async () => {
  const store = await import('../src/background/session-store.ts');
  for (let i = 0; i < 22; i++) {
    const session = { id: 'control-' + i, controlMode: i === 1 ? 'collaborative' : 'user', pause: i === 1 ? { id: 'handoff' } : null };
    store.sessions.set(session.id, session);
    store.saveControl(session);
  }
  await store.loadControl('control-21');
  const fresh = await import('../src/background/session-store.ts?restart=control');
  assert.equal((await fresh.loadControl('control-0'))?.controlMode, 'user');
  assert.equal((await fresh.loadControl('control-1'))?.pause.id, 'handoff');
  for (const id of store.sessions.keys()) store.forgetControl(id);
  store.sessions.clear();
  assert.equal(await store.loadControl('control-0'), null);
});

const dbg = await import('../src/actions/debugger.ts');
const input = await import('../src/actions/input.ts');
const sessions = [dbg];
let tab = 5000;

test('BUG-H3: a detach that lands while an attach is in flight does not let a second attach start beside it', async () => {
  const tabId = tab++;
  attachCalls = [];
  let release;
  attachGate = new Promise((r) => { release = r; });
  try {
    const first = dbg.ensureDebuggerAttached(tabId);
    await flush();
    assert.deepEqual(attachCalls, [tabId], 'one attach so far');
    // Chrome tells us the session ended (a navigation, DevTools) while our attach is still being set up.
    fire('debugger.onDetach', { tabId }, 'target_closed');
    const second = dbg.ensureDebuggerAttached(tabId);
    await flush();
    assert.deepEqual(attachCalls, [tabId], 'the second caller shares the attach in flight');
    release();
    await Promise.allSettled([first, second]);
    assert.equal(attachCalls.length, 1, 'still exactly one attach');
  } finally {
    attachGate = null;
  }
});

test('SEC-H10: a person\'s Cancel on the debugging bar is written to the browser session', async () => {
  const tabId = tab++;
  await dbg.ensureDebuggerAttached(tabId);
  // CANCEL_GRACE_MS after the attach: the cancel is the person's, not Chrome's startup quirk.
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try { fire('debugger.onDetach', { tabId }, 'canceled_by_user'); } finally { Date.now = realNow; }
  await flush(); await flush();
  assert.ok(sessionStore.bz_user_detached?.includes(tabId), `stored: ${JSON.stringify(sessionStore)}`);
  await assert.rejects(dbg.ensureDebuggerAttached(tabId), (err) => err.code === 'PERMISSION_REQUIRED', 'and the tab stays the person\'s');
});

test('SEC-H10: after a worker restart the stored Cancel is still honoured', async () => {
  // A new worker is a new module instance: load debugger.ts again, with the session storage the old one wrote.
  const tabId = tab++;
  sessionStore = { bz_user_detached: [tabId] };
  storageSlow = true;
  const fresh = await import(`../src/actions/debugger.ts?restart=${tabId}`);
  sessions.push(fresh);
  attachCalls = [];
  // The very first action of the new worker: the stored list is still being read. It must wait for it.
  await assert.rejects(fresh.ensureDebuggerAttached(tabId), (err) => err.code === 'PERMISSION_REQUIRED');
  storageSlow = false;
  assert.equal(attachCalls.length, 0, 'no debugger attach was attempted on the person\'s tab');
  // Handing control back clears it, in memory and in the session store.
  fresh.clearUserDetached();
  await flush(); await flush();
  assert.deepEqual(sessionStore.bz_user_detached, []);
  await fresh.ensureDebuggerAttached(tabId);
  assert.equal(attachCalls.length, 1);
});

// ─── BUG-H3 / SEC-M11: page_emulate ─────────────────────────────────────────

const emulation = await import('../src/actions/emulation.ts');
const emuCtx = (tabId) => ({ tabId, signal: new AbortController().signal, allowedOrigins: null, timings: {}, approve: async () => ({ status: 'approved' }), challengeCleared: () => false });
chromeStub.tabs.get = async () => ({ url: 'https://app.test/', title: 'App' });

test('BUG-H3: a condition set after Chrome dropped the debugger is re-attached and applied, not reported as unsupported', async () => {
  const tabId = tab++;
  await dbg.ensureDebuggerAttached(tabId); // the worker believes it is attached
  let refused = 0;
  sendHandler = (t, method) => {
    if (t === tabId && method === 'Emulation.setCPUThrottlingRate' && refused === 0) { refused += 1; return new Error('Debugger is not attached to the tab with id: ' + t); }
    return {};
  };
  attachCalls = [];
  try {
    const out = await emulation.doEmulate('r1', emuCtx(tabId), { cpuRate: 4 });
    assert.equal(refused, 1, 'the first command was refused as "not attached"');
    assert.equal(attachCalls.length, 1, 'and the tab was attached again once');
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /not attached/i, text);
    assert.match(text, /cpuRate/);
    assert.equal(out.success, true, text);
    assert.deepEqual(out.data.emulation.applied, ['cpuRate']);
    assert.deepEqual(sendLog.filter(([t, m]) => t === tabId && m === 'Emulation.setCPUThrottlingRate').length, 2, 'sent, refused, sent again');
  } finally {
    sendHandler = () => ({});
    await emulation.doEmulate('r2', emuCtx(tabId), { reset: true });
  }
});

test('SEC-M11: a bad latency names latencyMs only, and the network condition is not half-applied', async () => {
  const tabId = tab++;
  sendLog.length = 0;
  const out = await emulation.doEmulate('r3', emuCtx(tabId), { latencyMs: 999999, downloadKbps: 500, offline: false });
  const text = JSON.stringify(out);
  assert.match(text, /latencyMs/, text);
  assert.doesNotMatch(text, /"field":"downloadKbps"/, 'the valid field is not blamed');
  assert.ok(!sendLog.some(([t, m]) => t === tabId && /Network\.(emulateNetworkConditions|setCacheDisabled)|Network\.emulate/.test(m)), `no network override was sent: ${JSON.stringify(sendLog.filter(([t]) => t === tabId))}`);
  await emulation.doEmulate('r4', emuCtx(tabId), { reset: true });
});

// ─── BUG-H3: a zoom after a device keeps the hold that the conditions share ──

const { LIMITS } = await import('../src/types/limits.ts');
const PHONE = { name: 'Test phone', width: 390, height: 844, scale: 3, mobile: true, touch: true, userAgent: 'TestUA', platform: 'Test' };

/** What page_viewport { device } does: attach, apply, hold once, mark the record. */
async function deviceOn(tabId) {
  await dbg.ensureDebuggerAttached(tabId);
  await emulation.applyEmulation(tabId, PHONE);
  dbg.holdDebugger(tabId);
  emulation.markHeld(tabId);
}

test('BUG-H3: a zoom over a device that has a condition beside it keeps the debugger held; reset then lets go once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = tab++;
  await deviceOn(tabId);
  const out = await emulation.doEmulate('z1', emuCtx(tabId), { cpuRate: 4 });
  assert.equal(out.success, true, JSON.stringify(out));
  await emulation.applyZoom(tabId, 1.5);
  detachCalls.length = 0;
  t.mock.timers.tick(LIMITS.DEBUGGER_IDLE_MS + 1000);
  assert.ok(!detachCalls.includes(tabId), 'the zoom did not release the hold the CPU condition depends on');
  assert.equal(emulation.viewportFor(tabId).held, true, 'the zoom record says who holds');
  // Resetting the conditions: a zoom needs no debugger, so the hold goes now.
  await emulation.doEmulate('z2', emuCtx(tabId), { reset: true });
  t.mock.timers.tick(LIMITS.DEBUGGER_IDLE_MS + 1000);
  assert.ok(detachCalls.includes(tabId), 'after the reset nothing holds the tab and it is let go of when idle');
  assert.equal(emulation.viewportFor(tabId)?.held, false, 'the zoom record no longer claims a hold');
  await emulation.resetViewport(tabId, true);
});

test('BUG-H3: a zoom over a device with no condition releases its hold exactly once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = tab++;
  await deviceOn(tabId);
  await emulation.applyZoom(tabId, 1.25);
  assert.equal(emulation.viewportFor(tabId).held, false, 'the zoom record holds nothing');
  detachCalls.length = 0;
  t.mock.timers.tick(LIMITS.DEBUGGER_IDLE_MS + 1000);
  assert.ok(detachCalls.includes(tabId), 'idle again: detached');
  // A second zoom is not a second release of a hold that is gone.
  dbg.holdDebugger(tabId); // another action's own hold on the tab
  await emulation.applyZoom(tabId, 1.5);
  detachCalls.length = 0;
  t.mock.timers.tick(LIMITS.DEBUGGER_IDLE_MS + 1000);
  assert.ok(!detachCalls.includes(tabId), 'the other action keeps its hold');
  dbg.releaseDebugger(tabId);
  await emulation.resetViewport(tabId, true);
});

// ─── SEC-H10: the "BrowserZap changed this tab" mark survives a reset Chrome refused ─────────────────────────

test('SEC-H10: a reset whose clear Chrome refused keeps the tab marked, so a later reset still clears it', async () => {
  const tabId = tab++;
  await deviceOn(tabId);
  const stored = () => sessionStore.bz_emulated_tabs ?? [];
  assert.ok(stored().includes(tabId), 'the device marked the tab');
  sendHandler = (t, method) => (t === tabId && method === 'Emulation.clearDeviceMetricsOverride' ? new Error('Chrome says no') : {});
  try {
    await emulation.resetViewport(tabId, true);
    assert.ok(stored().includes(tabId), 'the failed clear left the mark');
  } finally {
    sendHandler = () => ({});
  }
  await emulation.resetViewport(tabId, true);
  assert.ok(!stored().includes(tabId), 'a reset that Chrome took drops it');
  dbg.releaseDebugger(tabId);
});

// ─── perf 3b-1: keepRendering's stop timer after a failed start ──────────────────────────────────────────────

test('perf 3b-1: a screencast that failed to start leaves a stop timer that must not stop the next start early', async (t) => {
  const tabId = tab++;
  // Timers are mocked before the attach, so the tab's idle-detach timer is a mocked one too (a real one would outlive the test).
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  await dbg.ensureDebuggerAttached(tabId);
  const stops = () => sendLog.filter(([id, method]) => id === tabId && method === 'Page.stopScreencast').length;
  let failStart = true;
  sendHandler = (id, method) => (id === tabId && method === 'Page.startScreencast' && failStart ? new Error('Chrome says no') : {});
  try {
    await input.keepRendering(tabId); // t=0: the start fails; its stop timer (10 s) stays
    failStart = false;
    t.mock.timers.tick(6000);
    await input.keepRendering(tabId); // t=6 s: starts, and should keep drawing until t=16 s
    t.mock.timers.tick(4001); // t=10 s: the first call's timer fires
    assert.equal(stops(), 0, 'the old timer did not stop the screencast the second call started');
    t.mock.timers.tick(6000); // t=16 s: the second call's own timer
    assert.equal(stops(), 1, 'the second call stops it once, at its own time');
  } finally {
    sendHandler = () => ({});
    dbg.markDetached(tabId);
  }
});

// ─── perf 3b-2: a reset sends its clears together ──────────────────────────────────────────────────────────

/** Hold every debugger command for `tabId` unanswered until the test lets them go. */
function holdCommands(tabId) {
  const original = chromeStub.debugger.sendCommand;
  const held = [];
  chromeStub.debugger.sendCommand = (target, method, params, cb) => {
    if (target.tabId !== tabId) return original(target, method, params, cb);
    held.push({ method, cb });
  };
  return { held, restore: () => { chromeStub.debugger.sendCommand = original; } };
}

const ALL_CONDITIONS = { offline: true, cpuRate: 4, mediaType: 'print', geolocation: { latitude: 1, longitude: 2 }, timezone: 'Europe/Paris', locale: 'fr-FR' };

test('viewport reset retries a refused timezone and a failed zoom before dropping the mark', async () => {
  const tabId = tab++;
  await emulation.doEmulate('retry', emuCtx(tabId), { timezone: 'Europe/Paris', cpuRate: 4 });
  sendHandler = (t, method) => t === tabId && method === 'Emulation.setTimezoneOverride' ? new Error('refused') : {};
  const zoom = chromeStub.tabs.setZoom;
  try {
    const first = await emulation.resetViewport(tabId, true);
    sendHandler = () => ({});
    chromeStub.tabs.setZoom = async () => { throw new Error('zoom refused'); };
    const offset = sendLog.length;
    const second = await emulation.resetViewport(tabId, true);
    const retried = sendLog.slice(offset).map(([, method]) => method);
    assert.ok(retried.includes('Emulation.setTimezoneOverride'));
    assert.ok(!retried.includes('Emulation.setCPUThrottlingRate'));
    assert.equal(first.complete, false);
    assert.equal(second.complete, false);
    await emulation.doEmulate('conditions-only', emuCtx(tabId), { reset: true });
    assert.ok(emulation.viewportList().some((view) => view.tabId === tabId));
    emulation.emulationDetached(tabId);
    assert.ok(emulation.viewportList().some((view) => view.tabId === tabId));
    assert.ok(sessionStore.bz_emulated_tabs.includes(tabId));
  } finally {
    chromeStub.tabs.setZoom = zoom;
    sendHandler = () => ({});
    dbg.releaseDebugger(tabId);
  }
  assert.equal((await emulation.resetViewport(tabId, true)).complete, true);
  assert.ok(!sessionStore.bz_emulated_tabs.includes(tabId));
});

test('perf 3b-2: a reset sends every clear without waiting for the one before it, conditions first, and keeps the result per field', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = tab++;
  await deviceOn(tabId);
  const out = await emulation.doEmulate('p1', emuCtx(tabId), ALL_CONDITIONS);
  assert.equal(out.success, true, JSON.stringify(out));
  const hold = holdCommands(tabId);
  try {
    const reset = emulation.resetViewport(tabId, true);
    await flush();
    const sent = hold.held.map((h) => h.method);
    assert.equal(sent.length, 9, `all nine clears were sent before any answer: ${sent.join(', ')}`);
    const firstDevice = sent.findIndex((m) => /DeviceMetrics|TouchEmulation|UserAgent/.test(m));
    assert.equal(firstDevice, 6, `the six conditions go before the device's three: ${sent.join(', ')}`);
    for (const h of hold.held) h.cb({});
    const result = await reset;
    assert.equal(result.wasActive, true);
    assert.ok(!(sessionStore.bz_emulated_tabs ?? []).includes(tabId), 'every clear answered: the mark is gone');
  } finally {
    hold.restore();
    dbg.releaseDebugger(tabId);
  }
});

test('perf 3b-2: clears Chrome never answers cost one time limit together, not one each, and leave the mark', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabId = tab++;
  await deviceOn(tabId);
  await emulation.doEmulate('p2', emuCtx(tabId), ALL_CONDITIONS);
  const hold = holdCommands(tabId);
  try {
    let done = false;
    const reset = emulation.resetViewport(tabId, true).then(() => { done = true; });
    await flush();
    t.mock.timers.tick(2000); // CLEAR_TIMEOUT_MS: every one of the nine is past it
    await flush(); await flush();
    assert.equal(done, true, 'one time limit was enough for the whole reset');
    await reset;
    assert.ok((sessionStore.bz_emulated_tabs ?? []).includes(tabId), 'clears that timed out leave the tab marked for a later reset');
  } finally {
    hold.restore();
  }
  await emulation.resetViewport(tabId, true);
  dbg.releaseDebugger(tabId);
});

test('perf 3b-2: page_emulate reset still names the fields Chrome cleared, in order, and leaves out the one it refused', async () => {
  const tabId = tab++;
  const set = await emulation.doEmulate('p3', emuCtx(tabId), ALL_CONDITIONS);
  assert.equal(set.success, true, JSON.stringify(set));
  sendHandler = (t, method) => (t === tabId && method === 'Emulation.setTimezoneOverride' ? new Error('Chrome says no') : {});
  try {
    const out = await emulation.doEmulate('p4', emuCtx(tabId), { reset: true });
    assert.deepEqual(out.data.evidence.cleared, ['network', 'cpuRate', 'media', 'geolocation', 'locale']);
    assert.equal(out.data.emulation.active, true);
    sendHandler = () => ({});
    const next = await emulation.doEmulate('retry', emuCtx(tabId), { reset: true });
    assert.deepEqual(next.data.evidence.cleared, ['timezone']);
  } finally {
    sendHandler = () => ({});
  }
  await emulation.resetViewport(tabId, true);
  dbg.releaseDebugger(tabId);
});

// ─── Session clean-up reaches emulation without debugger.ts importing it ────────────────────────────────────

test('emulation registers its clean-up with the debugger: each way a session ends clears the tab\'s emulation record before the release hooks run', async () => {
  const seen = [];
  let watched = -1;
  dbg.onTabReleased((tabId) => { if (tabId === watched) seen.push(emulation.viewportFor(tabId)); });

  // The debugger is let go of by BrowserZap (idle or planned detach): Chrome clears the override, so the record goes.
  const detached = tab++;
  await deviceOn(detached);
  assert.ok(emulation.viewportFor(detached), 'the device is recorded');
  watched = detached;
  await dbg.detachDebugger(detached);
  assert.equal(emulation.viewportFor(detached), null, 'detachDebugger forgot the record');
  assert.deepEqual(seen, [null], 'and had done so before the release hooks ran');

  // The agent's control of the tab ends for good.
  const forgotten = tab++;
  // A zoom, because only `forgotten` drops it: after a mere detach the zoom is still on the tab and its record stays.
  await emulation.applyZoom(forgotten, 1.5);
  assert.equal(emulation.viewportFor(forgotten)?.zoom, 1.5);
  watched = forgotten;
  seen.length = 0;
  dbg.markDetached(forgotten);
  assert.equal(emulation.viewportFor(forgotten), null, 'markDetached forgot the record');
  assert.deepEqual(seen, [null], 'before the release hooks ran');

  // Chrome ends the session (a navigation to a blocked page, DevTools taking over).
  const chrome = tab++;
  await deviceOn(chrome);
  assert.ok(emulation.viewportFor(chrome));
  fire('debugger.onDetach', { tabId: chrome }, 'target_closed');
  assert.equal(emulation.viewportFor(chrome), null, 'the onDetach listener forgot the record');
  watched = -1;
});

// Last in the file on purpose: a root hook registered before a top-level await can run while evaluation waits.
test.after(() => {
  // Let every fake tab go, so no per-tab idle timer keeps the test process alive.
  for (const mod of sessions) for (let tabId = 5000; tabId < tab + 10; tabId += 1) mod.markDetached(tabId);
});
