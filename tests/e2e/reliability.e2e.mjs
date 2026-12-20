/**
 * Replay reliability on a slow single-page app: a site's own error page, the
 * settle before acting, per-step pacing and step-group recovery (D-34,
 * docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md).
 *
 *   npm run build && npm run test:e2e
 *
 * `fixtures/site/slow-api.html` draws its dashboard before its backend is
 * ready: a click on "Select an Account" inside the window renders the app's
 * own 500 page, exactly what the first real-site bulk run hit. Every assertion
 * is checked against the page itself, not only against the result.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, until, sleep, ROOT } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let skipReason = null;
const keys = crypto.generateKeyPairSync('ed25519');

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({
    home: stack.home,
    port: stack.bridgePort,
    nodeArgs: ['-r', path.join(ROOT, 'tests', 'helpers', 'trust-test-key.cjs')],
    env: { BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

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

const call = (tool, args, options) => mcp.call(tool, args, options);
const page = (fragment, expression) => stack.pageEval(fragment, expression);

async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

/** Run a bulk case with a Pro licence for this install. */
async function withLicence(fn) {
  const now = Math.floor(Date.now() / 1000);
  const body = `browserzap-lic-1.${Buffer.from(JSON.stringify({ v: 1, kid: 'test', lid: 'lic_reliability', plan: 'pro', iat: now, exp: now + 3600 })).toString('base64url')}`;
  fs.writeFileSync(path.join(stack.home, 'license'), `${body}.${crypto.sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}\n`);
  try {
    await fn();
  } finally {
    fs.rmSync(path.join(stack.home, 'license'), { force: true });
  }
}

const ACCOUNTS = ['AA-10003', 'AA-10050', 'AA-10053', 'AK-10060', 'AP-10172'];

e2e('a click inside the API window lands on the app\'s own 500 page: SITE_ERROR, never "the page changed"', async () => {
  await call('browser_navigate', { url: `${base}/slow-api.html?cold=1&coldMs=8000` });
  const click = await call('element_click', { target: { name: 'Select an Account' } });
  assert.equal(click.ok, false, click.summary);
  assert.equal(click.error.code, 'SITE_ERROR');
  assert.equal(click.state, 'failed');
  assert.equal(click.evidence.clickDispatched, true);
  assert.deepEqual(click.evidence.siteError, { status: 500, text: '500' });
  assert.match(click.summary, /showing its own error page \(HTTP 500\)/);
  assert.doesNotMatch(click.summary, /the page changed/);
  assert.match(click.nextAction, /error page/);

  // The page itself really is the app's error page, not a claim from us.
  assert.equal(await page('slow-api.html', `document.querySelector('main h1').textContent`), '500');
  assert.equal(await page('slow-api.html', `document.getElementById('picker').hidden`), true);

  const snap = await call('page_inspect', {});
  assert.equal(snap.ok, true, snap.summary);
  assert.deepEqual(snap.snapshot.siteError, { status: 500, text: '500' });
  assert.deepEqual(snap.snapshot.headings[0], { level: 1, text: '500' });
  assert.match(snap.summary, /cannot be worked on/);
  assert.match(snap.nextAction, /error page/);

  // A wait that can never come says why it never came.
  const wait = await call('wait_for_state', { text: 'Records per page', timeoutMs: 1200 });
  assert.equal(wait.ok, false);
  assert.equal(wait.error.code, 'TIMEOUT');
  assert.equal(wait.evidence.likelyCause, 'site_error');
  assert.deepEqual(wait.evidence.siteError, { status: 500, text: '500' });
  assert.match(wait.summary, /error page/);
});

e2e('the account-switching workflow completes 5/5 for five accounts, recovering where replay hit the window', async () => {
  // Arm the cold window once for this tab: the first set is fast enough to hit
  // it, and the failed call warms the fixture's backend so the retry works.
  await call('browser_navigate', { url: `${base}/slow-api.html?cold=1&coldMs=30000` });

  await call('workflow_save', {
    name: 'switch-account',
    description: 'Switch the admin app to another account (gonimo shape)',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/slow-api.html` } },
      { tool: 'wait_for_state', args: { text: 'Welcome Back' } },
      { tool: 'element_click', args: { target: { name: 'Select an Account' } } },
      { tool: 'wait_for_state', args: { text: 'Records per page', timeoutMs: 1200 } },
      { tool: 'field_fill', args: { target: { text: 'Search...' }, value: '{{account}}' } },
      { tool: 'wait_for_state', args: { text: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' } } },
      { tool: 'element_click', args: { target: { name: 'Change Account' } } },
      { tool: 'wait_for_state', args: { urlContains: '/{{account}}' } },
    ],
  });
  const saved = (await call('workflow_get', { name: 'switch-account' })).workflow;
  assert.equal(saved.steps.length, 9);

  await withLicence(async () => {
    const bulk = await call('workflow_run', {
      name: 'switch-account',
      paramSets: ACCOUNTS.map((account) => ({ account })),
      labels: ACCOUNTS.map((_, i) => `row ${i + 1}`),
    }, { timeoutMs: 240000 });
    assert.equal(bulk.ok, true, bulk.summary);
    assert.equal(bulk.evidence.completedRuns, 5);
    assert.equal(bulk.evidence.needAttention, 0);
    const recovered = bulk.evidence.runs.filter((run) => run.recoveries?.length);
    assert.ok(recovered.length >= 1, `a set that hit the window recorded its recovery: ${JSON.stringify(bulk.evidence.runs)}`);
    assert.equal(recovered[0].recoveries[0].cause, 'site_error');
    assert.equal(recovered[0].recoveries[0].from, 0, 'the replay went back to the navigation');
  });

  assert.equal(await page('slow-api.html', `document.getElementById('current').textContent`), 'Current account: AP-10172');
  assert.match(await page('slow-api.html', `location.hash`), /AP-10172$/);
});

e2e('a retry range that contains an approval-gated click is not repeated, and the run says why', async () => {
  await call('workflow_save', {
    name: 'submit-then-miss',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/form.html` } },
      { tool: 'element_click', args: { target: { name: 'Submit Registration' }, expect: { urlContains: 'submit-result.html' } }, expectChange: true },
      { tool: 'element_click', args: { target: { name: 'No such button' }, timeoutMs: 600 } },
    ],
  });
  const ask = await call('workflow_run', { name: 'submit-then-miss' });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED', ask.summary);
  assert.equal(ask.evidence.stoppedAt, 1);
  await approveInPanel(ask.evidence.steps.at(-1).approvalId);

  const r = await call('workflow_run', {
    name: 'submit-then-miss', startAt: 1, approvalId: ask.evidence.steps.at(-1).approvalId,
  });
  assert.equal(r.ok, false, r.summary);
  assert.equal(r.error.code, 'TARGET_NOT_FOUND');
  assert.equal(r.evidence.stoppedAt, 2);
  assert.equal(r.evidence.recoveries, undefined, 'nothing was repeated');
  assert.deepEqual(r.retrySkipped, { from: 1, reason: "step 2 (element_click) needed the user's approval" });
  assert.match(r.summary, /Not retried: step 2 .*approval/);
  // The approved submit really happened exactly once.
  assert.equal(await page('submit-result.html', `location.pathname`), '/submit-result.html');
});

e2e('a saved waitBefore is honoured, and a quiet page pays no settle at all', async () => {
  await call('workflow_save', {
    name: 'paced-wait',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/index.html` } },
      { tool: 'wait_for_state', args: { text: 'BrowserZap fixture site' }, waitBeforeMs: 2000 },
    ],
  });
  const started = Date.now();
  const paced = await call('workflow_run', { name: 'paced-wait' });
  const elapsed = Date.now() - started;
  assert.equal(paced.ok, true, paced.summary);
  assert.ok(elapsed >= 1900, `the run waited the configured 2 s before step 2 (took ${elapsed} ms)`);

  // A page that has been quiet for half a second costs the settle nothing.
  await call('browser_navigate', { url: `${base}/plain-rows.html` });
  await sleep(700);
  const click = await call('element_click', { target: { text: 'AP-10172' } });
  assert.equal(click.ok, true, click.summary);
  assert.equal(click.evidence.waitedForSettleMs, undefined, 'a quiet page paid no settle');
  assert.equal(await page('plain-rows.html', `document.getElementById('selection-log').textContent`), 'Selected: AP-10172');
});

e2e('a counter badge stays a separate word, and a fixed-value bar is not a loading indicator', async () => {
  await call('browser_navigate', { url: `${base}/repo-page.html` });
  const inspected = await call('page_inspect', {});
  const names = JSON.stringify(inspected.snapshot ?? inspected);
  assert.match(names, /"Issues 94 \(94\)"/, 'the badge is its own word, as in Chrome\'s accessible name');
  assert.equal(names.includes('"name":"Issues94'), false, 'no control is named with the words run together');

  const clicked = await call('element_click', { target: { role: 'link', name: 'Issues 94 (94)' } });
  assert.equal(clicked.ok, true, clicked.summary);
  await until(async () => (await page('repo-page.html', 'document.getElementById("where").textContent')) === 'Viewing: issues', { what: 'the Issues tab' });

  // Nothing is loading: a wait that cannot succeed must not blame the language bar.
  const waited = await call('wait_for_state', { text: 'This text never appears', timeoutMs: 1500 });
  assert.equal(waited.error.code, 'TIMEOUT');
  assert.equal(waited.evidence.busyIndicator, undefined, `blamed: ${waited.evidence.busyIndicator}`);
  assert.doesNotMatch(waited.summary, /TypeScript|still working/);
});

// ─── A click that navigates to a slow in-app error page (R2-09, 0.9.3) ─────────

{
async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

e2e('R2-09: a click that navigates to a slow in-app error page (HTTP 200) returns SITE_ERROR', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/slow-error-start.html?v3=slowerr');
    const r = await mcp.call('element_click', { target: { role: 'link', name: 'Open the report' } });
    t.diagnostic(`${r.ok ? 'ok' : r.error?.code}: ${r.summary} ${JSON.stringify(r.evidence?.timings ?? r.error?.evidence?.timings ?? {})}`);
    assert.equal(r.ok, false, r.summary);
    assert.equal(r.error.code, 'SITE_ERROR', r.summary);
  } finally {
    await mcp.stop();
  }
});
}
