/**
 * Workflow record/replay in real Chromium (docs/WORKFLOWS.md).
 *
 *   npm run build && npm run test:e2e
 *
 * Replays are checked against the fixture page over CDP: a run that reports
 * success must have changed the page, and a run that stops must have left the
 * page untouched past the step it named.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, until, ROOT } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let altBase;
let skipReason = null;
const keys = crypto.generateKeyPairSync('ed25519');

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  altBase = stack.fixtures.altBase;
  mcp = await client();
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

/** An MCP client that trusts a throwaway licence key (only used once a licence file exists). */
async function client() {
  const c = startMcp({
    home: stack.home,
    port: stack.bridgePort,
    nodeArgs: ['-r', path.join(ROOT, 'tests', 'helpers', 'trust-test-key.cjs')],
    env: { BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  await until(() => c.stderr().includes('session_registered'), { what: 'MCP session' });
  return c;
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

const call = (tool, args) => mcp.call(tool, args);
const page = (fragment, expression) => stack.pageEval(fragment, expression);

async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

/** Hand control back the way the person does in the side panel. */
async function handBackInPanel() {
  await until(() => stack.panelEval(`!!document.querySelector('.user-done-btn')`), { what: 'hand-back button in side panel' });
  await stack.panelEval(`document.querySelector('.user-done-btn').click()`);
}

const formValues = () => page('form.html', `JSON.stringify({
  name: document.getElementById('full-name').value,
  email: document.getElementById('email').value,
  plan: document.getElementById('plan').value,
  terms: document.getElementById('terms').checked,
})`).then(JSON.parse);

e2e('record a real form (including a ref-based fill and an approved submit), then replay it with new values', async () => {
  assert.equal((await call('workflow_record', { action: 'start', name: 'registration', description: 'Fixture registration' })).ok, true);
  assert.equal((await call('browser_navigate', { url: `${base}/form.html` })).ok, true);
  const snap = await call('page_inspect', { includeText: false });
  const nameRef = snap.snapshot.elements.find((e) => e.name === 'Full name').ref;
  assert.equal((await call('field_fill', { target: { ref: nameRef }, value: 'Recorded Person' })).ok, true);
  assert.equal((await call('field_fill', { target: { label: 'Email address' }, value: 'recorded@example.invalid' })).ok, true);
  assert.equal((await call('select_option', { target: { label: 'Plan' }, option: { label: 'Team' } })).ok, true);
  // Accepting terms is a consent: a click on it asks, so a fill does too (SEC-C2). The approval id is never recorded.
  const termsAsk = await call('field_fill', { target: { label: 'I accept the fixture terms' }, value: 'true' });
  assert.equal(termsAsk.error.code, 'USER_CONFIRMATION_REQUIRED');
  await approveInPanel(termsAsk.approvalId);
  assert.equal((await call('field_fill', { target: { label: 'I accept the fixture terms' }, value: 'true', approvalId: termsAsk.approvalId })).ok, true);
  const ask = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(ask.error.code, 'USER_CONFIRMATION_REQUIRED');
  await approveInPanel(ask.approvalId);
  const submitted = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: ask.approvalId });
  assert.equal(submitted.ok, true, submitted.summary);
  const saved = await call('workflow_record', { action: 'stop' });
  assert.equal(saved.ok, true, saved.summary);
  assert.deepEqual(saved.workflow.params.sort(), ['email_address', 'full_name']);

  const wf = (await call('workflow_get', { name: 'registration' })).workflow;
  assert.deepEqual(wf.steps[1].args.target, { role: 'textbox', name: 'Full name', within: 'Account details' }, 'the ref became a stable target');
  assert.equal(JSON.stringify(wf).includes('Recorded Person'), false);

  // Replay with new values: it stops for the submit approval with every field filled.
  // The replay stops at the consent checkbox first, and the approval id goes to that step alone.
  const params = { full_name: 'Replayed Person', email_address: 'replay@example.invalid' };
  const consent = await call('workflow_run', { name: 'registration', params });
  assert.equal(consent.error?.code, 'USER_CONFIRMATION_REQUIRED', consent.summary);
  assert.equal(consent.evidence.stoppedAt, 4);
  assert.equal(Object.hasOwn((await call('workflow_get', { name: 'registration' })).workflow.steps[4].args, 'approvalId'), false);
  await approveInPanel(consent.evidence.steps.at(-1).approvalId);
  const first = await call('workflow_run', { name: 'registration', params, startAt: 4, approvalId: consent.evidence.steps.at(-1).approvalId });
  assert.equal(first.error?.code, 'USER_CONFIRMATION_REQUIRED', first.summary);
  assert.equal(first.evidence.stoppedAt, 5);
  assert.deepEqual(await formValues(), { name: 'Replayed Person', email: 'replay@example.invalid', plan: 'team', terms: true });
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/, 'not submitted without approval');

  await approveInPanel(first.evidence.steps.at(-1).approvalId);
  const done = await call('workflow_run', {
    name: 'registration',
    params: { full_name: 'Replayed Person', email_address: 'replay@example.invalid' },
    startAt: 5,
    approvalId: first.evidence.steps.at(-1).approvalId,
  });
  assert.equal(done.ok, true, done.summary);
  assert.equal(await page('submit-result.html', `location.pathname`), '/submit-result.html');
});

e2e('a page that no longer matches stops the run at that step and clicks nothing', async () => {
  await call('workflow_save', {
    name: 'billing-continue',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/ambiguous.html` } },
      { tool: 'element_click', args: { target: { name: 'Proceed', within: 'Billing account' } } },
    ],
  });
  const missing = await call('workflow_run', { name: 'billing-continue' });
  assert.equal(missing.error.code, 'TARGET_NOT_FOUND');
  assert.equal(missing.evidence.stoppedAt, 1);
  assert.match(missing.nextAction, /record the workflow again/);
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), '');

  await call('workflow_save', {
    name: 'billing-continue', overwrite: true,
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/ambiguous.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  });
  const ambiguous = await call('workflow_run', { name: 'billing-continue' });
  assert.equal(ambiguous.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(ambiguous.candidates.length, 2);
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), '', 'ambiguity on replay clicks nothing');
});

e2e('a run cannot leave the workflow origins, even through a parameter', async () => {
  await call('browser_navigate', { url: `${base}/index.html` });
  await call('workflow_save', {
    name: 'go-somewhere',
    origins: [base],
    steps: [{ tool: 'browser_navigate', args: { url: '{{url}}' } }],
  });
  const blocked = await call('workflow_run', { name: 'go-somewhere', params: { url: `${altBase}/about.html` } });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'POLICY_BLOCKED', blocked.summary);
  const tabs = await call('browser_list_tabs', {});
  assert.equal(tabs.tabs.some((t) => t.url.startsWith(altBase)), false, 'the tab never went to the other origin');
  const allowed = await call('workflow_run', { name: 'go-somewhere', params: { url: `${base}/about.html` } });
  assert.equal(allowed.ok, true, allowed.summary);
});

e2e('a sensitive field in a workflow hands over to the user and stays empty', async () => {
  await call('workflow_save', {
    name: 'with-password',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } },
    ],
  });
  const r = await call('workflow_run', { name: 'with-password', params: { pw: 'WorkflowSecret-91' } });
  assert.equal(r.state, 'needs_user');
  assert.equal(r.error.code, 'USER_ACTION_REQUIRED');
  assert.match(r.nextAction, /task_pause/);
  assert.equal(await page('form.html', `document.getElementById('password').value`), '');
  assert.equal(mcp.stderr().includes('WorkflowSecret-91'), false);
  // The refused step starts a hand-off, so the agent is locked out until the
  // person presses Done (on the page) or hands back here.
  const locked = await call('browser_navigate', { url: `${base}/index.html` });
  assert.equal(locked.error?.code, 'USER_ACTION_REQUIRED');
  await handBackInPanel();
  assert.equal((await call('task_resume', { waitMs: 5000 })).ok, true);
});

e2e('Pro in the browser: bulk-fill three people, every run verified, reports written', async () => {
  // Activate a licence for this install and restart the client so it reads it.
  const now = Math.floor(Date.now() / 1000);
  const body = `browserzap-lic-1.${Buffer.from(JSON.stringify({ v: 1, kid: 'test', lid: 'lic_e2e', plan: 'pro', iat: now, exp: now + 3600 })).toString('base64url')}`;
  fs.writeFileSync(path.join(stack.home, 'license'), `${body}.${crypto.sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}\n`);
  try {
    await call('workflow_save', {
      name: 'nickname',
      steps: [
        { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
        { tool: 'field_fill', args: { target: { text: 'Nickname' }, value: '{{nick}}' } },
      ],
    });
    const bulk = await call('workflow_run', { name: 'nickname', paramSets: [{ nick: 'one' }, { nick: 'two' }, { nick: 'three' }] });
    assert.equal(bulk.ok, true, bulk.summary);
    assert.equal(bulk.evidence.completedRuns, 3);
    assert.equal(await page('form.html', `document.getElementById('nickname').value`), 'three');
    const reports = await call('workflow_reports', { name: 'nickname' });
    const runs = reports.reports.filter((r) => r.kind !== 'batch');
    assert.equal(runs.length, 3, 'one report per run');
    assert.ok(runs.every((r) => r.ok && r.completedSteps === 2));
    const batch = reports.reports.find((r) => r.kind === 'batch');
    assert.ok(batch && batch.ok && batch.completedRuns === 3, 'plus one batch report (AU-19)');
  } finally {
    fs.rmSync(path.join(stack.home, 'license'), { force: true });
  }
  const free = await call('workflow_reports', {});
  assert.equal(free.error.code, 'FEATURE_REQUIRES_PRO', 'removing the licence returns to free at once');
});
