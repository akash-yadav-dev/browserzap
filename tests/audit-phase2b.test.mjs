/**
 * Audit phase 2b (0.9.3), extension side: regression tests for the items that can be checked without a real browser.
 * Each block names its audit id. The page-side halves (comment masking, the Stop pill in a page, a worker restart
 * with a real debugger) are in tests/e2e/ (scenarios, comment-mode, debug-tools, panel).
 *
 * - SEC-H5   browser_new_tab keeps to the allowed origins (newTabRefusal)
 * - SEC-M8   the bridge socket and the side-panel messages refuse a malformed port / session id
 * - SEC-M11  the "agent is opening this address" hold is counted, so two opens of one address do not release each other
 * - SEC-H8   a sensitive field's value is never kept by the recorder
 * - BUG-H3   one debugger attach per tab at a time, even when a detach lands mid-attach
 * - SEC-H10  a person's "Cancel" on the debugging bar survives a service-worker restart
 * - BUG-H2   the side panel keeps its keepalive port after its own 20 s rebuild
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

// ─── SEC-M11: the agent-tab hold is counted ──────────────────────────────────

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

// ─── SEC-M8: bridge input is validated ──────────────────────────────────────

const { isValidPort, isValidAgentMessage } = await import('../src/bridge/websocket-bridge.ts');

test('SEC-M8: only whole numbers from 1 to 65535 are ports', () => {
  for (const ok of [1, 80, 9334, 65535]) assert.equal(isValidPort(ok), true, String(ok));
  for (const bad of [0, -1, 65536, 1.5, NaN, Infinity, '9334', null, undefined, {}, [9334], true]) assert.equal(isValidPort(bad), false, String(bad));
});

test('SEC-M8: a session message without a string session id is refused', () => {
  assert.equal(isValidAgentMessage({ type: 'session_start', session: 's1' }), true);
  for (const type of ['session_start', 'session_end', 'session_update']) {
    assert.equal(isValidAgentMessage({ type }), false, `${type} with no session`);
    assert.equal(isValidAgentMessage({ type, session: 7 }), false, `${type} with a numeric session`);
    assert.equal(isValidAgentMessage({ type, session: '' }), false, `${type} with an empty session`);
  }
  assert.equal(isValidAgentMessage({ type: 'cancel', id: 'a', session: 's1' }), true);
  assert.equal(isValidAgentMessage({ type: 'cancel', id: 'a' }), false);
  assert.equal(isValidAgentMessage({ type: 'nonsense', session: 's1' }), false);
  assert.equal(isValidAgentMessage(null), false);
});

test('SEC-M8: setPort ignores a value that is not a port; bridgePort reports the real one', async () => {
  const { WebSocketBridge } = await import('../src/bridge/websocket-bridge.ts');
  const bridge = new WebSocketBridge({ onMessage: () => {}, onStatusChange: () => {} }, { browser: 'chrome', instanceId: 'i', token: 't' }, 9334);
  assert.equal(bridge.bridgePort, 9334);
  for (const bad of [0, 70000, -5, 9334.5, '9999', null, undefined, NaN]) {
    bridge.setPort(bad);
    assert.equal(bridge.bridgePort, 9334, `setPort(${String(bad)}) keeps the port`);
  }
});

// ─── BUG-H3 / SEC-H10: the debugger attach in input.ts ──────────────────────

const input = await import('../src/actions/input.ts');
const inputs = [input];
let tab = 5000;

test.after(() => {
  // Let every fake tab go, so no per-tab idle timer keeps the test process alive.
  for (const mod of inputs) for (let tabId = 5000; tabId < tab + 10; tabId += 1) mod.markDetached(tabId);
});

test('BUG-H3: a detach that lands while an attach is in flight does not let a second attach start beside it', async () => {
  const tabId = tab++;
  attachCalls = [];
  let release;
  attachGate = new Promise((r) => { release = r; });
  try {
    const first = input.ensureDebuggerAttached(tabId);
    await flush();
    assert.deepEqual(attachCalls, [tabId], 'one attach so far');
    // Chrome tells us the session ended (a navigation, DevTools) while our attach is still being set up.
    fire('debugger.onDetach', { tabId }, 'target_closed');
    const second = input.ensureDebuggerAttached(tabId);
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
  await input.ensureDebuggerAttached(tabId);
  // CANCEL_GRACE_MS after the attach: the cancel is the person's, not Chrome's startup quirk.
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try { fire('debugger.onDetach', { tabId }, 'canceled_by_user'); } finally { Date.now = realNow; }
  await flush(); await flush();
  assert.ok(sessionStore.bz_user_detached?.includes(tabId), `stored: ${JSON.stringify(sessionStore)}`);
  await assert.rejects(input.ensureDebuggerAttached(tabId), (err) => err.code === 'PERMISSION_REQUIRED', 'and the tab stays the person\'s');
});

test('SEC-H10: after a worker restart the stored Cancel is still honoured', async () => {
  // A new worker is a new module instance: load input.ts again, with the session storage the old one wrote.
  const tabId = tab++;
  sessionStore = { bz_user_detached: [tabId] };
  storageSlow = true;
  const fresh = await import(`../src/actions/input.ts?restart=${tabId}`);
  inputs.push(fresh);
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
  await input.ensureDebuggerAttached(tabId); // the worker believes it is attached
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

// ─── BUG-H2: the side panel's keepalive port ────────────────────────────────

test('BUG-H2: the keepalive port is rebuilt by the panel itself every 20 s, and a worker-side drop reconnects once', async (t) => {
  globalThis.location = { search: '?tab=77' };
  const opened = []; // one entry per chrome.runtime.connect
  chromeStub.runtime.connect = ({ name }) => {
    const port = { name, disconnected: false, handlers: [], onDisconnect: { addListener: (fn) => port.handlers.push(fn) },
      // Like Chrome: disconnect() on our side does NOT fire our own onDisconnect.
      disconnect() { port.disconnected = true; } };
    opened.push(port);
    return port;
  };
  chromeStub.runtime.sendMessage = async () => undefined; // api.ts asks the worker for its state when it loads
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = await import('../src/sidepanel/api.ts');
  const count = (name) => opened.filter((p) => p.name === name).length;

  // Loading the module (Settings does this) opens nothing: it is not a side panel.
  assert.equal(opened.length, 0, 'importing api.ts opens no port');
  api.holdPanelPorts();
  api.holdPanelPorts(); // idempotent
  assert.equal(count('sidepanel-keepalive'), 1);
  assert.equal(count('sidepanel-tab:77'), 1);

  // 20 s later the panel closes its keepalive and opens a new one: exactly one.
  t.mock.timers.tick(20_000);
  assert.equal(opened.filter((p) => p.name === 'sidepanel-keepalive' && p.disconnected).length, 1, 'the old keepalive was closed');
  assert.equal(count('sidepanel-keepalive'), 2, 'and a new one opened');
  // A second rebuild, a third: the chain does not stop after the first.
  t.mock.timers.tick(20_000);
  t.mock.timers.tick(20_000);
  assert.equal(count('sidepanel-keepalive'), 4);

  // The worker stops: its onDisconnect fires, and the panel reconnects after a second, once, with no second timer chain.
  const live = opened.filter((p) => p.name === 'sidepanel-keepalive' && !p.disconnected).at(-1);
  for (const fn of live.handlers) fn();
  t.mock.timers.tick(1000);
  assert.equal(count('sidepanel-keepalive'), 5, 'one reconnect');
  t.mock.timers.tick(19_000);
  assert.equal(count('sidepanel-keepalive'), 5, 'the dropped port\'s own rebuild timer is cancelled: no second connection');
  t.mock.timers.tick(1_000);
  assert.equal(count('sidepanel-keepalive'), 6, 'the new port rebuilds on its own schedule');
});

// ─── SEC-H8: the recorder never keeps a sensitive field's value ─────────────

test('SEC-H8: noteRecorded keeps an ordinary value so it is not recorded twice, and no copy of a sensitive one', async () => {
  const { noteRecorded, recordedValues } = await import('../src/engine/recorder.ts');
  const text = {};
  assert.equal(noteRecorded(text, 'Ada', false), true);
  assert.equal(noteRecorded(text, 'Ada', false), false, 'the same value is not recorded again (change, then Enter)');
  assert.equal(noteRecorded(text, 'Ada L', false), true, 'a new value is');
  const secret = {};
  assert.equal(noteRecorded(secret, 'hunter2', true), true);
  assert.equal(noteRecorded(secret, 'hunter2', true), false, 'recorded once');
  assert.equal(recordedValues.has(secret), false, 'no entry in the value map for a sensitive field');
  // A sensitive field's remembered state holds no value at all: a changed secret is still "already recorded".
  assert.equal(noteRecorded(secret, 'another-secret', true), false);
});

// ─── BUG-H3: a zoom after a device keeps the hold that the conditions share ──

const { LIMITS } = await import('../src/types/limits.ts');
const PHONE = { name: 'Test phone', width: 390, height: 844, scale: 3, mobile: true, touch: true, userAgent: 'TestUA', platform: 'Test' };

/** What page_viewport { device } does: attach, apply, hold once, mark the record. */
async function deviceOn(tabId) {
  await input.ensureDebuggerAttached(tabId);
  await emulation.applyEmulation(tabId, PHONE);
  input.holdDebugger(tabId);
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
  input.holdDebugger(tabId); // another action's own hold on the tab
  await emulation.applyZoom(tabId, 1.5);
  detachCalls.length = 0;
  t.mock.timers.tick(LIMITS.DEBUGGER_IDLE_MS + 1000);
  assert.ok(!detachCalls.includes(tabId), 'the other action keeps its hold');
  input.releaseDebugger(tabId);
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
  input.releaseDebugger(tabId);
});

// ─── perf 3b-1: keepRendering's stop timer after a failed start ──────────────────────────────────────────────

test('perf 3b-1: a screencast that failed to start leaves a stop timer that must not stop the next start early', async (t) => {
  const tabId = tab++;
  // Timers are mocked before the attach, so the tab's idle-detach timer is a mocked one too (a real one would outlive the test).
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  await input.ensureDebuggerAttached(tabId);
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
    input.markDetached(tabId);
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
    input.releaseDebugger(tabId);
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
  input.releaseDebugger(tabId);
});

test('perf 3b-2: page_emulate reset still names the fields Chrome cleared, in order, and leaves out the one it refused', async () => {
  const tabId = tab++;
  const set = await emulation.doEmulate('p3', emuCtx(tabId), ALL_CONDITIONS);
  assert.equal(set.success, true, JSON.stringify(set));
  sendHandler = (t, method) => (t === tabId && method === 'Emulation.setTimezoneOverride' ? new Error('Chrome says no') : {});
  try {
    const out = await emulation.doEmulate('p4', emuCtx(tabId), { reset: true });
    assert.deepEqual(out.data.evidence.cleared, ['network', 'cpuRate', 'media', 'geolocation', 'locale']);
  } finally {
    sendHandler = () => ({});
  }
  await emulation.resetViewport(tabId, true);
  input.releaseDebugger(tabId);
});

// ─── perf 3b-2: the side panel's state delta ───────────────────────────────────────────────────────────────

const { createStateDelta, logFingerprint } = await import('../src/background/state-delta.ts');

const logEntry = (n, status = 'success') => ({ timestamp: 1_700_000_000_000 + n, source: 'ai', action: 'click', details: `target=Button ${n}`, status });
const baseState = (over = {}) => ({
  connected: true, sessions: [], actionLog: [], activity: null, sharedTabs: [], profile: null, connectedProfiles: [],
  conflictReason: null, authorizationError: null, versionError: null, paired: true, bridgePort: 9334, nativeHost: true,
  nativeError: null, comments: { activeTabId: null, comments: [] }, viewports: [],
  ...over,
});

test('perf 3b-2: a slice that did not change is not written out again; one that did is sent, whichever way it changed', () => {
  const tracker = createStateDelta();
  const log = [logEntry(1, 'pending'), logEntry(2)];
  let comments = { activeTabId: 5, comments: [] };
  const state = () => baseState({ actionLog: log, comments });

  const first = tracker.delta(state());
  assert.deepEqual(Object.keys(first).sort(), Object.keys(state()).sort(), 'the first broadcast sends every key');
  assert.equal(tracker.delta(state()), null, 'nothing changed, nothing sent');

  log[0].status = 'success'; // the log entry of a finished action is edited in place
  assert.deepEqual(Object.keys(tracker.delta(state())), ['actionLog'], 'an in-place status change is sent');
  assert.equal(tracker.delta(state()), null);

  log.push(logEntry(3));
  assert.deepEqual(Object.keys(tracker.delta(state())), ['actionLog'], 'an appended entry is sent');
  log.splice(0, 2);
  assert.deepEqual(Object.keys(tracker.delta(state())), ['actionLog'], 'a trim is sent');

  comments = { activeTabId: 5, comments: [{ cid: 'c1', text: 'hi' }] };
  assert.deepEqual(Object.keys(tracker.delta(state())), ['comments'], 'a new comment state is sent');

  // The other keys are still compared by value: a new object with the same content is not a change.
  assert.equal(tracker.delta(baseState({ actionLog: log, comments, sessions: [] })), null);
  assert.deepEqual(Object.keys(tracker.delta(baseState({ actionLog: log, comments, bridgePort: 9400 }))), ['bridgePort']);
});

test('perf 3b-2: comment screenshots and the activity log are not stringified on a broadcast where they did not change', () => {
  let commentWrites = 0;
  let logWrites = 0;
  const comments = { activeTabId: 1, comments: [{ screenshot: 'A'.repeat(1000) }], toJSON() { commentWrites++; return { activeTabId: 1 }; } };
  const log = [logEntry(1)];
  log.toJSON = () => { logWrites++; return []; };
  const tracker = createStateDelta();
  const state = (over = {}) => baseState({ actionLog: log, comments, ...over });
  tracker.delta(state());
  for (let i = 0; i < 10; i++) tracker.delta(state({ activity: { sessionId: 's', text: `step ${i}`, since: i } }));
  assert.equal(commentWrites, 0, 'the screenshots were never written out');
  assert.equal(logWrites, 0, 'neither was the log');
});

test('perf 3b-2: after the panel read the whole state, the next broadcast sends every key again', () => {
  const tracker = createStateDelta();
  const state = baseState({ actionLog: [logEntry(1)] });
  tracker.delta(state);
  assert.equal(tracker.delta(state), null);
  tracker.reset();
  assert.equal(Object.keys(tracker.delta(state)).length, Object.keys(state).length);
});

test('perf 3b-2: the log fingerprint tells a pending entry from a finished one, and an append from a trim', () => {
  const a = [logEntry(1, 'pending')];
  assert.notEqual(logFingerprint(a), logFingerprint([logEntry(1, 'success')]));
  assert.notEqual(logFingerprint(a), logFingerprint([...a, logEntry(2)]));
  assert.notEqual(logFingerprint([logEntry(1), logEntry(2)]), logFingerprint([logEntry(2)]));
  assert.equal(logFingerprint(a), logFingerprint([logEntry(1, 'pending')]));
});

// ─── perf 3b-2: bounded records ────────────────────────────────────────────────────────────────────────────

const { setBounded } = await import('../src/utils/bounded-map.ts');

test('perf 3b-2: setBounded keeps the newest entries, and setting a key again makes it the newest', () => {
  const map = new Map();
  for (let i = 0; i < 10; i++) setBounded(map, `doc${i}`, `s${i}`, 4);
  assert.deepEqual([...map.keys()], ['doc6', 'doc7', 'doc8', 'doc9'], 'the oldest went first');
  setBounded(map, 'doc6', 'again', 4);
  setBounded(map, 'doc10', 's10', 4);
  assert.deepEqual([...map.keys()], ['doc8', 'doc9', 'doc6', 'doc10'], 'a key set again is not the next to go');
  assert.equal(map.get('doc6'), 'again');
  for (let i = 0; i < 1000; i++) setBounded(map, `x${i}`, i, 4);
  assert.equal(map.size, 4);
});
