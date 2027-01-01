/**
 * A call that needs the person waits for them (D-0.10-6), in real Chromium and with the wait people really get.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e person-wait.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Every test makes ONE call and answers it a moment later, the way a person does. Before 0.9.3 the call came back at
 * once, and an agent that ended its turn there never saw the answer.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = await agent('');
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

/** `wait` is BROWSERZAP_PERSON_WAIT_MS; empty is the default. */
async function agent(wait) {
  const started = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_PERSON_WAIT_MS: wait } });
  await until(() => started.stderr().includes('session_registered'), { what: 'MCP session' });
  return started;
}

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { mcp: () => mcp });
    await fn(t);
  });
}

const open = async (page) => {
  const opened = await mcp.call('browser_navigate', { url: `${base}/${page}` });
  assert.equal(opened.ok, true, opened.summary);
};
/** Press a button of the side panel once it is there. */
const press = (selector) => until(() => stack.panelEval(`(() => { const b = document.querySelector('${selector}'); b?.click(); return Boolean(b); })()`), { what: selector });
/** The same for every agent the panel shows: two are connected in some tests. */
const pressAll = (selector) => until(() => stack.panelEval(`(() => { const all = [...document.querySelectorAll('${selector}')]; all.forEach((b) => b.click()); return all.length > 0; })()`), { what: selector });
const APPROVE = '.approval-btn[data-decision="approve"]';
/** The call is still open: nothing came back while the person was reading. */
async function stillOpen(call, ms = 1500) {
  let done = false;
  void call.then(() => { done = true; });
  await new Promise((resolve) => setTimeout(resolve, ms));
  assert.equal(done, false, 'the call must wait for the person');
}

e2e('Approve once: the same call waits, then does it; the next one asks again', async () => {
  await open('look.html');
  const call = mcp.call('element_click', { target: { name: 'Delete order' } });
  await until(() => stack.panelEval(`Boolean(document.querySelector('${APPROVE}'))`), { what: 'the question' });
  // Longer than one hold of the extension: the wait goes on across holds, on the same question.
  await stillOpen(call, 6500);
  assert.equal(await stack.panelEval(`document.querySelectorAll('${APPROVE}').length`), 1, 'one question, not one per hold');
  await press(APPROVE);
  const done = await call;
  assert.equal(done.ok, true, done.summary);
  assert.ok(done.evidence.waitedForPersonMs > 6000);
  assert.deepEqual(await stack.pageEval('look.html', 'window.__log'), ['deleted']);

  const next = mcp.call('element_click', { target: { name: 'Delete order' } });
  await stillOpen(next, 800);
  await press('.approval-btn[data-decision="deny"]');
  const denied = await next;
  assert.equal(denied.error?.code, 'POLICY_BLOCKED', denied.summary);
  assert.deepEqual(await stack.pageEval('look.html', 'window.__log'), ['deleted'], 'a no is a no');
});

e2e('Always allow on this site: the waiting call goes ahead, and later ones do not ask', async () => {
  await open('look.html?always');
  const call = mcp.call('element_click', { target: { name: 'Delete order' } });
  await press('.approval-always');
  assert.equal((await call).ok, true);
  const later = await mcp.call('element_click', { target: { name: 'Delete order' } });
  assert.equal(later.ok, true, later.summary);
  assert.equal(later.evidence.allowedBySettings, true);
  assert.deepEqual(await stack.pageEval('look.html', 'window.__log'), ['deleted', 'deleted']);
});

e2e('an OK is for the button on this page: taking over ends it, and so does another page', async () => {
  const quick = await agent('0');
  try {
    const ask = () => quick.call('element_click', { target: { name: 'Pay now' } });
    const pending = async (why) => {
      const asked = await ask();
      assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', `${why}: ${asked.summary}`);
      return asked;
    };
    const go = async (query) => {
      const result = await quick.call('browser_navigate', { url: `${base}/press-safety.html?${query}` });
      assert.equal(result.ok, true, `${query}: ${result.error?.code ?? ''} ${result.summary}`);
    };
    const log = (query) => stack.pageEval(`press-safety.html?${query}`, 'window.__log');
    await go('order=1');
    await pending('first');
    await press(APPROVE);
    await go('order=2');
    await pending('the OK was given for order 1');
    assert.deepEqual(await log('order=2'), []);
    await press(APPROVE);
    await until(() => stack.panelEval(`!document.querySelector('${APPROVE}')`), { what: 'the answer to be taken' });
    // The person takes the tab before the agent used the OK, and gives it back.
    await pressAll('.mode-btn[data-mode="user"]');
    await until(async () => (await quick.call('page_inspect')).error?.code === 'USER_ACTION_REQUIRED', { what: 'the tab with the person' });
    await pressAll('.mode-btn[data-mode="collaborative"]');
    await until(async () => (await quick.call('page_inspect')).ok, { what: 'control back with the agent' });
    await pending('the OK ended when the person took over');
    assert.deepEqual(await log('order=2'), []);
    await press(APPROVE);
    assert.equal((await ask()).ok, true, 'asked and answered here, it goes ahead');
    assert.deepEqual((await log('order=2')).filter((what) => what === 'paid'), ['paid'], 'pressed once');
  } finally {
    await quick.stop();
  }
});

e2e('Your turn: form_fill waits for the password the person types, then fills the rest', async () => {
  await open('secrets.html');
  const call = mcp.call('form_fill', { fields: [
    { target: { label: 'Password' }, value: 'not-used' },
    { target: { label: 'Email' }, value: 'ana@example.test' },
  ] });
  await until(() => stack.panelEval(`Boolean(document.querySelector('.user-done-btn'))`), { what: 'the hand-off' });
  await stillOpen(call);
  await stack.pageEval('secrets.html', `document.getElementById('password').value = 'typed-by-person'`);
  await press('.user-done-btn');
  const done = await call;
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.evidence.fields[0].byPerson, true);
  assert.equal(await stack.pageEval('secrets.html', `document.getElementById('password').value + '|' + document.getElementById('email').value`), 'typed-by-person|ana@example.test');
  assert.doesNotMatch(JSON.stringify(done), /typed-by-person|not-used/);
});

e2e('Your turn: Done on an empty field does not count as filled', async () => {
  await open('secrets.html?empty');
  const call = mcp.call('form_fill', { fields: [
    { target: { label: 'Password' }, value: 'not-used' },
    { target: { label: 'Email' }, value: 'ana@example.test' },
  ] });
  await press('.user-done-btn');
  const done = await call;
  assert.equal(done.ok, false, done.summary);
  assert.match(done.summary, /still looks empty/);
  assert.equal(await stack.pageEval('secrets.html', `document.getElementById('email').value`), '');
});

e2e('task_pause comes back when the person is done, not before', async () => {
  await open('look.html?pause');
  const call = mcp.call('task_pause', { message: 'Please solve the puzzle.' });
  await until(() => stack.panelEval(`Boolean(document.querySelector('.user-done-btn'))`), { what: 'the hand-off' });
  await stillOpen(call);
  await press('.user-done-btn');
  const done = await call;
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.state, 'completed');
  assert.match(done.summary, /handed control back/);
});

e2e('bypass mode: one browser_set_mode call waits for the yes', async () => {
  await mcp.call('browser_close_tab', { all: true });
  const call = mcp.call('browser_set_mode', { mode: 'bypass' });
  await until(() => stack.pageEval('mode.html', `document.getElementById('mode-bypass-btn')?.disabled === false`).catch(() => false), { what: 'the question' });
  await stillOpen(call, 5500);
  await stack.userInput('mode.html', [{ click: '#mode-bypass-btn' }]).catch((err) => {
    if (!/closed|detached|not found|No session/i.test(err.message)) throw err;
  });
  const done = await call;
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.mode, 'bypass');
});

e2e('nobody answers: the call ends in time and says how to go on; an answer given later still counts, without the id', async () => {
  const short = await agent('22000');
  try {
    assert.equal((await short.call('browser_navigate', { url: `${stack.fixtures.alt ?? base}/press-safety.html` })).ok, true);
    const asked = await short.call('element_click', { target: { name: 'Pay now' } });
    assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
    assert.match(asked.nextAction, /exact call again now with approvalId ".+": it waits/);
    assert.match(asked.nextAction, /Do not end your turn/);
    await press(APPROVE);
    // The agent had stopped waiting: the panel tells the person what to do.
    await until(() => stack.panelEval(`document.body.innerText.includes('your agent had stopped waiting')`), { what: 'the word that the agent stopped' });
    const again = await short.call('element_click', { target: { name: 'Pay now' } });
    assert.equal(again.ok, true, again.summary);
  } finally {
    await short.stop();
  }
});
