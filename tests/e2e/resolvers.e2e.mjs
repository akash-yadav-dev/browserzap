/**
 * The resolver engine's wait kinds and its replay rules, in real Chromium
 * (0.6.0, D-37). Two files before: their wait helpers and stack needs were the
 * same, so they now share one browser boot.
 *
 * A saved workflow is saved explicitly (no recording) and replayed. The cases
 * prove the two promises: a step blocked on a condition is waited for and
 * retried in place, and a step that may already have acted is never repeated.
 * Every kind waits on evidence, not on a sleep, and the page is checked
 * independently after each result.
 *
 *   npm run build:e2e && npm run test:e2e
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
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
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

const call = (tool, args) => mcp.call(tool, args);
const open = (page) => call('browser_navigate', { url: `${base}/${page}` });

async function save(name, steps) {
  const saved = await call('workflow_save', { name, description: `resolver case: ${name}`, steps });
  assert.equal(saved.ok, true, saved.summary);
}

// ─── The wait kinds ──────────────────────────────────────────────────────────

e2e('networkQuiet: a page that polls forever is not "busy", and the wait still ends', async () => {
  const nav = await open('polling-dashboard.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { networkQuiet: true, timeoutMs: 8000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs < 6000, `took ${r.evidence.elapsedMs} ms`);
});

e2e('networkQuiet: one slow request is waited for, not abandoned after STALL_MS', async () => {
  const nav = await open('slow-row.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { networkQuiet: true, timeoutMs: 12000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 5000, `returned at ${r.evidence.elapsedMs} ms, with the request still in flight`);
  assert.equal(r.evidence.stalled, undefined);
});

e2e('indicatorGone: waits until the spinner is gone', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { indicatorGone: true, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 500, `returned at ${r.evidence.elapsedMs} ms, before the spinner went away`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('spinner') === null`), true);
});

e2e('actionable: waits until a disabled button is enabled', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { actionable: { name: 'Late enabled' }, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 800, `returned at ${r.evidence.elapsedMs} ms, before the button was usable`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('late').disabled`), false);
});

e2e('actionable: waits until a covered button is uncovered', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { actionable: { name: 'Covered action' }, timeoutMs: 6000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs >= 500, `returned at ${r.evidence.elapsedMs} ms, while still covered`);
  assert.equal(await stack.pageEval('wait-kinds.html', `document.getElementById('cover').classList.contains('hidden')`), true);
});

e2e('requestDone: a request that answered 2xx satisfies the wait', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const click = await call('element_click', { target: { name: 'Load row' } });
  assert.equal(click.ok, true, click.summary);
  const r = await call('wait_for_state', { requestDone: { method: 'GET', pathContains: 'api-orders' }, timeoutMs: 5000 });
  assert.equal(r.ok, true, r.summary);
  // The request has answered; the page's own handler runs a moment later.
  const state = await until(async () => {
    const text = await stack.pageEval('wait-kinds.html', `document.getElementById('state').textContent`);
    return /^loaded /.test(text) ? text : null;
  }, { what: 'the page to show the loaded rows' });
  assert.match(state, /^loaded /);
});

e2e('requestDone: a 500 answers at once with the status, instead of waiting', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const click = await call('element_click', { target: { name: 'Load failing' } });
  assert.equal(click.ok, true, click.summary);
  const started = Date.now();
  const r = await call('wait_for_state', { requestDone: { pathContains: '/__status/500' }, timeoutMs: 5000 });
  assert.equal(r.ok, false, r.summary);
  assert.equal(r.error.code, 'POSTCONDITION_NOT_MET');
  assert.equal(r.evidence.requestStatus, 500);
  assert.ok(Date.now() - started < 3000, 'a failed request is not waited on');
});

e2e('the original kinds still work', async () => {
  const nav = await open('wait-kinds.html');
  assert.equal(nav.ok, true, nav.summary);
  const r = await call('wait_for_state', { text: 'Wait kinds', timeoutMs: 3000 });
  assert.equal(r.ok, true, r.summary);
  assert.ok(r.evidence.elapsedMs < 1000, `already there, but took ${r.evidence.elapsedMs} ms`);
});

// ─── Replay: wait in place, never repeat what may have acted ─────────────────

e2e('a click on a page whose handler is not wired yet is retried in place, not from step 1', async () => {
  await save('resolver-late', [
    { tool: 'browser_navigate', args: { url: `${base}/late-hydration.html` } },
    { tool: 'element_click', args: { target: { name: 'Continue' } } },
  ]);
  const r = await call('workflow_run', { name: 'resolver-late' });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.evidence.startAt, 0, 'the run never went back to an earlier step');
  const step = r.evidence.steps.find((s) => s.index === 1);
  assert.equal(step.resolved?.by, 'click_no_effect', JSON.stringify(step));
  assert.match(r.summary, /Resolved 1 step\(s\) in place/);
  assert.equal(await stack.pageEval('late-hydration.html', `document.getElementById('state').textContent`), 'continued');
});

e2e('a button disabled until a slow API answers is waited for, then the same click works', async () => {
  await save('resolver-disabled', [
    { tool: 'browser_navigate', args: { url: `${base}/disabled-until-api.html` } },
    // The API answers 6 s after load. On main the navigate waited for the page to go quiet, so the default 5 s
    // target_not_ready budget was enough; navigate now returns at DOM ready + network almost idle (A13), so the step
    // asks for the patient budget (15 s). Test budget only (R1-13); the resolver and its default are unchanged.
    { tool: 'element_click', args: { target: { name: 'Continue' }, timeoutMs: 500 }, patience: 'patient' },
  ]);
  const r = await call('workflow_run', { name: 'resolver-disabled' });
  assert.equal(r.ok, true, r.summary);
  const step = r.evidence.steps.find((s) => s.index === 1);
  assert.equal(step.resolved?.by, 'target_not_ready', JSON.stringify(step));
  assert.equal(await stack.pageEval('disabled-until-api.html', `document.getElementById('state').textContent`), 'continued');
});

e2e('a click that started a request is never repeated, even though it showed nothing yet', async () => {
  await save('resolver-once', [
    { tool: 'browser_navigate', args: { url: `${base}/submit-once.html` } },
    { tool: 'element_click', args: { target: { name: 'Refresh rows' } } },
  ]);
  const r = await call('workflow_run', { name: 'resolver-once' });
  assert.equal(r.ok, true, r.summary);
  const step = r.evidence.steps.find((s) => s.index === 1);
  assert.equal(step.resolved, undefined, 'no in-place retry: the click already acted');
  assert.equal(await stack.pageEval('submit-once.html', `window.__posts`), 1, 'the page was clicked exactly once');
});

e2e('a target that arrives with a slow request is waited for, then the same click works', async () => {
  await save('resolver-late-row', [
    { tool: 'browser_navigate', args: { url: `${base}/slow-row.html` } },
    { tool: 'element_click', args: { target: { text: 'Order 2' }, timeoutMs: 500 } },
  ]);
  const r = await call('workflow_run', { name: 'resolver-late-row' });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.evidence.startAt, 0, 'the run never went back to an earlier step');
  const step = r.evidence.steps.find((s) => s.index === 1);
  assert.equal(step.resolved?.by, 'target_late', JSON.stringify(step));
  assert.equal(await stack.pageEval('slow-row.html', `document.getElementById('state').textContent`), 'picked 2');
});

e2e('a recorded expectation is waited for: the step is done when its request has answered', async () => {
  await save('resolver-expect', [
    { tool: 'browser_navigate', args: { url: `${base}/wait-kinds.html` } },
    {
      tool: 'element_click',
      args: { target: { name: 'Load row' } },
      expect: { request: { method: 'GET', pathContains: 'api-orders' } },
    },
  ]);
  const r = await call('workflow_run', { name: 'resolver-expect' });
  assert.equal(r.ok, true, r.summary);
  const step = r.evidence.steps.find((s) => s.index === 1);
  assert.equal(step.expectationMet, true, JSON.stringify(step));
  // The request has answered; the page's own handler runs a moment later.
  const state = await until(async () => {
    const text = await stack.pageEval('wait-kinds.html', `document.getElementById('state').textContent`);
    return /^loaded /.test(text) ? text : null;
  }, { what: 'the page to show the loaded rows' });
  assert.match(state, /^loaded /);
});

e2e('an expectation that never comes stops the run without clicking again', async () => {
  await save('resolver-expect-miss', [
    { tool: 'browser_navigate', args: { url: `${base}/wait-kinds.html` } },
    {
      tool: 'element_click',
      args: { target: { name: 'Load row' } },
      expect: { request: { method: 'GET', pathContains: 'never-happens' } },
      maxWaitMs: 1200,
    },
  ]);
  const r = await call('workflow_run', { name: 'resolver-expect-miss' });
  assert.equal(r.ok, false, r.summary);
  assert.equal(r.error.code, 'POSTCONDITION_NOT_MET');
  assert.equal(await stack.pageEval('wait-kinds.html', `window.__loads`), 1, 'the click was not repeated');
});
