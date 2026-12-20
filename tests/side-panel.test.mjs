/**
 * The side panel's link to the service worker: its keepalive port (BUG-H2) and the state delta the worker broadcasts to
 * it (perf 3b-2). The chrome stand-in is the small one these need: loose namespaces, event stubs and
 * `chrome.runtime.connect` that the BUG-H2 test replaces with a recording one.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

// ─── A chrome stand-in ───────────────────────────────────────────────────────

const events = new Map();
function chromeEvent(name) {
  return {
    addListener: (fn) => { if (!events.has(name)) events.set(name, []); events.get(name).push(fn); },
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


const chromeStub = loose('chrome');
Object.assign(chromeStub, {
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: { get: async () => ({}), set: async () => {} },
    onChanged: chromeEvent('storage.onChanged'),
  },
  runtime: { id: 'test-extension', getURL: (p = '') => `chrome-extension://test-extension/${p}`, onMessage: chromeEvent('runtime.onMessage'), onConnect: chromeEvent('runtime.onConnect') },
});
globalThis.chrome = chromeStub;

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
