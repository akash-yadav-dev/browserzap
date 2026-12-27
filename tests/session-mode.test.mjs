/**
 * Session mode (src/background/session-mode.ts, D-0.10-3): an agent chooses default or bypass mode before its task
 * begins; bypass needs the person's yes in BrowserZap's own window; nothing the agent does changes it after that.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

const settled = () => new Promise((resolve) => setImmediate(resolve));

const store = { local: {}, session: {} };
const area = (name) => ({
  get: async (key) => (typeof key === 'string' ? { [key]: structuredClone(store[name][key]) } : structuredClone(store[name])),
  set: async (values) => { Object.assign(store[name], structuredClone(values)); },
  remove: async (key) => { delete store[name][key]; },
});
const event = { addListener() {}, removeListener() {} };
/** Windows this extension opened and closed, in order. */
const opened = [];
const removed = [];
let nextWindow = 100;
let openWindow = async () => ({ id: nextWindow++ });
globalThis.chrome = {
  storage: { local: area('local'), session: area('session'), onChanged: event },
  alarms: { create() {}, clear: async () => true, onAlarm: event },
  notifications: { create() {}, clear: async () => true },
  windows: {
    create: async (options) => { opened.push(options); return openWindow(); },
    remove: async (id) => { removed.push(id); },
  },
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => {}, onMessage: event },
  tabs: { onRemoved: event, onUpdated: event, query: async () => [], get: async () => null },
};

const mode = await import('../src/background/session-mode.ts');
const { sessions } = await import('../src/background/session-store.ts');
const { connectBroadcast } = await import('../src/background/broadcast.ts');
const { setBypassMode } = await import('../src/background/bypass.ts');
connectBroadcast({ updateBadge() {}, getState: () => ({}), applyUpdateWhenIdle() {} });

function agent(id) {
  const session = { id, name: 'Claude', ownedTabIds: new Set(), activeTabId: null };
  sessions.set(id, session);
  return session;
}
const call = (session, wanted, signal = new AbortController().signal) =>
  mode.handleSetMode({ type: 'action', id: 'c1', session: session.id, action: 'set_mode', params: { mode: wanted } }, session, signal);
const questionId = () => new URL(`chrome-extension://test/${opened.at(-1).url}`).searchParams.get('id');

test.beforeEach(async () => {
  for (const id of [...sessions.keys()]) { mode.forgetMode(id); sessions.delete(id); }
  await setBypassMode({ enabled: false });
  opened.length = 0;
  removed.length = 0;
});

test('an agent that asks for nothing follows the person\'s own switch', async () => {
  const session = agent('a');
  assert.equal(mode.inBypass(session), false);
  await setBypassMode({ enabled: true });
  assert.equal(mode.inBypass(session), true);
});

test('default mode is granted at once and holds even while the person\'s switch is on', async () => {
  const session = agent('a');
  await setBypassMode({ enabled: true });
  const result = await call(session, 'default');
  assert.equal(result.success, true);
  assert.equal(result.data.mode, 'default');
  assert.equal(mode.inBypass(session), false);
  assert.equal(opened.length, 0, 'nobody is asked for less risk');
});

test('bypass mode waits for the person\'s yes in BrowserZap\'s own window, and covers this agent only', async () => {
  const session = agent('a');
  const other = agent('b');
  const pending = call(session, 'bypass');
  await settled();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].type, 'popup');
  assert.deepEqual(mode.readQuestion(questionId()), { name: 'Claude' });
  assert.equal(mode.inBypass(session), false, 'asking changes nothing');
  assert.equal(mode.answerQuestion(questionId(), true), true);
  const result = await pending;
  assert.equal(result.success, true);
  assert.equal(result.data.mode, 'bypass');
  assert.equal(mode.inBypass(session), true);
  assert.equal(mode.inBypass(other), false);
  assert.equal(removed.length, 1, 'the window goes with the answer');
});

test('a no, or closing the window, keeps default mode and the agent may not ask again', async () => {
  for (const no of [() => mode.answerQuestion(questionId(), false), () => mode.onQuestionWindowClosed(nextWindow - 1)]) {
    const session = agent(`a${opened.length}`);
    const pending = call(session, 'bypass');
    await settled();
    const windows = opened.length;
    no();
    const result = await pending;
    assert.equal(result.code, 'PERMISSION_REQUIRED');
    assert.equal(mode.inBypass(session), false);
    mode.resetMode(session); // a new task of the same agent
    assert.equal((await call(session, 'bypass')).code, 'PERMISSION_REQUIRED');
    assert.equal(opened.length, windows, 'no second window');
  }
});

test('once the task began the agent cannot change the mode, in either direction', async () => {
  const session = agent('a');
  mode.lockMode(session);
  const up = await call(session, 'bypass');
  assert.equal(up.code, 'PERMISSION_REQUIRED');
  assert.equal(opened.length, 0, 'the person is not even asked');
  await setBypassMode({ enabled: true });
  assert.equal((await call(session, 'default')).code, 'PERMISSION_REQUIRED');
  assert.equal((await call(session, 'bypass')).data.fixed, true, 'asking for the mode it has is an answer, not a change');
});

test('a task that begins while the question is up runs in default mode, and a late yes changes nothing', async () => {
  const session = agent('a');
  const pending = call(session, 'bypass');
  await settled();
  const id = questionId();
  mode.lockMode(session);
  assert.equal((await pending).code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(mode.answerQuestion(id, true), false);
  assert.equal(mode.readQuestion(id), null);
  assert.equal(mode.inBypass(session), false);
});

test('two calls share one question', async () => {
  const session = agent('a');
  const both = [call(session, 'bypass'), call(session, 'bypass')];
  await settled();
  assert.equal(opened.length, 1);
  mode.answerQuestion(questionId(), true);
  assert.deepEqual((await Promise.all(both)).map((r) => r.success), [true, true]);
});

test('the person\'s own switch decides for every agent, also for one that started in bypass mode', async () => {
  const session = agent('a');
  const pending = call(session, 'bypass');
  await settled();
  mode.answerQuestion(questionId(), true);
  await pending;
  mode.lockMode(session);
  await setBypassMode({ enabled: false });
  mode.followSettings();
  assert.equal(mode.inBypass(session), false);
  assert.equal((await call(session, 'bypass')).code, 'PERMISSION_REQUIRED', 'and the agent cannot take it back');
});

test('asking for bypass while the person\'s switch is on leaves the person\'s timer in charge', async () => {
  const session = agent('a');
  await setBypassMode({ enabled: true, durationMs: 60_000 });
  assert.equal((await call(session, 'bypass')).success, true);
  assert.equal(session.mode, undefined);
  assert.equal(opened.length, 0);
});

test('the mode ends with the task', async () => {
  const session = agent('a');
  const pending = call(session, 'bypass');
  await settled();
  mode.answerQuestion(questionId(), true);
  await pending;
  mode.lockMode(session);
  mode.resetMode(session);
  assert.equal(mode.inBypass(session), false);
  assert.equal(session.modeLocked, false);
});

test('a worker restart keeps the mode; a session that holds tabs has begun, whatever the store says', async () => {
  const session = agent('a');
  const pending = call(session, 'bypass');
  await settled();
  mode.answerQuestion(questionId(), true);
  await pending;
  mode.lockMode(session);
  assert.deepEqual(await mode.loadMode('a', true), { mode: 'bypass', modeLocked: true, modeRefused: false });
  store.session = {};
  assert.deepEqual(await mode.loadMode('a', true), { mode: undefined, modeLocked: true, modeRefused: false });
  assert.deepEqual(await mode.loadMode('new', false), { mode: undefined, modeLocked: false, modeRefused: false });
});

test('a window Chrome will not open, a cancelled call and a wrong word change nothing', async () => {
  const session = agent('a');
  openWindow = async () => { throw new Error('no window'); };
  assert.equal((await call(session, 'bypass')).code, 'INTERNAL');
  openWindow = async () => ({ id: nextWindow++ });
  const controller = new AbortController();
  const pending = call(session, 'bypass', controller.signal);
  await settled();
  controller.abort();
  assert.equal((await pending).success, false);
  assert.equal((await call(session, 'auto')).code, 'INVALID_ARGUMENT');
  assert.equal(mode.inBypass(session), false);
});

test('workflows from the side panel follow the person\'s switch only', async () => {
  assert.equal((await call(agent('panel'), 'bypass')).code, 'INVALID_ARGUMENT');
  assert.equal(opened.length, 0);
});
