/**
 * Phase 9 in real Chromium: the side-panel workflow library and teach by
 * demonstration, with NO agent connected — only the bridge, the extension and
 * the person's own (trusted) input through Chrome's input pipeline.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, until, sleep, ROOT } from './harness.mjs';

let stack;
let base;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) skipReason = stack.skip;
  else base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    await fn(t);
  });
}

/** Message the service worker exactly as the side panel does. */
const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
const state = () => bg('get_state');
const panel = (expression) => stack.panelEval(expression);
const page = (fragment, expression) => stack.pageEval(fragment, expression);

async function save(definition) {
  const reply = await bg('panel', { op: 'save', args: { definition, overwrite: true } });
  assert.equal(reply.ok, true, JSON.stringify(reply.error));
}

async function runFromPanel(name, values = {}) {
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`!!document.querySelector('.wf-open[data-name="${name}"]')`), { what: `${name} in the library` });
  await panel(`document.querySelector('.wf-open[data-name="${name}"]').click()`);
  await until(() => panel(`!!document.querySelector('.wf-start[data-name="${name}"]')`), { what: 'parameter form' });
  for (const [key, value] of Object.entries(values)) {
    await panel(`document.querySelector('input[data-param="${key}"]').value = ${JSON.stringify(value)}`);
  }
  await panel(`document.querySelector('.wf-start[data-name="${name}"]').click()`);
}

const runStatus = async (wanted, timeout = 20000) =>
  until(async () => {
    const run = (await state()).workflowRun;
    return run && wanted.includes(run.status) ? run : null;
  }, { timeout, what: `run status ${wanted.join('/')}` });

async function approveInPanel() {
  const selector = `.approval-btn[data-decision="approve"]`;
  await until(() => panel(`!!document.querySelector('${selector}')`), { what: 'approval card in the side panel' });
  await panel(`document.querySelector('${selector}').click()`);
}

// ─── Library ─────────────────────────────────────────────────────────────────

e2e('library: a saved workflow runs from the side panel with a typed value, no agent connected', async () => {
  await save({
    name: 'fill-name',
    description: 'Put a name into the registration form',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{full_name}}' } },
    ],
  });
  await runFromPanel('fill-name', { full_name: 'Panel Person' });
  const run = await runStatus(['completed', 'failed']);
  assert.equal(run.status, 'completed', run.summary);
  assert.equal(await page('form.html', `document.getElementById('full-name').value`), 'Panel Person');
  assert.equal(JSON.stringify(await state()).includes('Panel Person'), false, 'the value is not kept in extension state');
  await until(() => panel(`/last run ok/i.test(document.getElementById('wf-list').innerText)`), { what: 'last result shown in the library' });
  const sessions = (await state()).sessions.map((s) => s.name);
  assert.deepEqual(sessions, ['BrowserZap workflows'], 'only the built-in panel session exists: no agent was involved');
  assert.match(await panel(`document.getElementById('status-badge').textContent`), /online/, 'the runner is not counted as an agent');
});

e2e('library: a consequential step waits for approval in the side panel, then the run continues by itself', async () => {
  await save({
    name: 'submit-form',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'element_click', args: { target: { name: 'Submit Registration' }, expect: { urlContains: 'submit-result.html' } } },
    ],
  });
  await runFromPanel('submit-form');
  const waiting = await runStatus(['awaiting_approval']);
  assert.match(waiting.summary, /approve/i);
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/, 'nothing happens before approval');
  await approveInPanel();
  const done = await runStatus(['completed', 'failed']);
  assert.equal(done.status, 'completed', done.summary);
  assert.equal(await page('submit-result.html', 'location.pathname'), '/submit-result.html');
});

e2e('library: a sensitive step stops for the person; Continue finishes the run', async () => {
  await save({
    name: 'with-password',
    params: { pw: { description: '"Password" is sensitive: you type it yourself during the run', default: '' } },
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: 'After Password' } },
    ],
  });
  await runFromPanel('with-password');
  const stopped = await runStatus(['needs_user', 'failed']);
  assert.equal(stopped.status, 'needs_user', stopped.summary);
  assert.equal(stopped.canContinueFrom, 2);
  assert.match(await panel(`document.getElementById('wf-run').innerText`), /Do step 2 yourself/);
  assert.equal(await page('form.html', `document.getElementById('password').value`), '', 'BrowserZap never types it');
  await stack.userInput('form.html', [{ click: '#password' }, { type: 'person-typed' }]);
  await panel(`document.querySelector('.wf-continue').click()`);
  const done = await runStatus(['completed', 'failed']);
  assert.equal(done.status, 'completed', done.summary);
  assert.equal(await page('form.html', `document.getElementById('full-name').value`), 'After Password');
});

e2e('library: Cancel stops a waiting run and nothing is clicked', async () => {
  await runFromPanel('submit-form');
  await runStatus(['awaiting_approval']);
  await panel(`document.querySelector('.wf-cancel').click()`);
  const run = await runStatus(['cancelled', 'failed']);
  assert.equal(run.code, 'CANCELLED');
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
});

// ─── Teach by demonstration ──────────────────────────────────────────────────

e2e('teach by demonstration: real clicks and typing become a workflow that replays with new values', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/form.html?teach=1`)}, active: true }).then((t) => t.id)`);
  await until(() => page('teach=1', `!!document.getElementById('submit-registration') && document.readyState === 'complete'`), { what: 'teaching tab' });
  const started = await bg('record_start', { tabId });
  assert.equal(started.ok, true, started.error);

  await stack.userInput('teach=1', [
    { click: '#full-name' }, { type: 'Demo Person' },
    { click: '#email' }, { type: 'demo@example.invalid' },
    { click: '#terms' },
  ]);
  // A page script faking input must not become a step.
  await page('teach=1', `(() => { const n = document.getElementById('nickname'); n.value = 'injected';
    n.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('reset-button')?.click(); })()`);
  await stack.userInput('teach=1', [{ click: '#submit-registration' }]);
  await until(() => page('submit-result.html', `document.readyState === 'complete'`), { what: 'submit navigation' });
  await sleep(500);
  await bg('record_stop');

  const rec = (await state()).recording;
  assert.equal(rec.stopped, true);
  const tools = rec.steps.map((s) => `${s.tool}:${JSON.stringify(s.args.target ?? s.args.url ?? '')}`);
  assert.deepEqual(rec.steps.map((s) => s.tool), ['browser_navigate', 'field_fill', 'field_fill', 'field_fill', 'element_click'], tools.join('\n'));
  assert.deepEqual(rec.steps[1].args.target, { label: 'Full name' });
  assert.equal(rec.steps[3].args.value, 'true', 'the checkbox is recorded as checked');
  assert.deepEqual(rec.steps[4].args.expect, { urlContains: '/submit-result.html' }, 'the navigating click verifies its destination');
  assert.equal(JSON.stringify(rec).includes('Demo Person'), false, 'typed values never reach the panel state');
  assert.equal(JSON.stringify(rec).includes('injected'), false, 'synthetic page events are ignored');

  const saved = await bg('record_save', { name: 'demo-registration', description: 'Taught by demonstration' });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  const stored = JSON.parse(fs.readFileSync(path.join(stack.home, 'workflows', 'demo-registration.json'), 'utf8'));
  assert.deepEqual(Object.keys(stored.params).sort(), ['email_address', 'full_name']);
  assert.equal(JSON.stringify(stored).includes('Demo Person'), false, 'values are not saved unless asked');

  await runFromPanel('demo-registration', { full_name: 'Replay Person', email_address: 'replay@example.invalid' });
  await runStatus(['awaiting_approval']);
  const filled = JSON.parse(await page('form.html', `JSON.stringify({ n: document.getElementById('full-name').value,
    e: document.getElementById('email').value, t: document.getElementById('terms').checked })`));
  assert.deepEqual(filled, { n: 'Replay Person', e: 'replay@example.invalid', t: true });
  await approveInPanel();
  const done = await runStatus(['completed', 'failed']);
  assert.equal(done.status, 'completed', done.summary);
});

e2e('teach by demonstration: Enter in a field records the value first, then the key', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/form.html?enter=1`)}, active: true }).then((t) => t.id)`);
  await until(() => page('enter=1', `!!document.getElementById('nickname') && document.readyState === 'complete'`), { what: 'tab' });
  await bg('record_start', { tabId });
  await stack.userInput('enter=1', [{ click: '#nickname' }, { type: 'nick' }, { key: 'Enter' }]);
  await sleep(600);
  await bg('record_stop');
  const steps = (await state()).recording.steps;
  assert.deepEqual(steps.slice(1, 3).map((s) => s.tool), ['field_fill', 'browser_press_key']);
  await bg('record_discard');
  assert.equal((await state()).recording, null);
});

e2e('recording refuses pages BrowserZap cannot act on, and the panel says why', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: 'about:blank', active: false }).then((t) => t.id)`);
  const reply = await bg('record_start', { tabId });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /web page/);
});

e2e('the side panel renders the library (screenshot for review)', async () => {
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`document.querySelectorAll('.wf-open').length >= 3`), { what: 'library' });
  const out = path.join(ROOT, 'artifacts', 'panel');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'library.png'), await stack.screenshot('sidepanel', { width: 420, height: 900 }));
});
