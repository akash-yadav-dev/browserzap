/**
 * Phase 9 in real Chromium: the side-panel workflow library and teach by
 * demonstration, with NO agent connected — only the bridge, the extension and
 * the person's own (trusted) input through Chrome's input pipeline.
 *
 *   npm run build && npm run test:e2e
 */



import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startStack, until, ROOT } from './harness.mjs';
import { attachFailureBundle, assertNoConsoleErrors } from './bundle.mjs';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');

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
    attachFailureBundle(t, () => stack, { });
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

// Refresh leaves the old controls mounted but disabled. Check and click in
// one panel evaluation so a second refresh cannot race the click.
async function clickEnabled(selector) {
  await until(() => panel(`(() => {
    const button = document.querySelector(${JSON.stringify(selector + ':enabled')});
    if (!button) return false;
    button.click();
    return true;
  })()`), { what: `enabled ${selector}` });
}

async function runFromPanel(name, values = {}) {
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await clickEnabled(`.wf-open[data-name="${name}"]`);
  await until(() => panel(`!!document.querySelector('.wf-start[data-name="${name}"]:enabled')`), { what: 'parameter form' });
  for (const [key, value] of Object.entries(values)) {
    await panel(`document.querySelector('input[data-param="${key}"]').value = ${JSON.stringify(value)}`);
  }
  await clickEnabled(`.wf-start[data-name="${name}"]`);
}

const runStatus = async (wanted, timeout = 20000) =>
  until(async () => {
    const run = (await state()).workflowRun;
    return run && wanted.includes(run.status) ? run : null;
  }, { timeout, what: `run status ${wanted.join('/')}` });

/**
 * Press Approve on the run's current request. The id comes from the worker's state (the newest pending approval of
 * any session), so the click never lands on a card the panel has not re-rendered yet (V3, R2-02 test race).
 */
async function approveInPanel() {
  const approvalId = await until(async () => {
    const pending = ((await state()).sessions ?? []).flatMap((s) => s.approvals ?? []).filter((a) => a.status === 'pending');
    return pending.length ? pending[pending.length - 1].id : null;
  }, { what: 'a pending approval in the worker state' });
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => panel(`!!document.querySelector('${selector}')`), { what: 'approval card in the side panel' });
  await panel(`document.querySelector('${selector}').click()`);
}

e2e('workspace tabs keep the panel focused and remain keyboard accessible', async () => {
  // Activity (the agent's conversation) is the home workspace.
  assert.equal(await panel(`document.getElementById('workspace-tab-activity').getAttribute('aria-selected')`), 'true');
  assert.equal(await panel(`document.getElementById('log-panel').hidden`), false);
  assert.equal(await panel(`document.getElementById('workflows-panel').hidden`), true);

  // First visit explains Chrome's own debugging bar, and that Cancel stops the agent (B-08).
  const welcome = await panel(`document.getElementById('activity-empty')?.innerText ?? ''`);
  assert.match(welcome, /started debugging this browser/i);
  assert.match(welcome, /Cancel/);
  assert.match(welcome, /stops? the agent/i);

  // Chat and Log are separate views of this tab's activity.
  assert.equal(await panel(`document.querySelectorAll('[data-workspace-tab]').length`), 3);
  await panel(`document.getElementById('workspace-tab-events').click()`);
  await until(() => panel(`!document.getElementById('events-panel').hidden`), { what: 'Log shown' });
  assert.equal(await panel(`document.getElementById('log-panel').hidden`), true);
  await panel(`document.querySelector('#events-panel input').click()`);
  await until(() => panel(`!document.querySelector('#events-panel .success')`), { what: 'Errors only' });
  // The message box is on in the internal 0.8 builds (src/sidepanel/features.ts), next to Point at page.
  assert.equal(await panel(`!!document.getElementById('message-input')`), true);
  assert.equal(await panel(`!!document.getElementById('composer-comment-btn')`), true);

  await panel(`document.getElementById('workspace-tab-workflows').click()`);
  await until(() => panel(`document.getElementById('workflows-panel').hidden === false`), { what: 'Workflows shown' });
  assert.equal(await panel(`document.getElementById('log-panel').hidden`), true);
  assert.equal(await panel(`document.getElementById('workspace-tab-workflows').getAttribute('aria-selected')`), 'true');

  await panel(`document.getElementById('workspace-tab-workflows').focus(); document.getElementById('workspace-tab-workflows').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  await until(() => panel(`document.getElementById('workspace-tab-activity').getAttribute('aria-selected') === 'true'`), { what: 'arrow key wraps to Chat' });
  assert.equal(await panel(`document.getElementById('log-panel').hidden`), false);

  await panel(`document.getElementById('workspace-tab-activity').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`);
  await until(() => panel(`document.activeElement.id === 'workspace-tab-workflows'`), { what: 'End focuses the last tab' });

  // Leave the panel on Workflows for the library tests below.
  assert.equal(await panel(`document.getElementById('workflows-panel').hidden`), false);
});

// ─── Library ─────────────────────────────────────────────────────────────────

e2e('library refuses a stale version before dispatching single or batch runs', async () => {
  const definition = {
    name: 'review-version',
    steps: [{ tool: 'browser_navigate', args: { url: `${base}/about.html` } }],
  };
  await save(definition);
  const { version } = (await bg('panel', { op: 'get', args: { name: definition.name } })).data.workflow;
  await save({ ...definition, description: 'New version' });
  for (const op of ['run', 'run_batch', 'continue']) {
    const result = await bg('panel', { op, args: { name: definition.name, expectedVersion: version } });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /workflow changed/i);
  }
});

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
  assert.match(await panel(`document.getElementById('status-badge').textContent`), /Connected/, 'the runner is not counted as an agent');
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
  // The panel renders the worker's state a moment later: read it until it shows the step (V3, R2-02 test race).
  await until(async () => /Do step 2 yourself/.test(await panel(`document.getElementById('wf-run')?.innerText ?? ''`)), {
    what: 'the panel showing "Do step 2 yourself"',
  });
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
  const stale = await bg('panel', { op: 'cancel', args: { runId: 'outdated-run' } });
  assert.equal(stale.ok, false);
  await panel(`document.getElementById('workspace-tab-events').click()`);
  await until(() => panel(`!document.getElementById('events-panel').hidden`), { what: 'Log during approval' });
  assert.equal(await panel(`document.querySelector('.wf-cancel').closest('#workspace') === null`), true);
  await panel(`document.querySelector('.wf-cancel').click()`);
  await panel(`document.getElementById('workspace-tab-workflows').click()`);
  const run = await runStatus(['cancelled', 'failed']);
  assert.equal(run.code, 'CANCELLED');
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
  // The cancelled run's approval goes with it: no card is left to press to no effect (R2-02).
  await until(async () => (await panel(`document.querySelectorAll('.approval-btn').length`)) === 0, { what: 'no approval card left after the cancel' });
  const left = ((await state()).sessions ?? []).flatMap((s) => s.approvals ?? []);
  assert.deepEqual(left, [], 'no pending approval left in the worker');
});

// ─── Teach by demonstration ──────────────────────────────────────────────────

e2e('teach by demonstration: real clicks and typing become a workflow that replays with new values', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/form.html?teach=1`)}, active: true }).then((t) => t.id)`);
  await until(() => page('teach=1', `!!document.getElementById('submit-registration') && document.readyState === 'complete'`), { what: 'teaching tab' });
  const starts = await Promise.all([bg('record_start', { tabId }), bg('record_start', { tabId })]);
  assert.equal(starts.filter(reply => reply.ok).length, 1, 'only one concurrent start succeeds');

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
  // The navigation is recorded only once the tab reports it finished loading.
  await until(async () => ((await state()).recording?.steps?.length ?? 0) >= 5, { what: 'the recorded steps' });
  await bg('record_stop', { draftId: (await state()).recording.draftId });

  const rec = (await state()).recording;
  const replacement = await bg('record_start', { tabId });
  assert.equal(replacement.ok, false, 'reviewing a stopped recording protects the draft');
  assert.deepEqual((await state()).recording, rec);
  assert.equal(rec.stopped, true);
  const tools = rec.steps.map((s) => `${s.tool}:${JSON.stringify(s.args.target ?? s.args.url ?? '')}`);
  assert.deepEqual(rec.steps.map((s) => s.tool), ['browser_navigate', 'field_fill', 'field_fill', 'field_fill', 'element_click'], tools.join('\n'));
  assert.deepEqual(rec.steps[1].args.target, { label: 'Full name' });
  assert.equal(rec.steps[3].args.value, 'true', 'the checkbox is recorded as checked');
  assert.deepEqual(rec.steps[4].args.expect, { urlContains: '/submit-result.html' }, 'the navigating click verifies its destination');
  assert.equal(JSON.stringify(rec).includes('Demo Person'), false, 'typed values never reach the panel state');
  assert.equal(JSON.stringify(rec).includes('injected'), false, 'synthetic page events are ignored');

  const saved = await bg('record_save', { draftId: rec.draftId, name: 'demo-registration', description: 'Taught by demonstration' });
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  const stored = JSON.parse(fs.readFileSync(path.join(stack.home, 'workflows', 'demo-registration.json'), 'utf8'));
  assert.deepEqual(Object.keys(stored.params).sort(), ['email_address', 'full_name']);
  assert.equal(JSON.stringify(stored).includes('Demo Person'), false, 'values are not saved unless asked');

  await runFromPanel('demo-registration', { full_name: 'Replay Person', email_address: 'replay@example.invalid' });
  await runStatus(['awaiting_approval']);
  // Read the tab this test taught in: other library tests leave their own form.html tabs around.
  const form = async () => JSON.parse(await page('teach=1', `JSON.stringify({ n: document.getElementById('full-name').value,
    e: document.getElementById('email').value, t: document.getElementById('terms').checked })`));
  // The consent checkbox asks first, as a click on it would (SEC-C2): the fields before it are filled, it is not.
  assert.deepEqual(await form(), { n: 'Replay Person', e: 'replay@example.invalid', t: false });
  // Only this run's request is shown (an earlier cancelled run's card was dropped, R2-02).
  await until(async () => (await panel(`document.querySelectorAll('.approval-btn[data-decision="approve"]').length`)) === 1, { what: 'exactly one approval card' });
  await approveInPanel();
  await until(async () => (await form()).t === true, { what: 'the checkbox to be set after its approval' });
  // Then the submit asks, and the run finishes after that one.
  await until(async () => (await panel(`document.querySelectorAll('.approval-btn[data-decision="approve"]').length`)) === 1, { what: 'the submit approval card' });
  await approveInPanel();
  const done = await runStatus(['completed', 'failed']);
  assert.equal(done.status, 'completed', done.summary);
});

e2e('teach by demonstration: Enter in a field records the value first, then the key', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/form.html?enter=1`)}, active: true }).then((t) => t.id)`);
  await until(() => page('enter=1', `!!document.getElementById('nickname') && document.readyState === 'complete'`), { what: 'tab' });
  await bg('record_start', { tabId });
  await stack.userInput('enter=1', [{ click: '#nickname' }, { type: 'nick' }, { key: 'Enter' }]);
  await until(async () => ((await state()).recording?.steps?.length ?? 0) >= 3, { what: 'the recorded steps' });
  const { draftId } = (await state()).recording;
  await bg('record_stop', { draftId });
  const steps = (await state()).recording.steps;
  assert.deepEqual(steps.slice(1, 3).map((s) => s.tool), ['field_fill', 'browser_press_key']);
  await bg('record_discard', { draftId });
  await bg('record_start', { tabId });
  const newer = (await state()).recording;
  assert.notEqual(newer.draftId, draftId);
  for (const type of ['record_stop', 'record_discard', 'record_remove_step', 'record_save']) {
    assert.equal((await bg(type, { draftId, index: 1, name: 'stale' })).ok, false);
  }
  assert.deepEqual((await state()).recording, newer);
  await bg('record_discard', { draftId: newer.draftId });
  assert.equal((await state()).recording, null);
});

e2e('recording refuses pages BrowserZap cannot act on, and the panel says why', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: 'about:blank', active: false }).then((t) => t.id)`);
  const reply = await bg('record_start', { tabId });
  assert.equal(reply.ok, false);
  assert.match(reply.error, /web page/);
});

e2e('Run for many: a pasted list runs unattended, the failed row shows its step and screenshot, and Re-run failed finishes it', async () => {
  await save({
    name: 'panel-pick',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/batch-accounts.html` } },
      { tool: 'field_fill', args: { target: { label: 'Search accounts' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' }, timeoutMs: 800 } },
      { tool: 'wait_for_state', args: { text: 'Selected: {{account}}' } },
    ],
  });
  const openMany = async () => {
    await panel(`document.querySelector('.wf-close')?.click()`);
    await panel(`document.getElementById('wf-refresh-btn').click()`);
    await clickEnabled(`.wf-open[data-name="panel-pick"]`);
    await until(() => panel(`!!document.querySelector('.wf-many-text')`), { what: 'Run for many box' });
    await panel(`document.querySelector('.wf-many').click()`);
    await until(() => panel(`!!document.querySelector('.wf-start-many') && !document.querySelector('.wf-start')`), { what: 'one batch action' });
    await panel(`document.querySelector('.wf-many-text').value = ${JSON.stringify(['account', 'AC-03', 'AC-LATE', 'AC-05'].join('\n'))}`);
    await clickEnabled(`.wf-start-many`);
  };

  try {
    await openMany();
    const run = await until(async () => {
      const r = (await state()).workflowRun;
      return r?.batch && r.status !== 'running' ? r : null;
    }, { timeout: 60000, what: 'batch to finish' });
    assert.equal(run.status, 'failed', run.summary);
    assert.equal(run.batch.done, 2);
    assert.equal(run.batch.attention.length, 1);
    assert.equal(run.batch.attention[0].label, 'row 2');
    assert.equal(run.batch.attention[0].step, 3);
    assert.equal(run.batch.attention[0].code, 'TARGET_NOT_FOUND');
    assert.ok(fs.existsSync(run.batch.attention[0].screenshot), 'the failure screenshot is on disk');
    assert.equal(JSON.stringify(run).includes('AC-LATE'), false, 'no parameter value is sent to the panel');
    await until(() => panel(`!!document.querySelector('.wf-rerun-failed')`), { what: 'Re-run failed button' });
    const out = path.join(ROOT, 'artifacts', 'panel');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'batch-report.png'), await stack.screenshot('sidepanel', { width: 420, height: 900 }));

    // The person fixes the cause in the page, then runs just that row again.
    await page('batch-accounts.html', `document.getElementById('create-late').click()`);
    await panel(`document.querySelector('.wf-rerun-failed').click()`);
    const again = await until(async () => {
      const r = (await state()).workflowRun;
      return r?.batch && r.batch.total === 1 && r.status !== 'running' ? r : null;
    }, { timeout: 30000, what: 're-run to finish' });
    assert.equal(again.status, 'completed', again.summary);
    assert.equal(await page('batch-accounts.html', `document.getElementById('selection-log').textContent`), 'Selected: AC-LATE');
  } finally {
    await page('batch-accounts.html', `localStorage.removeItem('batchLate')`).catch(() => {});
  }
});

e2e('the side panel renders the library (screenshot for review)', async () => {
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`document.querySelectorAll('.wf-open').length >= 3`), { what: 'library' });
  const out = path.join(ROOT, 'artifacts', 'panel');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'library.png'), await stack.screenshot('sidepanel', { width: 420, height: 900 }));
});

e2e('Settings open on their own page with issue and private reporting links', async () => {
  await panel(`document.getElementById('settings-btn').click()`);
  const settings = (expr) => stack.pageEval('settings.html', expr);
  await until(() => settings(`!!document.getElementById('section-permissions')`).catch(() => false), { what: 'the settings page' });
  const text = await settings(`document.getElementById('settings-page').innerText`);
  for (const heading of ['General', 'Permissions', 'Help', 'Advanced']) assert.ok(text.includes(heading), `${heading} section: ${text}`);
  assert.equal(await settings(`!!document.getElementById('section-plan')`), false);
  const links = await settings(`Array.from(document.querySelectorAll('#section-help a'), a => a.href)`);
  assert.ok(links.includes('https://github.com/akash-yadav-dev/browserzap/issues/new/choose'));
  assert.ok(links.includes('https://github.com/akash-yadav-dev/browserzap/security/advisories/new'));
  assert.match(text, /Agents see this profile as/);
  assert.match(text, /Attach files[\s\S]*Submit and send[\s\S]*Delete[\s\S]*Payments/);
  assert.match(text, /Card and bank details: an agent never types them, in any mode/);
  const out = path.join(ROOT, 'artifacts', 'panel');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'settings.png'), await stack.screenshot('settings.html', { width: 1280, height: 1400 }));
  fs.writeFileSync(path.join(out, 'settings-phone.png'), await stack.screenshot('settings.html', { width: 390, height: 1400 }));
  await settings(`window.close()`).catch(() => {});
});

e2e('Settings → Permissions: a choice waits for Save, payments can never be allowed, Reset restores the defaults', async () => {
  await panel(`chrome.runtime.openOptionsPage()`);
  const settings = (expr) => stack.pageEval('settings.html', expr);
  await until(() => settings(`!!document.querySelector('[data-category="delete"][data-choice="allow"]')`).catch(() => false), { what: 'the permission choices' });
  const stored = () => settings(`chrome.storage.local.get('bz_permissions').then((s) => s.bz_permissions ?? null)`);

  const before = await stored();
  await settings(`document.querySelector('[data-category="delete"][data-choice="allow"]').click()`);
  assert.equal(await settings(`document.querySelector('[data-category="delete"][data-choice="allow"]').getAttribute('aria-checked')`), 'true');
  assert.deepEqual(await stored(), before, 'nothing is written until Save');

  await until(() => settings(`!document.getElementById('settings-save-btn').disabled`), { what: 'the unsaved-changes bar' });
  await settings(`document.getElementById('settings-save-btn').click()`);
  await until(async () => (await stored())?.categories?.delete === 'allow', { what: 'delete saved as allow' });
  // Save writes storage first, then asks the worker for the other settings, then takes the saved values as the new
  // baseline. Wait for that last step, or Reset lands in between and is overwritten by the Save (test race; fails the
  // same way on main).
  await until(() => settings(`document.getElementById('settings-save-status').textContent.trim() === 'Saved'`), { what: 'the Save to finish' });
  assert.equal(await settings(`!!document.querySelector('[data-category="payment"][data-choice="allow"]')`), false, 'payments offer only Ask and Block');

  await settings(`document.getElementById('perm-reset').click()`);
  assert.equal(await settings(`document.querySelector('[data-category="delete"][data-choice="ask"]').getAttribute('aria-checked')`), 'true');
  await until(() => settings(`!document.getElementById('settings-save-btn').disabled`), { what: 'the unsaved-changes bar after Reset' });
  await settings(`document.getElementById('settings-save-btn').click()`);
  await until(async () => (await stored())?.categories?.delete === 'ask', { what: 'defaults restored' });
  await settings(`window.close()`).catch(() => {});
});

e2e('Settings → Style fixes: On/Off and Remove wait for Save, Discard brings a fix back, a fix an agent adds appears', async () => {
  await panel(`chrome.runtime.openOptionsPage()`);
  const settings = (expr) => stack.pageEval('settings.html', expr);
  await until(() => settings(`!!document.getElementById('section-styles')`).catch(() => false), { what: 'the settings page' });
  const stored = () => settings(`chrome.storage.local.get('bz_styles').then((s) => s.bz_styles ?? null)`);
  const fix = (id, label) => ({ id, css: '.a { color: red; }', label, enabled: true, createdAt: 1 });
  await settings(`chrome.storage.local.set({ bz_styles: { version: 1, sites: { 'https://shop.example': [${JSON.stringify(fix('st_one', 'one'))}] } } })`);
  await until(() => settings(`!!document.querySelector('[data-style-toggle="st_one"]')`), { what: 'the fix in Settings' });

  await settings(`document.querySelector('[data-style-toggle="st_one"]').click()`);
  assert.equal(await settings(`document.querySelector('[data-style-toggle="st_one"]').getAttribute('aria-checked')`), 'false');
  assert.equal((await stored()).sites['https://shop.example'][0].enabled, true, 'Off waits for Save');

  // An agent adds a fix while the Off is unsaved: it appears, the Off is kept.
  await settings(`chrome.storage.local.get('bz_styles').then((s) => { s.bz_styles.sites['https://shop.example'].push(${JSON.stringify(fix('st_two', 'two'))}); return chrome.storage.local.set(s); })`);
  await until(() => settings(`!!document.querySelector('[data-style-toggle="st_two"]')`), { what: 'the new fix from the agent' });
  assert.equal(await settings(`document.querySelector('[data-style-toggle="st_one"]').getAttribute('aria-checked')`), 'false');

  await settings(`document.getElementById('settings-save-btn').click()`);
  await until(async () => (await stored()).sites['https://shop.example'].find((f) => f.id === 'st_one').enabled === false, { what: 'Off saved' });
  assert.ok((await stored()).sites['https://shop.example'].some((f) => f.id === 'st_two'), 'the fix from the agent survived the Save');
  await until(() => settings(`document.getElementById('settings-save-status').textContent.trim() === 'Saved'`), { what: 'the Save to finish' });

  await until(() => settings(`!!document.querySelector('[data-style-remove="st_two"]')`), { what: 'Remove button' });
  await settings(`document.querySelector('[data-style-remove="st_two"]').click()`);
  assert.equal(await settings(`document.querySelector('[data-style-id="st_two"]').dataset.styleRemoved`), 'true', 'shown as removed until Save');
  assert.ok((await stored()).sites['https://shop.example'].some((f) => f.id === 'st_two'), 'Remove waits for Save');
  await settings(`document.getElementById('settings-discard-btn').click()`);
  await until(() => settings(`!!document.querySelector('[data-style-remove="st_two"]')`), { what: 'Discard to bring it back' });

  await settings(`chrome.storage.local.remove('bz_styles')`);
  await settings(`window.close()`).catch(() => {});
});

e2e('Settings: the Save bar is always there; the port waits for Save; the menu follows the page to its end', async () => {
  await panel(`chrome.runtime.openOptionsPage()`);
  const settings = (expr) => stack.pageEval('settings.html', expr);
  await until(() => settings(`!!document.getElementById('settings-save-bar')`).catch(() => false), { what: 'the Save bar on load' });
  assert.equal(await settings(`document.getElementById('settings-save-btn').disabled`), true, 'Save is off until something changes');
  assert.equal(await settings(`document.getElementById('settings-save-status').textContent`), 'All changes saved');

  await settings(`(() => { const input = document.getElementById('find-setting'); input.value = 'bridge port'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => settings(`document.querySelector('[role="search"] button')?.textContent === 'Bridge port'`), { what: 'port search result' });
  await settings(`document.querySelector('[role="search"] button').click()`);
  assert.equal(await settings(`document.activeElement.id`), 'port-input');
  assert.equal(await settings(`document.getElementById('settings-save-btn').disabled`), true);

  // The bridge port is part of the draft: nothing is stored or reconnected until Save; Discard puts it back.
  const storedPort = () => settings(`chrome.storage.local.get('bridgePort').then((s) => s.bridgePort ?? null)`);
  const before = await storedPort();
  await settings(`(() => { const el = document.getElementById('port-input'); el.value = '9444'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => settings(`!document.getElementById('settings-save-btn').disabled`), { what: 'Save to turn on after a port change' });
  assert.equal(await settings(`document.getElementById('settings-save-status').textContent`), 'You have unsaved changes');
  assert.equal(await storedPort(), before, 'the port waits for Save');
  assert.equal(await settings(`!!document.getElementById('save-port-btn') || !!document.getElementById('save-token-btn')`), false, 'no Save buttons of their own');
  await settings(`(() => { const el = document.getElementById('port-input'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => settings(`document.getElementById('settings-save-btn').disabled`), { what: 'empty port blocks Save' });
  await settings(`(() => { const el = document.getElementById('port-input'); el.value = '9444'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => settings(`!document.getElementById('settings-save-btn').disabled`), { what: 'corrected port enables Save' });
  await settings(`(() => { const el = document.getElementById('port-input'); el.value = '80'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => settings(`document.getElementById('settings-save-btn').disabled`), { what: 'invalid port blocks the whole save' });
  assert.equal(await settings(`document.getElementById('port-input').getAttribute('aria-invalid')`), 'true');
  assert.equal(await storedPort(), before);
  await settings(`document.getElementById('settings-discard-btn').click()`);
  await until(async () => (await settings(`document.getElementById('port-input').value`)) === String(before ?? 9334), { what: 'Discard to restore the port' });
  assert.equal(await settings(`document.getElementById('settings-save-btn').disabled`), true);

  // Scrolled to the end, the menu marks the last section, even though it never reaches the top.
  const current = () => settings(`document.querySelector('nav.hidden a[aria-current="true"], nav a[aria-current="true"]')?.textContent.trim()`);
  await settings(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await until(async () => (await current())?.startsWith('Advanced'), { what: 'Advanced marked at the end of the page' });
  // A section picked in the menu stays marked, even when the page cannot scroll it to the top.
  await settings(`document.querySelector('a[href="#section-help"]').click()`);
  await until(async () => (await current())?.startsWith('Help'), { what: 'Help marked after picking it' });
  await settings(`window.scrollTo(0, 0); window.dispatchEvent(new Event('wheel'))`);
  await until(async () => (await current())?.startsWith('General'), { what: 'General marked back at the top' });
  await settings(`window.close()`).catch(() => {});
});

// ─── Tabs whose panel is open (0.8, B-03) ─────────────────────────────────────

e2e('every tab whose side panel is open is marked with ON, before any agent connects (B-03)', async () => {
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?panelmark=1`)}, active: true }).then((t) => t.id)`);
  await until(() => page('panelmark=1', `document.readyState === 'complete'`), { what: 'the marked tab' });
  assert.equal(await panel(`chrome.action.getBadgeText({ tabId: ${tabId} })`), '', 'no mark before its panel exists');

  const panelTab = await panel(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${tabId}'), active: false }).then((t) => t.id)`);
  await until(async () => (await panel(`chrome.action.getBadgeText({ tabId: ${tabId} })`)) === 'ON', { what: 'ON on the tab whose panel is open' });
  // The marking is a badge, not a group: the tab does not move.
  assert.equal(await panel(`chrome.tabs.get(${tabId}).then((t) => t.groupId)`), -1, 'the tab was not put in a group');

  // Opening the panel on a second tab marks that one too.
  const secondId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?panelmark=2`)}, active: false }).then((t) => t.id)`);
  await until(() => page('panelmark=2', `document.readyState === 'complete'`), { what: 'the second tab' });
  const secondPanel = await panel(`chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?tab=${secondId}'), active: false }).then((t) => t.id)`);
  await until(async () => (await panel(`chrome.action.getBadgeText({ tabId: ${secondId} })`)) === 'ON', { what: 'ON on the second tab' });
  assert.equal(await panel(`chrome.action.getBadgeText({ tabId: ${tabId} })`), 'ON', 'the first tab keeps its mark');

  // Closing a panel takes its mark away; the other tab keeps hers.
  await panel(`chrome.tabs.remove(${panelTab})`);
  await until(async () => (await panel(`chrome.action.getBadgeText({ tabId: ${tabId} })`)) === '', { what: 'the mark to clear', timeout: 5000 });
  assert.equal(await panel(`chrome.action.getBadgeText({ tabId: ${secondId} })`), 'ON');

  await panel(`chrome.tabs.remove([${secondPanel}, ${secondId}, ${tabId}])`);
});

// ─── Two copies of the extension (0.8, B-05) ──────────────────────────────────

e2e('the panel warns when two BrowserZap builds are connected, and names the one to turn off (B-05)', async () => {
  const fake = new WebSocket(`ws://127.0.0.1:${stack.bridgePort}`);
  await new Promise((resolve, reject) => {
    fake.once('open', resolve);
    fake.once('error', reject);
  });
  fake.send(JSON.stringify({
    type: 'hello', role: 'extension', token: stack.secret, protocolVersion: 4, browser: 'chrome',
    instanceId: 'e2e-second-build', label: 'Second build', extensionId: 'b'.repeat(32), extensionVersion: '0.8.0',
  }));
  try {
    await until(async () => ((await state()).connectedProfiles ?? []).length === 2, { what: 'the second build to be reported' });
    await until(() => panel(`(document.getElementById('connection-panel')?.innerText ?? '').includes('Two copies of BrowserZap')`), {
      what: 'the duplicate-build warning',
    });
    const text = await panel(`document.getElementById('connection-panel').innerText`);
    assert.match(text, /this build|another build|Chrome Web Store build/);
    assert.match(text, /0\.8\.0/, 'the other build is named by version');
    assert.match(text, /chrome:\/\/extensions/, 'it says where to turn one off');
  } finally {
    fake.close();
  }
  await until(async () => ((await state()).connectedProfiles ?? []).length === 1, { what: 'the warning to clear' });
  await until(() => panel(`!(document.getElementById('connection-panel')?.innerText ?? '').includes('Two copies of BrowserZap')`), {
    what: 'the warning gone',
  });
});

// ─── Layout, accessibility and keyboard (T7) ─────────────────────────────────

e2e('the side panel fits 320, 420 and 600 px: no horizontal overflow, both workspace tabs in view', async () => {
  for (const width of [320, 420, 600]) {
    const info = await stack.layout('sidepanel', width, `(() => {
      const box = (id) => { const el = document.getElementById(id); if (!el) return null;
        const r = el.getBoundingClientRect(); return { id, left: r.left, right: r.right }; };
      return {
        width: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        tabs: ['workspace-tab-activity', 'workspace-tab-workflows'].map(box).filter(Boolean),
      };
    })()`);
    assert.ok(info.width <= width + 1, `viewport was ${info.width}px, asked for ${width}px`);
    assert.ok(info.scrollWidth <= width + 1, `the panel overflows horizontally at ${width}px (scrollWidth ${info.scrollWidth})`);
    assert.ok(info.bodyScrollWidth <= width + 1, `the body overflows at ${width}px (scrollWidth ${info.bodyScrollWidth})`);
    assert.equal(info.tabs.length, 2, 'both workspace tabs are in the DOM');
    for (const tab of info.tabs) {
      assert.ok(tab.left >= -1 && tab.right <= width + 1, `${tab.id} is outside the ${width}px viewport (${tab.left}..${tab.right})`);
    }
  }
});

e2e('the side panel has no serious accessibility violations (axe-core from a local file, no CDN)', async (t) => {
  t.diagnostic(`before setup: ${JSON.stringify(await panel(`({
    workflowsShown: document.getElementById('workflows-panel').hidden === false,
    visibleMutedPills: [...document.querySelectorAll('.pill-muted')].filter((p) => p.getClientRects().length > 0).length,
  })`))}`);
  // axe only checks what is on screen: show the Workflows list with a
  // never-run workflow, so the muted "never run" pill is part of the check.
  await save({
    name: 'never-run-pill',
    description: 'Saved and never run, so the library shows the muted pill',
    steps: [{ tool: 'browser_navigate', args: { url: `${base}/form.html` } }],
  });
  await panel(`document.getElementById('workspace-tab-workflows').click()`);
  await until(() => panel(`document.getElementById('workflows-panel').hidden === false`), { what: 'Workflows shown' });
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`(() => {
    const card = document.querySelector('.wf-open[data-name="never-run-pill"]')?.closest('.card');
    const pill = card?.querySelector('.pill-muted');
    return !!pill && pill.getClientRects().length > 0 && /never run/i.test(pill.textContent);
  })()`), { what: 'the never-run pill on screen' });

  const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  await stack.layout('sidepanel', 420, `${axeSource}\n;'injected'`);
  // Both looks as they are rendered: the class is the one src/theme/page.ts puts on <html>.
  const wear = (look) => panel(`(() => {
    const root = document.documentElement.classList;
    root.remove('light', 'dark');
    if (${JSON.stringify(look)}) root.add(${JSON.stringify(look)});
  })()`);
  const before = await panel(`['light', 'dark'].find((look) => document.documentElement.classList.contains(look)) ?? ''`);
  try {
    for (const look of ['light', 'dark']) {
      await wear(look);
      // Colours fade when the look changes. End the fades here: a tab that is not in front never runs them to their end.
      const result = await stack.layout('sidepanel', 420, `(document.getAnimations().forEach((a) => { if (Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.finish(); }), axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
      }).then((r) => ({
        violations: r.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target.join(' '), why: n.any.map((a) => a.message).join('; ').slice(0, 160) })) })),
        contrastPassed: (r.passes.find((p) => p.id === 'color-contrast')?.nodes ?? []).map((n) => n.html),
        background: getComputedStyle(document.body).backgroundColor,
      })))`);
      assert.deepEqual(result.violations, [], `${look}: serious violations: ${JSON.stringify(result.violations)}`);
      assert.ok(result.contrastPassed.some((html) => /pill-muted/.test(html) && /never run/i.test(html)),
        `${look}: axe checked the never-run pill and its contrast passed`);
      const brightness = Number(result.background.match(/\d+/)[0]);
      assert.ok(look === 'dark' ? brightness < 60 : brightness > 200, `${look}: the panel really wears it (${result.background})`);
    }
  } finally {
    await wear(before);
  }
});

e2e('the side panel has no serious accessibility violations while a run is active (Cancel run button and the waiting pill)', async () => {
  // The first axe pass runs with no run; the Cancel button (.btn-danger) and the run pill exist only during one (AUD-2b:
  // red on its own tint was 3.47:1).
  await save({
    name: 'submit-form',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'element_click', args: { target: { name: 'Submit Registration' }, expect: { urlContains: 'submit-result.html' } } },
    ],
  });
  await runFromPanel('submit-form');
  await runStatus(['awaiting_approval']);
  await until(() => panel(`!!document.querySelector('.wf-cancel') && !!document.querySelector('#wf-run .pill-warn')`), {
    what: 'the Cancel button and the waiting pill on screen',
  });
  const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  await stack.layout('sidepanel', 420, `${axeSource}\n;'injected'`);
  // Cancel stays visible above the scrolling library.
  const result = await stack.layout('sidepanel', 420, `
    document.getElementById("workspace").scrollTop = 10000;
    axe.run(document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
  }).then((r) => ({
    violations: r.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => ({ target: n.target.join(' '), why: n.any.map((a) => a.message).join('; ').slice(0, 160) })) })),
    contrastPassed: (r.passes.find((p) => p.id === 'color-contrast')?.nodes ?? []).map((n) => n.html),
  }))`);
  assert.deepEqual(result.violations, [], `serious violations: ${JSON.stringify(result.violations)}`);
  assert.ok(result.contrastPassed.some((html) => /wf-cancel/.test(html)), 'axe checked the Cancel run button and its contrast passed');
  await panel(`document.querySelector('.wf-cancel').click()`);
  await runStatus(['cancelled', 'failed']);
});

e2e('SEC-M8: the panel reads the real bridge port from the worker, and only an extension page of ours may speak as the side panel', async () => {
  // The state names the port the bridge connection uses (the panel and Settings print it).
  const s = await state();
  assert.equal(s.bridgePort, stack.bridgePort, `get_state.bridgePort ${s.bridgePort} vs ${stack.bridgePort}`);

  // A malformed port from the panel is ignored: the bridge stays where it is and stays connected.
  for (const bad of ['9999', -1, 70000, 1.5, null]) await bg('connect', { port: bad });
  assert.equal((await state()).bridgePort, stack.bridgePort, 'a bad port did not move the bridge');
  assert.equal((await state()).connected, true);

  // A content script claiming source "sidepanel" (a page's isolated world has chrome.runtime too) gets no answer.
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/index.html?m8=1`)}, active: false }).then((t) => t.id)`);
  try {
    await until(async () => (await panel(`chrome.tabs.get(${tabId}).then((t) => t.status)`)) === 'complete', { what: 'the page to load' });
    const answer = await panel(`chrome.scripting.executeScript({
      target: { tabId: ${tabId} },
      func: () => chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((r) => ({ answered: r !== undefined, hasSessions: !!(r && r.sessions) }), () => ({ answered: false })),
    }).then((r) => r[0].result)`);
    assert.equal(answer.answered, false, `a content script was answered as the side panel: ${JSON.stringify(answer)}`);
  } finally {
    await panel(`chrome.tabs.remove(${tabId})`);
  }
});

e2e('keyboard: a workspace tab takes focus and Enter switches the panel', async () => {
  await panel(`document.getElementById('workspace-tab-activity').click()`);
  await until(() => panel(`document.getElementById('log-panel').hidden === false`), { what: 'Activity shown' });
  await panel(`document.getElementById('workspace-tab-workflows').focus()`);
  await stack.userInput('sidepanel.html', [{ key: 'Enter' }]);
  await until(() => panel(`document.getElementById('workflows-panel').hidden === false`), {
    what: 'Workflows opened from the keyboard',
  });
  assert.equal(await panel(`document.getElementById('workspace-tab-workflows').getAttribute('aria-selected')`), 'true');
});

e2e('worker restart drops an unsaved recording and rejects a late save against a fresh draft', async (t) => {
  const url = base + '/form.html?draftrestart=1';
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true }).then(t => t.id)`);
  t.after(async () => {
    const draft = (await state())?.recording;
    if (draft?.tabId === tabId) await bg('record_discard', { draftId: draft.draftId });
    await panel(`chrome.tabs.remove(${tabId})`);
  });
  await until(() => page('draftrestart=1', 'document.readyState === "complete"'), { what: 'recording tab' });
  assert.equal((await bg('record_start', { tabId })).ok, true);
  const { draftId } = (await state()).recording;
  await bg('record_stop', { draftId });
  assert.equal((await state()).recording.stopped, true);
  await stack.suspendServiceWorker();
  await until(async () => (await state())?.recording === null, { timeout: 15000, what: 'worker with no saved draft' });
  assert.equal((await bg('record_start', { tabId })).ok, true);
  const fresh = (await state()).recording.draftId;
  assert.notEqual(fresh, draftId);
  const late = await bg('record_save', { draftId, name: 'stale-after-restart' });
  assert.equal(late.error?.code, 'INVALID_ARGUMENT');
  const current = (await state()).recording;
  assert.equal(current.draftId, fresh);
  assert.equal(Boolean(current.stopped), false);
  assert.equal(fs.existsSync(path.join(stack.home, 'workflows', 'stale-after-restart.json')), false);
});

e2e('the service worker may be suspended mid-session: the next panel message is answered', async () => {
  await stack.suspendServiceWorker();
  const state = await until(
    () => panel(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => (s && typeof s.connected === 'boolean' ? s : null))`),
    { timeout: 15000, what: 'the restarted service worker to answer' },
  );
  assert.equal(typeof state.connected, 'boolean');
  assert.ok(Array.isArray(state.sessions), 'the panel still gets the session list');
});

e2e('the extension logs no unexpected errors while the panel is used', async () => {
  stack.clearConsoleErrors();
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`document.querySelectorAll('.wf-open').length >= 3`), { what: 'library' });
  // A bridge that is briefly away logs a failed fetch in the panel; that is
  // the honest "not connected" state, not a defect.
  assertNoConsoleErrors(assert, stack, { allow: [/Failed to fetch/i, /net::ERR_/i] });
});
