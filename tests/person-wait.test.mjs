/** Waiting for the person inside the call that needs them (D-0.10-6): the MCP server's half, without a browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createPersonWait, personWaitMs, PERSON_WAIT_MS, HOLD_MS } = require('../bridge-server/person-wait.js');

const asked = (approvalId = 'a1') => ({ ok: false, state: 'needs_user', approvalId, error: { code: 'USER_CONFIRMATION_REQUIRED' }, summary: 'asked' });
const paused = () => ({ ok: true, state: 'needs_user', pauseId: 'p1', traceId: 'first', summary: 'Your turn' });
const done = (summary = 'done') => ({ ok: true, state: 'completed', summary });

/** `answers` are what the extension says to each repeated call, in order; the last one repeats. */
function waiter(answers, budgetMs = PERSON_WAIT_MS) {
  const calls = [];
  const executeTool = async (tool, args) => {
    calls.push({ tool, args });
    return { env: structuredClone(answers[Math.min(calls.length, answers.length) - 1]), extra: [] };
  };
  return { calls, wait: createPersonWait({ executeTool, budgetMs }) };
}
const click = { tool: 'element_click', args: { target: { name: 'Pay' } } };

test('an approval: the same call is repeated with its id until the person answers', async () => {
  const { calls, wait } = waiter([asked(), done()]);
  const out = await wait({ env: asked() }, click);
  assert.equal(out.env.ok, true);
  assert.equal(typeof out.env.evidence.waitedForPersonMs, 'number');
  assert.equal(out.byPerson, false, 'the agent did this step, so a recording keeps it');
  assert.deepEqual(calls, [1, 2].map(() => ({ tool: 'element_click', args: { target: { name: 'Pay' }, approvalId: 'a1' } })));
});

test('an approval: a no ends the wait at once', async () => {
  const { calls, wait } = waiter([{ ok: false, state: 'blocked', error: { code: 'POLICY_BLOCKED' }, summary: 'denied' }]);
  const out = await wait({ env: asked() }, click);
  assert.equal(out.env.error.code, 'POLICY_BLOCKED');
  assert.equal(calls.length, 1);
});

test('nobody answers: no hold starts that would end after the budget, and the result says how to go on', async () => {
  const { calls, wait } = waiter([asked()]);
  const out = await wait({ env: asked() }, { ...click, startedAt: Date.now() - (PERSON_WAIT_MS - HOLD_MS + 1) });
  assert.equal(calls.length, 0);
  assert.equal(out.env.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.match(out.env.nextAction, /again now with approvalId "a1": it waits/);
  assert.match(out.env.nextAction, /Do not end your turn/);
});

test('a hand-off: Done gives the call its result, marked as the person\'s own step', async () => {
  const { calls, wait } = waiter([paused(), done('The person finished')]);
  const out = await wait({ env: paused() }, { tool: 'field_fill', args: { value: 'x' } });
  assert.equal(out.env.summary, 'The person finished');
  assert.equal(out.env.traceId, 'first');
  assert.equal(out.byPerson, true);
  assert.deepEqual(calls.map((c) => c.tool), ['task_resume', 'task_resume']);
});

test('a hand-off nobody finishes stays a hand-off, with task_resume as the way on; task_resume itself never nests', async () => {
  const late = Date.now() - PERSON_WAIT_MS;
  const { calls, wait } = waiter([paused()]);
  const out = await wait({ env: paused() }, { tool: 'task_pause', args: {}, startedAt: late });
  assert.equal(out.env.pauseId, 'p1');
  assert.match(out.env.nextAction, /Call task_resume now/);
  await wait({ env: paused() }, { tool: 'task_resume', args: {} });
  assert.equal(calls.length, 0);
});

test('the bypass question is asked again without an id', async () => {
  const { calls, wait } = waiter([{ ...done(), mode: 'bypass' }]);
  const out = await wait({ env: asked(null) }, { tool: 'browser_set_mode', args: { mode: 'bypass' } });
  assert.equal(out.env.mode, 'bypass');
  assert.deepEqual(calls, [{ tool: 'browser_set_mode', args: { mode: 'bypass' } }]);
});

test('a cancelled call stops waiting; a budget of 0 never waits; every other result passes through untouched', async () => {
  const { calls, wait } = waiter([asked()]);
  await wait({ env: asked() }, { ...click, cancelled: () => true });
  const off = waiter([done()], 0);
  const same = asked();
  assert.equal((await off.wait({ env: same }, click)).env, same);
  const plain = done();
  assert.deepEqual(await wait({ env: plain }, click), { env: plain, extra: undefined, byPerson: false });
  assert.equal(calls.length + off.calls.length, 0);
  assert.deepEqual(plain, done());
});

test('BROWSERZAP_PERSON_WAIT_MS: default, off, a number, the ceiling, and nonsense', () => {
  assert.equal(personWaitMs(undefined), PERSON_WAIT_MS);
  assert.equal(personWaitMs(''), PERSON_WAIT_MS);
  assert.equal(personWaitMs('0'), 0);
  assert.equal(personWaitMs('90000'), 90_000);
  assert.equal(personWaitMs('99999999'), 300_000);
  assert.equal(personWaitMs('soon'), PERSON_WAIT_MS);
  assert.equal(personWaitMs('-5'), PERSON_WAIT_MS);
  assert.ok(PERSON_WAIT_MS < 60_000, 'many MCP clients give up on a call after 60 s');
});
