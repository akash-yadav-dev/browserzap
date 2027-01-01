/**
 * Workflow store, runner and recorder tests (bridge-server/workflows.js,
 * docs/WORKFLOWS.md). The runner is driven with a scripted `execute`, so the
 * stop-and-explain rules are pinned down without a browser; tests/e2e/
 * workflows.e2e.mjs replays real workflows in Chromium.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-workflows-test-'));
process.env.BROWSERZAP_HOME = sandbox;
const wfs = require('../bridge-server/workflows.js');
const { LIMITS } = require('../bridge-server/limits.js');

test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const ORIGIN = 'http://127.0.0.1:8788';
const form = (over = {}) => ({
  name: 'register',
  description: 'Fill the fixture registration form',
  steps: [
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
    { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{full_name}}' } },
    { tool: 'select_option', args: { target: { label: 'Plan' }, option: { label: '{{plan}}' } } },
    { tool: 'element_click', args: { target: { name: 'Submit Registration' }, expect: { urlContains: 'submit-result.html' } }, expectChange: true },
  ],
  params: { plan: { description: 'Plan label', default: 'Team' } },
  ...over,
});

const ok = (extra = {}) => ({ ok: true, state: 'completed', summary: 'done', evidence: {}, nextAction: null, error: null, ...extra });
const fail = (code, extra = {}) => ({ ok: false, state: code === 'USER_CONFIRMATION_REQUIRED' ? 'needs_user' : 'failed', summary: `failed ${code}`, evidence: {}, nextAction: 'x', error: { code, message: code }, ...extra });

// ─── Store and validation ────────────────────────────────────────────────────

test('save derives origins and parameters, versions on overwrite, and lists the result', () => {
  const wf = wfs.save(form());
  assert.equal(wf.version, 1);
  assert.deepEqual(wf.origins, [ORIGIN]);
  assert.deepEqual(Object.keys(wf.params).sort(), ['full_name', 'plan']);
  assert.equal(wf.params.plan.default, 'Team');

  assert.throws(() => wfs.save(form()), /already exists/);
  const v2 = wfs.save(form({ description: 'v2' }), { overwrite: true });
  assert.equal(v2.version, 2);
  assert.equal(v2.createdAt, wf.createdAt);
  assert.deepEqual(wfs.list().map((w) => [w.name, w.version]), [['register', 2]]);

  const file = path.join(wfs.workflowsDir(), 'register.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(wfs.workflowsDir()).some((f) => f.endsWith('.tmp')), false, 'no temp files left');
});

test('unsafe or unusable definitions are refused with a step-numbered reason', () => {
  const step = (s) => ({ name: 'bad', origins: [ORIGIN], steps: [s] });
  const cases = [
    [step({ tool: 'element_click', args: { target: { ref: 'e3' } } }), /step 1: refs only live/],
    [step({ tool: 'element_click', args: { target: { name: 'x' }, expect: { target: { ref: 'e9' } } } }), /refs only live/],
    [step({ tool: 'element_click', args: { target: { name: 'Pay' }, approvalId: 'a1' } }), /approvals are given per run/],
    [step({ tool: 'field_fill', args: { target: { label: 'Password' }, value: 'hunter2' } }), /sensitive field/],
    [step({ tool: 'field_fill', args: { target: { label: 'Card number' }, value: '4111' } }), /sensitive field/],
    [step({ tool: 'page_inspect', args: {} }), /cannot be a workflow step/],
    [step({ tool: 'browser_new_tab', args: {} }), /cannot be a workflow step/],
    [step({ tool: 'element_click', args: { target: { selector: '#x' } } }), /step 1 \(element_click\).*selector is not a known parameter/],
    [step({ tool: 'element_click', args: { target: { name: 'x' } }, sneaky: 1 }), /sneaky is not a known step field/],
    [{ name: 'bad', steps: [{ tool: 'element_click', args: { target: { name: 'x' } } }] }, /tied to at least one origin/],
    [{ name: 'bad', origins: ['javascript:alert(1)'], steps: [{ tool: 'element_click', args: { target: { name: 'x' } } }] }, /not an http\(s\) origin/],
    [{ name: 'Bad Name', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { name: 'x' } } }] }, /Workflow names/],
    [{ name: '../escape', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { name: 'x' } } }] }, /Workflow names/],
    [{ name: 'bad', origins: [ORIGIN], steps: [] }, /at least one step/],
    [{ name: 'bad', origins: [ORIGIN], steps: Array(101).fill({ tool: 'browser_scroll', args: { direction: 'down' } }) }, /at most 100 steps/],
    [{ name: 'bad', origins: [ORIGIN], steps: [{ tool: 'field_fill', args: { target: { label: 'x' }, value: '{{Bad-Param}}' } }], params: { 'Bad-Param': {} } }, /must match/],
  ];
  for (const [definition, pattern] of cases) {
    assert.throws(() => wfs.save(definition), (err) => err instanceof wfs.WorkflowError && pattern.test(err.message), String(pattern));
  }
  // A placeholder for a sensitive field is allowed: the extension refuses it at run time anyway.
  assert.doesNotThrow(() => wfs.normalise(step({ tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } }), { name: 'bad' }));
});

test('a hand-edited file gets the same checks when loaded', () => {
  fs.writeFileSync(path.join(wfs.workflowsDir(), 'edited.json'), JSON.stringify({
    schema: 1, name: 'edited', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { ref: 'e1' } } }],
  }));
  assert.throws(() => wfs.load('edited'), /refs only live/);
  assert.equal(wfs.list().find((w) => w.name === 'edited').broken.includes('refs'), true);
  fs.writeFileSync(path.join(wfs.workflowsDir(), 'garbled.json'), '{nope');
  assert.throws(() => wfs.load('garbled'), /not valid JSON/);
  assert.throws(() => wfs.load('missing'), (e) => e.code === 'WORKFLOW_NOT_FOUND');
  fs.unlinkSync(path.join(wfs.workflowsDir(), 'edited.json'));
  fs.unlinkSync(path.join(wfs.workflowsDir(), 'garbled.json'));
});

test('parameters: supplied values win over defaults; missing and unknown ones are refused', () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  assert.deepEqual(wfs.resolveParams(wf, { full_name: 'Robin' }), { full_name: 'Robin', plan: 'Team' });
  assert.deepEqual(wfs.resolveParams(wf, { full_name: 'R', plan: 'Basic' }), { full_name: 'R', plan: 'Basic' });
  assert.throws(() => wfs.resolveParams(wf, {}), /Missing parameter\(s\).*full_name/);
  assert.throws(() => wfs.resolveParams(wf, { full_name: 'R', extra: 'x' }), /"extra" is not a parameter/);
  assert.throws(() => wfs.resolveParams(wf, { full_name: 7 }), /must be a string/);
  assert.throws(() => wfs.resolveParams(wf, { full_name: 'x'.repeat(10001) }), /at most 10000/);
  assert.deepEqual(wfs.substitute({ a: 'Hi {{ full_name }}!', b: ['{{plan}}'], c: 3 }, { full_name: 'R', plan: 'T' }), { a: 'Hi R!', b: ['T'], c: 3 });
  // Substitution is literal: a value that looks like a placeholder is not expanded again.
  assert.equal(wfs.substitute('{{a}}', { a: '{{b}}', b: 'no' }), '{{b}}');
});

// ─── Runner ──────────────────────────────────────────────────────────────────

function scripted(responses) {
  const calls = [];
  const execute = async (tool, args, opts) => {
    calls.push({ tool, args, opts });
    const next = responses.shift();
    return typeof next === 'function' ? next(tool, args) : next ?? ok();
  };
  return { calls, execute };
}

test('a run substitutes parameters, confines every step to the workflow origins and reports each step', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const { calls, execute } = scripted([]);
  const result = await wfs.run(wf, { params: { full_name: 'Robin' }, execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.evidence.completedSteps, 4);
  assert.equal(calls[1].args.value, 'Robin');
  assert.deepEqual(calls[2].args.option, { label: 'Team' });
  for (const c of calls) assert.deepEqual(c.opts.allowedOrigins, [ORIGIN]);
  assert.equal(JSON.stringify(result).includes('Robin'), false, 'parameter values are not echoed in the result');
});

test('the server allowlist narrows the run, and a workflow outside it never starts', async () => {
  const wf = wfs.normalise({ ...form(), origins: [ORIGIN, 'https://other.example'] }, { name: 'register' });
  const { calls, execute } = scripted([]);
  await wfs.run(wf, { params: { full_name: 'R' }, execute, allowedOrigins: ['https://other.example', 'https://third.example'] });
  assert.deepEqual(calls[0].opts.allowedOrigins, ['https://other.example']);
  await assert.rejects(wfs.run(wf, { params: { full_name: 'R' }, execute, allowedOrigins: ['https://nowhere.example'] }), (e) => e.code === 'POLICY_BLOCKED');
});

test('the run stops at the first failed step and says how to continue', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const { calls, execute } = scripted([ok(), ok(), fail('TARGET_NOT_FOUND')]);
  const result = await wfs.run(wf, { params: { full_name: 'R' }, execute });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TARGET_NOT_FOUND');
  assert.equal(result.evidence.stoppedAt, 2);
  assert.equal(result.evidence.completedSteps, 2);
  assert.equal(calls.length, 3, 'nothing after the failed step ran');
  assert.match(result.nextAction, /record the workflow again/);
});

test('an approval stop returns the approval id, and continuing with startAt + approvalId passes it to that step only', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const first = scripted([ok(), ok(), ok(), fail('USER_CONFIRMATION_REQUIRED', { approvalId: 'appr-1', summary: 'Approve submit' })]);
  const stopped = await wfs.run(wf, { params: { full_name: 'R' }, execute: first.execute });
  assert.equal(stopped.state, 'needs_user');
  assert.equal(stopped.evidence.stoppedAt, 3);
  assert.match(stopped.nextAction, /startAt: 3, approvalId: "appr-1"/);

  const second = scripted([]);
  const resumed = await wfs.run(wf, { params: { full_name: 'R' }, execute: second.execute, startAt: 3, approvalId: 'appr-1' });
  assert.equal(resumed.ok, true);
  assert.equal(second.calls.length, 1);
  assert.equal(second.calls[0].args.approvalId, 'appr-1');
  assert.equal(Object.hasOwn(wf.steps[3].args, 'approvalId'), false, 'the stored workflow is not modified');

  const third = scripted([]);
  await wfs.run(wf, { params: { full_name: 'R' }, execute: third.execute, startAt: 1, approvalId: 'appr-1' });
  assert.equal(third.calls[0].args.approvalId, 'appr-1', 'a field_fill step can be the one that asked (a consequential checkbox, SEC-C2)');
  assert.equal(Object.hasOwn(third.calls[2].args, 'approvalId'), false, 'but only the step at startAt gets it');

  const fourth = scripted([]);
  await wfs.run(wf, { params: { full_name: 'R' }, execute: fourth.execute, startAt: 2, approvalId: 'appr-1' });
  assert.equal(Object.hasOwn(fourth.calls[0].args, 'approvalId'), false, 'approvalId only goes to click, key and fill steps');
});

test('a click that changed the page when recorded must change it again', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const { execute } = scripted([ok(), ok(), ok(), ok({ evidence: { noObservableChange: true } })]);
  const result = await wfs.run(wf, { params: { full_name: 'R' }, execute });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'POSTCONDITION_NOT_MET');
  assert.equal(result.evidence.stoppedAt, 3);
});

test('a run honours cancellation and its overall deadline', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const controller = new AbortController();
  const { execute } = scripted([() => { controller.abort(); return ok(); }]);
  const cancelled = await wfs.run(wf, { params: { full_name: 'R' }, execute, signal: controller.signal });
  assert.equal(cancelled.error.code, 'CANCELLED');
  assert.equal(cancelled.evidence.stoppedAt, 1);

  let t = 0;
  const slow = await wfs.run(wf, { params: { full_name: 'R' }, execute: async () => { t += 350_000; return ok(); }, now: () => t });
  assert.equal(slow.error.code, 'TIMEOUT');
  assert.match(slow.nextAction, /startAt: 2/);
});

test('bad run input is refused before any step runs', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const { calls, execute } = scripted([]);
  await assert.rejects(wfs.run(wf, { params: {}, execute }), /Missing parameter/);
  await assert.rejects(wfs.run(wf, { params: { full_name: 'R' }, execute, startAt: 9 }), /startAt must be between/);
  assert.equal(calls.length, 0);
});

// ─── Recorder ────────────────────────────────────────────────────────────────

test('a recorder with retention disabled never caches text or exposes a default', () => {
  const rec = new wfs.Recorder({ name: 'no-cache', retainValues: false });
  rec.observe('field_fill', { target: { label: 'Name' }, value: 'Sample name' }, ok({ evidence: { length: 11 } }));
  rec.observe('browser_press_key', { text: 'Sample note' }, ok({ evidence: { typedChars: 11 } }));
  assert.deepEqual(rec.values, {});
  assert.equal(JSON.stringify(rec.definition({ keepValues: true })).includes('Sample'), false);
});

test('MCP recording requires process opt-in and a stop request to keep defaults', async (t) => {
  const { createWorkflowTools } = require('../bridge-server/mcp-workflow-tools.js');
  const key = 'BROWSERZAP_ALLOW_RECORDED_DEFAULTS';
  const prior = process.env[key];
  t.after(() => {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  });
  for (const [name, flag, keep] of [['private-fill', '0', false], ['ordinary-fill', '1', true], ['no-default', '1', false]]) {
    process.env[key] = flag;
    const tools = createWorkflowTools({ log() {} });
    const record = (args) => tools.workflowTool(1, 'trace', 'workflow_record', args);
    assert.equal((await record({ action: 'start', name })).ok, true);
    const page = { url: ORIGIN + '/form' };
    tools.observe('browser_navigate', { url: page.url }, ok({ page }));
    tools.observe('field_fill', { target: { label: 'City' }, value: 'Lisbon' }, ok({ page, evidence: { length: 6 } }));
    tools.observe('field_fill', { target: { label: 'Other' }, value: 'Private' }, ok({ page }));
    if (flag === '0') {
      assert.equal((await record({ action: 'stop', keepValues: true })).ok, false);
      assert.equal(wfs.exists(name), false);
      assert.equal(tools.recording(), name);
    }
    assert.equal((await record({ action: 'stop', keepValues: keep })).ok, true);
    const wf = wfs.load(name);
    assert.equal(wf.params.city.default, keep ? 'Lisbon' : undefined);
    assert.equal(JSON.stringify(wf).includes('Private'), false);
  }
});

test('the recorder turns refs into role + name, values into parameters, and navigations into postconditions', () => {
  const rec = new wfs.Recorder({ name: 'rec' });
  rec.observe('browser_navigate', { url: `${ORIGIN}/form.html` }, ok({ page: { url: `${ORIGIN}/form.html` } }));
  rec.observe('page_inspect', {}, ok({ snapshot: { elements: [{ ref: 'e4', role: 'button', name: 'Continue', context: 'Billing account' }] } }));
  rec.observe('element_click', { target: { ref: 'e4' } }, ok({ evidence: { domChanged: true }, page: { url: `${ORIGIN}/form.html` } }));
  rec.observe('field_fill', { target: { label: 'Full name' }, value: 'Robin Secret' }, ok({ evidence: { verified: true, length: 12 }, page: { url: `${ORIGIN}/form.html` } }));
  rec.observe('field_fill', { target: { label: 'I accept the fixture terms' }, value: 'true' }, ok({ evidence: { verified: true, changed: true } }));
  rec.observe('element_click', { target: { name: 'Submit Registration' }, approvalId: 'appr-9' },
    ok({ evidence: { navigated: true }, page: { url: `${ORIGIN}/submit-result.html?fullName=Robin` } }));
  rec.observe('element_click', { target: { name: 'Nothing' } }, fail('TARGET_NOT_FOUND'));
  rec.observe('screenshot_capture', {}, ok());

  const def = rec.definition();
  const wf = wfs.normalise(def, { name: 'rec' });
  assert.equal(wf.steps.length, 5, 'failed calls and non-step tools are not recorded');
  assert.deepEqual(wf.steps[1].args.target, { role: 'button', name: 'Continue', within: 'Billing account' });
  assert.equal(wf.steps[1].expectChange, true);
  assert.equal(wf.steps[2].args.value, '{{full_name}}');
  assert.equal(wf.steps[3].args.value, 'true', 'checkbox values stay literal');
  assert.equal(Object.hasOwn(wf.steps[4].args, 'approvalId'), false);
  assert.deepEqual(wf.steps[4].args.expect, { urlContains: '/submit-result.html' });
  assert.equal(JSON.stringify(def).includes('Robin Secret'), false, 'typed values are not stored by default');
  assert.equal(rec.definition({ keepValues: true }).params.full_name.default, 'Robin Secret');
});

test('0.9: a drag, a text selection, a hover and typed text are recorded as steps, by name, typed text as a parameter', () => {
  const rec = new wfs.Recorder({ name: 'board' });
  const page = { url: `${ORIGIN}/drag.html` };
  rec.observe('browser_navigate', { url: page.url }, ok({ page }));
  rec.observe('page_inspect', {}, ok({ snapshot: { elements: [
    { ref: 'e1', role: 'clickable', name: 'Card A', context: 'To do' },
    { ref: 'e2', role: 'clickable', name: 'Done', context: 'Board' },
  ] } }));
  rec.observe('element_drag', { from: { ref: 'e1' }, to: { ref: 'e2' } },
    ok({ evidence: { domChanged: true, drag: 'html5' }, element: { role: 'clickable', name: 'Card A' }, to: { ref: 'e2', role: 'clickable', name: 'Done' }, page }));
  rec.observe('text_select', { target: { name: 'Story' }, text: 'next week' }, ok({ evidence: { method: 'mouse' }, page }));
  rec.observe('element_hover', { target: { name: 'Account menu' } }, ok({ evidence: {}, page }));
  rec.observe('browser_press_key', { text: 'Private note for Robin' }, ok({ evidence: { typedChars: 22 }, page }));
  const def = rec.definition();
  const wf = wfs.normalise(def, { name: 'board' });
  assert.equal(wf.steps.length, 5);
  assert.deepEqual(wf.steps[1].args.from, { role: 'clickable', name: 'Card A' });
  assert.deepEqual(wf.steps[1].args.to, { role: 'clickable', name: 'Done' });
  assert.equal(wf.steps[1].expectChange, true, 'a drag that changed the page is waited for on replay');
  assert.equal(wf.steps[2].tool, 'text_select');
  assert.equal(wf.steps[3].tool, 'element_hover');
  assert.match(wf.steps[4].args.text, /^\{\{typed_text(_\d+)?\}\}$/);
  assert.equal(JSON.stringify(def).includes('Private note'), false, 'typed text is never stored in the workflow file');
});

test('0.9: a saved drag step needs names, not refs', () => {
  const steps = [{ tool: 'element_drag', args: { from: { ref: 'e1' }, to: { name: 'Done' } } }];
  assert.throws(() => wfs.normalise({ name: 'bad', origins: [ORIGIN], steps }, { name: 'bad' }), /refs only live/);
  const good = wfs.normalise({ name: 'good', origins: [ORIGIN], steps: [{ tool: 'element_drag', args: { from: { name: 'Card A' }, by: { dx: 0, dy: 120 } } }] }, { name: 'good' });
  assert.equal(good.steps[0].tool, 'element_drag');
});

test('a slow site while recording gives the replayed step a matching timeout, capped', () => {
  const rec = new wfs.Recorder({ name: 'slow' });
  const page = { url: `${ORIGIN}/form.html` };
  rec.observe('browser_navigate', { url: page.url }, ok({ page }));
  rec.observe('field_fill', { target: { label: 'Late city' }, value: 'Lisbon' }, ok({ evidence: { verified: true, length: 6, waitedForTargetMs: 1400 }, page }));
  rec.observe('element_click', { target: { name: 'Load more' } }, ok({ evidence: { domChanged: true, elapsedMs: 2600 }, page }));
  rec.observe('element_click', { target: { name: 'Glacial' } }, ok({ evidence: { domChanged: true, elapsedMs: 50000 }, page }));
  rec.observe('element_click', { target: { name: 'Quick' } }, ok({ evidence: { domChanged: true, elapsedMs: 220 }, page }));
  rec.observe('select_option', { target: { label: 'Plan' }, option: { label: 'Team' }, timeoutMs: 500 }, ok({ evidence: { verified: true, waitedForTargetMs: 450 }, page }));
  const wf = wfs.normalise(rec.definition(), { name: 'slow' });
  assert.equal(wf.steps[1].args.timeoutMs, 5000, 'fill: 3 × 1400 ms, raised to the 5 s default floor');
  assert.equal(wf.steps[2].args.timeoutMs, 7800, 'click: 3 × 2600 ms to see the change');
  assert.equal(wf.steps[3].args.timeoutMs, 120000, 'capped at 120 s');
  assert.equal(wf.steps[4].args.timeoutMs, undefined, 'a fast step keeps the defaults');
  assert.equal(wf.steps[5].args.timeoutMs, 500, 'an explicit timeout is kept');
});

test('the recorder refuses to save a step it could not describe', () => {
  const rec = new wfs.Recorder({ name: 'rec2' });
  rec.observe('browser_navigate', { url: `${ORIGIN}/a.html` }, ok({ page: { url: `${ORIGIN}/a.html` } }));
  rec.observe('element_click', { target: { ref: 'e77' } }, ok({ evidence: {} }));
  assert.throws(() => rec.definition(), /used ref "e77"/);
  assert.throws(() => new wfs.Recorder({ name: 'rec3' }).definition(), /Nothing was recorded/);
});

test('time spent waiting for a person does not count toward the run limit (AU-05)', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  let t = 0;
  // Each step "took" 4 minutes, of which 3 min 55 s were the person deciding on an approval.
  const execute = async () => { t += 240_000; return ok({ evidence: { waitedForPersonMs: 235_000 } }); };
  const result = await wfs.run(wf, { params: { full_name: 'R' }, execute, now: () => t });
  assert.equal(result.ok, true, result.summary);
});

test('safe steps are retried after a timeout or a busy server; clicks never are (AU-08)', async () => {
  const wf = wfs.normalise(form(), { name: 'register' });
  const { calls, execute } = scripted([
    fail('NAVIGATION_FAILED', { evidence: { httpStatus: 503, retryable: true } }), ok(), // navigate: retried once
    fail('TIMEOUT'), fail('TIMEOUT'), ok(), // fill: retried twice
  ]);
  const result = await wfs.run(wf, { params: { full_name: 'R' }, execute, retryDelaysMs: [0, 0] });
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.evidence.steps[0].retries, 1);
  assert.equal(result.evidence.steps[1].retries, 2);
  assert.equal(calls.length, 7);

  const notRetried = scripted([ok(), ok(), ok(), fail('TIMEOUT')]);
  const click = await wfs.run(wf, { params: { full_name: 'R' }, execute: notRetried.execute, retryDelaysMs: [0, 0] });
  assert.equal(click.error.code, 'TIMEOUT');
  assert.equal(notRetried.calls.length, 4, 'the click was not repeated');

  const missing = scripted([fail('NAVIGATION_FAILED', { evidence: { httpStatus: 404, retryable: false } })]);
  await wfs.run(wf, { params: { full_name: 'R' }, execute: missing.execute, retryDelaysMs: [0, 0] });
  assert.equal(missing.calls.length, 1, 'a 404 is not retried');
});

const plainClick = (name = 'no-effect') => wfs.normalise({
  name,
  steps: [
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
    { tool: 'element_click', args: { target: { name: 'Continue' } } },
  ],
}, { name });

test('cancelling during the no-effect observation never sends the wait or another click', async () => {
  const controller = new AbortController();
  const { calls, execute } = scripted([
    ok(),
    ok({ evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0, retryCheckpoint: 'initial' } }),
  ]);
  const result = await wfs.run(plainClick(), {
    execute, signal: controller.signal,
    onStep: ({ resolving }) => { if (resolving === 'click_no_effect') queueMicrotask(() => controller.abort()); },
  });
  assert.equal(result.error.code, 'CANCELLED');
  assert.equal(calls.length, 2);
});

test('a delayed request or lost tracking prevents the repeat click after a resolver wait', async () => {
  for (const retryCheckpoint of ['later', undefined]) {
    const { calls, execute } = scripted([
      ok(),
      ok({ evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0, retryCheckpoint: 'initial' } }),
      ok({ evidence: { retryCheckpoint } }),
    ]);
    const result = await wfs.run(plainClick(), { execute });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'POSTCONDITION_NOT_MET');
    assert.equal(calls.filter(call => call.tool === 'element_click').length, 1);
  }
});

test('a reversible click that changed nothing is retried in place after its wait, and the record says so', async () => {
  const wf = plainClick();
  const { calls, execute } = scripted([
    ok(), // navigate
    ok({ evidence: { noObservableChange: true, risk: 'reversible', requestsStarted: 0, retryCheckpoint: 'same' } }),
    ok({ evidence: { elapsedMs: 60, retryCheckpoint: 'same' } }), // wait_for_state: actionable + networkQuiet
    ok({ evidence: { domChanged: true, risk: 'reversible', elapsedMs: 4000 } }), // the same click, again
  ]);
  const result = await wfs.run(wf, { execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls[2].tool, 'wait_for_state');
  assert.deepEqual(calls[2].args.actionable, { name: 'Continue' });
  assert.equal(calls[2].args.networkQuiet, true);
  assert.equal(calls[3].tool, 'element_click');
  assert.deepEqual(calls[3].args, calls[1].args, 'the same step, unchanged');
  assert.equal(result.evidence.steps[1].resolved.by, 'click_no_effect');
  assert.equal(result.evidence.steps[1].resolved.attempt, 1);
  assert.equal(result.evidence.steps[1].resolved.waitedMs, 2060, 'observation plus actionable wait, excluding the retried step');
  assert.match(result.summary, /Resolved 1 step\(s\) in place/);
});

test('a click that started a request is never repeated, whatever the resolver would like', async () => {
  const wf = plainClick();
  const { calls, execute } = scripted([
    ok(), // navigate
    ok({
      evidence: {
        noObservableChange: true,
        risk: 'reversible',
        requestsStarted: 1,
        likelyCause: 'server_slow',
        slowestRequest: { url: 'https://shop.example/api/orders', type: 'Fetch', ageMs: 1500 },
      },
    }),
  ]);
  const result = await wfs.run(wf, { execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls.length, 2, 'navigate and one click: no second click');
});

test('a consequential click is never repeated, even when it changed nothing', async () => {
  const wf = plainClick();
  const { calls, execute } = scripted([
    ok(),
    ok({ evidence: { noObservableChange: true, risk: 'external_side_effect', requestsStarted: 0 } }),
  ]);
  const result = await wfs.run(wf, { execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls.length, 2);
});

test('a blocker that never clears keeps the step\'s own failure and names the blocker', async () => {
  const wf = plainClick();
  const { calls, execute } = scripted([
    ok(),
    fail('TARGET_NOT_INTERACTABLE'),
    fail('TIMEOUT', { evidence: { elapsedMs: 500 } }), // the actionable wait did not clear
  ]);
  const result = await wfs.run(wf, { execute });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'TARGET_NOT_INTERACTABLE', 'the step\'s failure, not the wait\'s');
  assert.equal(calls.length, 3);
  assert.equal(result.evidence.steps[1].blocker.by, 'target_not_ready');
  assert.equal(result.evidence.steps[1].resolved, undefined);
});

test('patience and maxWaitMs are validated and stored on the step', () => {
  const wf = wfs.save({
    name: 'patience-demo',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } }, patience: 'patient', maxWaitMs: 9000 },
    ],
  }, { overwrite: true });
  assert.equal(wf.steps[1].patience, 'patient');
  assert.equal(wf.steps[1].maxWaitMs, 9000);

  assert.throws(
    () => wfs.save({ name: 'bad-patience', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { name: 'x' } }, patience: 'slow' }] }),
    /patience must be/,
  );
  assert.throws(
    () => wfs.save({ name: 'bad-maxwait', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { name: 'x' } }, maxWaitMs: 50 }] }),
    /maxWaitMs must be/,
  );
});

test('a blocker seen in most earlier runs is waited for before acting, and the hint says so', async () => {
  const definition = () => ({
    name: 'promote',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  });
  const wf = wfs.save(definition(), { overwrite: true });
  const learning = wfs.runHistory(wf);
  for (let n = 0; n < 10; n++) {
    learning.record(1, 800);
    learning.recordProfile(1, { settleMs: 400, blocker: 'api_pending', cleared: true, resolved: true, ok: true });
  }
  learning.save();

  const history = wfs.runHistory(wf);
  assert.equal(history.profile(1).promotedId, 'api_pending');
  assert.equal(history.profile(1).p95Ms, 800);

  const { calls, execute } = scripted([
    ok(), // navigate
    ok({ evidence: { elapsedMs: 20 } }), // the promoted pre-wait: networkQuiet
    ok({ evidence: { domChanged: true, risk: 'reversible' } }), // the click
  ]);
  const result = await wfs.run(wf, { execute, history });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls[1].tool, 'wait_for_state');
  assert.equal(calls[1].args.networkQuiet, true);
  assert.equal(calls[2].tool, 'element_click');
  assert.deepEqual(result.evidence.hints, [{ index: 1, hint: 'often blocked on api_pending; this run waits for it before acting' }]);
});

test('a blocker about what a step produced is never waited for before the step', async () => {
  const wf = wfs.save({
    name: 'promote-effect',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } }, expect: { request: { pathContains: 'api-orders' } } },
    ],
  }, { overwrite: true });
  const learning = wfs.runHistory(wf);
  for (let n = 0; n < 10; n++) {
    learning.record(1, 800);
    learning.recordProfile(1, { blocker: 'expectation_unmet', cleared: true, resolved: true, ok: true });
  }
  learning.save();

  const history = wfs.runHistory(wf);
  assert.equal(history.profile(1).promotedId, null, 'an effect cannot be there before the step runs');
  const { calls, execute } = scripted([ok(), ok({ evidence: { domChanged: true, risk: 'reversible' } }), ok()]);
  const result = await wfs.run(wf, { execute, history });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls[1].tool, 'element_click', 'no pre-wait was inserted');
  assert.equal(result.evidence.hints, undefined);
});

test('a resolver that never cleared for a step is skipped there', async () => {
  const wf = wfs.save({
    name: 'demote',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  }, { overwrite: true });
  const learning = wfs.runHistory(wf);
  for (let n = 0; n < 3; n++) learning.recordProfile(1, { blocker: 'target_not_ready', cleared: false, resolved: false, ok: false });
  learning.save();

  const history = wfs.runHistory(wf);
  assert.deepEqual(history.profile(1).demoted, ['target_not_ready']);
  const { calls, execute } = scripted([ok(), fail('TARGET_NOT_INTERACTABLE')]);
  const result = await wfs.run(wf, { execute, history });
  assert.equal(calls.length, 2, 'no wait was attempted for the demoted resolver');
  assert.equal(result.error.code, 'TARGET_NOT_INTERACTABLE');
});

test('the step profile holds only numbers and blocker ids', () => {
  const wf = wfs.save({
    name: 'profile-shape',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  }, { overwrite: true });
  const history = wfs.runHistory(wf);
  history.record(1, 810);
  history.recordProfile(1, { settleMs: 400, blocker: 'api_pending', cleared: true, resolved: true, ok: true });
  history.save();

  const file = path.join(wfs.workflowsDir(), '..', 'workflow-history', 'profile-shape.json');
  const text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /Continue|wait-kinds|http/);
  assert.deepEqual(JSON.parse(text).steps['1'], {
    ms: [810],
    settleMs: [400],
    blockers: { api_pending: { seen: 1, cleared: 1 } },
    blockerRuns: ['api_pending'],
    outcomes: { ok: 0, ok_after_resolve: 1, failed: 0 },
  });
});

test('promotion looks at the last ten runs: a blocker that stops happening is no longer waited for (A6-07)', async () => {
  const wf = wfs.save({
    name: 'promote-ring',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  }, { overwrite: true });
  const first = wfs.runHistory(wf);
  for (let n = 0; n < 10; n++) {
    first.record(1, 800);
    first.recordProfile(1, n < 6
      ? { blocker: 'api_pending', cleared: true, resolved: true, ok: true }
      : { ok: true });
  }
  first.save();
  const promoted = wfs.runHistory(wf).profile(1);
  assert.equal(promoted.promotedId, 'api_pending', '6 of the last 10 runs hit it, and it cleared');
  assert.equal(promoted.blockers.api_pending.recent, 6);

  // The site is fixed: ten ordinary runs, and the ring no longer mentions it.
  const fixed = wfs.runHistory(wf);
  for (let n = 0; n < 10; n++) {
    fixed.record(1, 800);
    fixed.recordProfile(1, { ok: true });
  }
  fixed.save();
  const learned = wfs.runHistory(wf).profile(1);
  assert.equal(learned.window, 10);
  assert.equal(learned.promotedId, null, 'nothing waits before the click any more');
  assert.equal(learned.blockers.api_pending.seen, 6, 'the lifetime count is kept for the record');
  assert.equal(learned.blockers.api_pending.recent, 0, 'but the last ten runs say it is gone');

  const { calls, execute } = scripted([ok(), ok({ evidence: { domChanged: true, risk: 'reversible' } })]);
  const result = await wfs.run(wf, { execute, history: wfs.runHistory(wf) });
  assert.equal(result.ok, true, result.summary);
  assert.deepEqual(calls.map((c) => c.tool), ['browser_navigate', 'element_click'], 'no pre-wait was inserted');
  assert.equal(result.evidence.hints, undefined);

  // The ring is bounded, and holds ids and nulls only.
  const file = path.join(wfs.workflowsDir(), '..', 'workflow-history', 'promote-ring.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).steps['1'];
  assert.equal(stored.blockerRuns.length, 10);
  assert.deepEqual(stored.blockerRuns.filter((id) => id !== null), []);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Continue|wait-kinds|http/);
});

test('a step profile written before the ring loads without error and is never promoted from lifetime counts (A6-07)', async () => {
  const wf = wfs.save({
    name: 'old-profile',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Continue' } } },
    ],
  }, { overwrite: true });
  const file = path.join(wfs.workflowsDir(), '..', 'workflow-history', 'old-profile.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The 0.6.0 shape before A6-07: lifetime counts, no ring.
  fs.writeFileSync(file, JSON.stringify({
    version: wf.version,
    steps: {
      1: {
        ms: [700, 720, 740],
        settleMs: [120],
        blockers: { api_pending: { seen: 9, cleared: 9 } },
        outcomes: { ok: 1, ok_after_resolve: 9, failed: 0 },
      },
    },
  }));

  const learned = wfs.runHistory(wf).profile(1);
  assert.equal(learned.runs, 3);
  assert.equal(learned.window, 0, 'no ring: no history for the last ten runs');
  assert.equal(learned.p95Ms, 740, 'the durations it does hold are still used');
  assert.equal(learned.promotedId, null, 'lifetime counts alone never promote');
  assert.equal(learned.blockers.api_pending.seen, 9);

  const { calls, execute } = scripted([ok(), ok({ evidence: { domChanged: true, risk: 'reversible' } })]);
  const result = await wfs.run(wf, { execute, history: wfs.runHistory(wf) });
  assert.equal(result.ok, true, result.summary);
  assert.deepEqual(calls.map((c) => c.tool), ['browser_navigate', 'element_click']);
  assert.equal(result.evidence.hints, undefined);

  // Writing it back keeps what the old file had and starts the ring.
  const upgraded = wfs.runHistory(wf);
  upgraded.recordProfile(1, { blocker: 'api_pending', cleared: true, resolved: true, ok: true });
  upgraded.save();
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).steps['1'];
  assert.deepEqual(stored.blockerRuns, ['api_pending']);
  assert.equal(stored.ms.length, 3, 'the durations are not lost');
  assert.equal(stored.blockers.api_pending.seen, 10);

  // The 0.5.x array-only shape still loads too.
  fs.writeFileSync(file, JSON.stringify({ version: wf.version, steps: { 1: [700, 720, 740] } }));
  const oldest = wfs.runHistory(wf).profile(1);
  assert.equal(oldest.p95Ms, 740);
  assert.equal(oldest.promotedId, null);
  assert.equal(wfs.runHistory(wf).typicalMs(1), 740);
});

test('a step expectation is validated, stored, and written by the recorder without values', () => {
  const wf = wfs.save({
    name: 'expect-valid',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      {
        tool: 'element_click',
        args: { target: { name: 'Continue' } },
        expect: { appears: { role: 'dialog', name: 'Select an account' }, request: { method: 'get', pathContains: '/api/orders' }, settleMs: 400 },
      },
    ],
  }, { overwrite: true });
  assert.deepEqual(wf.steps[1].expect, {
    appears: { role: 'dialog', name: 'Select an account' },
    request: { method: 'GET', pathContains: '/api/orders' },
    settleMs: 400,
  });
  const bad = (expect, pattern) => assert.throws(
    () => wfs.save({ name: 'bad-expect', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { name: 'x' } }, expect }] }),
    pattern,
  );
  bad({}, /needs appears, request or settleMs/);
  bad({ sneaky: 'x' }, /not a known expectation field/);
  bad({ appears: { ref: 'e3' } }, /refs only live/);
  bad({ request: { pathContains: '' } }, /pathContains/);
  bad({ request: { method: 'GET' } }, /pathContains/);
  bad({ settleMs: -1 }, /settleMs/);

  const rec = new wfs.Recorder({ name: 'expect-rec' });
  rec.observe('element_click', { target: { name: 'Open' } }, ok({
    evidence: {
      domChanged: true,
      requestStarted: { method: 'GET', pathContains: '/api/orders/*' },
      appeared: { role: 'dialog', name: 'Select an account' },
      waitedForSettleMs: 420,
    },
  }));
  assert.deepEqual(rec.definition().steps[0].expect, {
    appears: { role: 'dialog', name: 'Select an account' },
    request: { method: 'GET', pathContains: '/api/orders/*' },
    settleMs: 420,
  });
});

test('a step is done when what it produced is there; otherwise it fails without a second click', async () => {
  const wf = wfs.save({
    name: 'expect-run',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      {
        tool: 'element_click',
        args: { target: { name: 'Load row' } },
        expect: { request: { method: 'GET', pathContains: 'api-orders' } },
      },
    ],
  }, { overwrite: true });

  const met = scripted([
    ok(),
    ok({ evidence: { domChanged: true, risk: 'reversible' } }),
    ok({ evidence: { elapsedMs: 40 } }), // the expectation wait
  ]);
  const good = await wfs.run(wf, { execute: met.execute });
  assert.equal(good.ok, true, good.summary);
  assert.equal(met.calls[2].tool, 'wait_for_state');
  assert.deepEqual(met.calls[2].args.requestDone, { method: 'GET', pathContains: 'api-orders' });
  assert.equal(good.evidence.steps[1].expectationMet, true);

  const unmet = scripted([
    ok(),
    ok({ evidence: { domChanged: true, risk: 'reversible' } }),
    fail('TIMEOUT', { evidence: { elapsedMs: 1000, notReady: 'the request has not started yet' } }),
  ]);
  const bad = await wfs.run(wf, { execute: unmet.execute });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'POSTCONDITION_NOT_MET');
  assert.match(bad.summary, /what it produced did not appear/, 'the failure says what was missing');
  assert.match(bad.evidence.steps[1].error.message, /what it produced did not appear/, 'not the step\'s success sentence');
  assert.equal(unmet.calls.filter((c) => c.tool === 'element_click').length, 1, 'the click was not repeated');
  assert.equal(bad.evidence.steps[1].expectationMet, false);
});

test('the settle a recording measured is the budget of the expectation wait, never a pause (A6-10)', async () => {
  const definition = ({ settleMs = 900, extra = {} } = {}) => ({
    name: 'expect-budget',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      {
        tool: 'element_click',
        args: { target: { name: 'Load row' } },
        expect: { ...(settleMs === null ? {} : { settleMs }), request: { method: 'GET', pathContains: 'api-orders' } },
        ...extra,
      },
    ],
  });
  const scriptedMet = () => scripted([
    ok(),
    ok({ evidence: { domChanged: true, risk: 'reversible' } }),
    ok({ evidence: { elapsedMs: 40 } }), // the expectation wait
  ]);

  const wf = wfs.save(definition(), { overwrite: true });
  const recorded = scriptedMet();
  assert.equal((await wfs.run(wf, { execute: recorded.execute })).ok, true);
  assert.equal(recorded.calls[2].tool, 'wait_for_state');
  assert.equal(recorded.calls[2].args.timeoutMs, 900, 'the settle the recording measured is the budget');

  // The person's own cap wins over the recorded settle.
  const capped = wfs.save(definition({ extra: { maxWaitMs: 2000 } }), { overwrite: true });
  const person = scriptedMet();
  await wfs.run(capped, { execute: person.execute });
  assert.equal(person.calls[2].args.timeoutMs, 2000);

  // A settle too short to be a check still gets room: clamped to the quiet window.
  const quick = wfs.save(definition({ settleMs: 10 }), { overwrite: true });
  const floored = scriptedMet();
  await wfs.run(quick, { execute: floored.execute });
  assert.equal(floored.calls[2].args.timeoutMs, LIMITS.SETTLE_QUIET_MS);

  // No settle recorded: the ordinary default, as before.
  const plain = wfs.save(definition({ settleMs: null }), { overwrite: true });
  const fallback = scriptedMet();
  await wfs.run(plain, { execute: fallback.execute });
  assert.equal(fallback.calls[2].args.timeoutMs, LIMITS.DEFAULT_EXPECT_TIMEOUT_MS);

  // A settle-only expectation carries no condition to wait for: it is a budget,
  // not a pause, and the step is unchanged (documented in docs/WORKFLOWS.md §4.7).
  const settleOnly = wfs.save({
    name: 'expect-settle-only',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/wait-kinds.html` } },
      { tool: 'element_click', args: { target: { name: 'Load row' } }, expect: { settleMs: 400 }, expectChange: true },
    ],
  }, { overwrite: true });
  const only = scripted([ok(), ok({ evidence: { domChanged: true, risk: 'reversible' } })]);
  const result = await wfs.run(settleOnly, { execute: only.execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(only.calls.filter((c) => c.tool === 'wait_for_state').length, 0, 'nothing to wait for, and no pause either');
  assert.equal(result.evidence.steps[1].expectationMet, undefined);
});

test('run history gives a slow step more room and flags a step that got much slower (AU-09)', async () => {
  const wf = wfs.save(form({ name: 'history-demo' }), { overwrite: true });
  const history = wfs.runHistory(wf);
  for (let n = 0; n < 5; n++) history.record(1, 4000); // the fill usually takes 4 s
  history.save();

  let t = 0;
  const seen = [];
  const execute = async (tool, args) => {
    seen.push({ tool, timeoutMs: args.timeoutMs });
    t += tool === 'field_fill' ? 20_000 : 100;
    return ok();
  };
  const fresh = wfs.runHistory(wf);
  const result = await wfs.run(wf, { params: { full_name: 'R' }, execute, now: () => t, history: fresh });
  assert.equal(seen[1].timeoutMs, 12_000, 'fill gets 3 × its usual 4 s');
  assert.equal(seen[0].timeoutMs, undefined, 'a step with no history keeps its defaults');
  assert.match(result.summary, /step 2 took 20 s \(usually 4 s\)/);
  assert.equal(result.evidence.slowSteps[0].index, 1);
  assert.equal(fresh.typicalMs(1), 20_000, 'the new duration is recorded');
});

test('the recorder learns slow navigations and waits too (AU-09)', () => {
  const rec = new wfs.Recorder({ name: 'slow-nav' });
  const page = { url: `${ORIGIN}/form.html` };
  rec.observe('browser_navigate', { url: page.url }, ok({ page, evidence: { elapsedMs: 9000 } }));
  rec.observe('wait_for_state', { text: 'Ready' }, ok({ page, evidence: { elapsedMs: 4000 } }));
  rec.observe('browser_navigate', { url: page.url }, ok({ page, evidence: { elapsedMs: 300 } }));
  const wf = wfs.normalise(rec.definition(), { name: 'slow-nav' });
  assert.equal(wf.steps[0].args.timeoutMs, 27_000);
  assert.equal(wf.steps[1].args.timeoutMs, 12_000);
  assert.equal(wf.steps[2].args.timeoutMs, undefined);
});

// ─── Pacing and step-group recovery (D-34) ───────────────────────────────────

const paced = (over = {}) => ({
  name: 'paced',
  origins: [ORIGIN],
  pace: { waitBeforeMs: 1500 },
  steps: [
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/slow-api.html` }, waitBeforeMs: 0 },
    { tool: 'element_click', args: { target: { name: 'Select an Account' } }, waitBeforeMs: 3000 },
    {
      tool: 'wait_for_state',
      args: { text: 'Records per page' },
      retry: { from: 1, attempts: 2, backoffMs: [1000, 2500], before: [{ tool: 'browser_press_key', args: { key: 'Escape' } }] },
    },
  ],
  ...over,
});

test('per-step pacing and retry are validated, stored as given, and shown by the workflow', () => {
  const wf = wfs.normalise(paced(), { name: 'paced' });
  assert.deepEqual(wf.pace, { waitBeforeMs: 1500 });
  assert.equal(wf.steps[0].waitBeforeMs, 0, 'an explicit 0 overrides the workflow default');
  assert.equal(wf.steps[1].waitBeforeMs, 3000);
  assert.deepEqual(wf.steps[2].retry, {
    from: 1, attempts: 2, backoffMs: [1000, 2500], before: [{ tool: 'browser_press_key', args: { key: 'Escape' } }],
  });
  assert.deepEqual(wfs.summaryOf(wf).pace, { waitBeforeMs: 1500 }, 'workflow_list shows the pace');
});

test('pacing and retry are bounded and refuse unknown keys', () => {
  const at = (step, extra = {}) => () => wfs.normalise({
    name: 'bad', origins: [ORIGIN], ...extra, steps: [{ tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } }, step],
  }, { name: 'bad' });
  const cases = [
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, waitBeforeMs: 30001 }), /step 2\.waitBeforeMs must be an integer from 0 to 30000/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, waitBeforeMs: -1 }), /must be an integer from 0 to 30000/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, waitBeforeMs: 1.5 }), /must be an integer/],
    [() => wfs.normalise({ ...paced(), name: 'bad', pace: { waitBeforeMs: 30001 } }, { name: 'bad' }), /pace\.waitBeforeMs/],
    [() => wfs.normalise({ ...paced(), name: 'bad', pace: { settleMs: 10 } }, { name: 'bad' }), /pace\.settleMs is not a known pace field/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 2, attempts: 2 } }), /retry\.from must be a step index from 0 to 1/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 0 } }), /retry\.attempts/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 4 } }), /retry\.attempts/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, backoffMs: [] } }), /backoffMs/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, backoffMs: [1, 2, 3, 4] } }), /backoffMs/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, backoffMs: ['time'] } }), /backoffMs entries/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, before: [{ tool: 'element_click', args: { target: { ref: 'e1' } } }] } }), /refs only live/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, before: [{ tool: 'page_inspect', args: {} }] } }), /cannot be a workflow step/],
    [at({ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, sneaky: true } }), /retry\.sneaky is not a known retry field/],
  ];
  for (const [fn, pattern] of cases) assert.throws(fn, (err) => err instanceof wfs.WorkflowError && pattern.test(err.message), String(pattern));

  // Prototype keys never pass as a known step or retry field.
  for (const raw of ['{"tool":"browser_scroll","args":{"direction":"down"},"__proto__":{"polluted":true}}']) {
    assert.throws(at(JSON.parse(raw)), /not a known step field/, raw);
  }
  assert.throws(() => wfs.normalise(JSON.parse(
    '{"name":"bad","origins":["http://127.0.0.1:8788"],"steps":[{"tool":"browser_scroll","args":{"direction":"down"},"retry":{"from":0,"attempts":1,"__proto__":{"x":1}}}]}',
  ), { name: 'bad' }), /not a known retry field/);
});

test('a configured waitBefore runs before the step, and counts toward the run limit', async () => {
  const wf = wfs.normalise({
    name: 'wait', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/index.html` } },
      { tool: 'wait_for_state', args: { text: 'Ready' }, waitBeforeMs: 120 },
    ],
  }, { name: 'wait' });
  const seen = [];
  const started = Date.now();
  const result = await wfs.run(wf, {
    execute: async (tool, args) => { seen.push({ tool, at: Date.now() - started }); return ok({ evidence: { elapsedMs: 1 } }); },
    onStep: ({ waitBeforeMs }) => seen.push({ pace: waitBeforeMs }),
  });
  assert.equal(result.ok, true, result.summary);
  assert.ok(seen.find((s) => s.pace === 120), 'the pacing was announced');
  const waitCall = seen.find((s) => s.tool === 'wait_for_state');
  assert.ok(waitCall.at >= 110, `the step ran after the configured pause (${waitCall.at} ms)`);

  const limited = await wfs.run(wf, { execute: async () => ok(), deadlineMs: 20 });
  assert.equal(limited.error.code, 'TIMEOUT');
  assert.match(limited.summary, /before step 2/);
});

test('a site error page is recovered by going back to the last navigation, and the record says so', async () => {
  const wf = wfs.normalise(paced({
    pace: undefined,
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/slow-api.html` } },
      { tool: 'wait_for_state', args: { text: 'Account' } },
      { tool: 'wait_for_state', args: { text: 'Records per page' } },
    ],
  }), { name: 'paced' });
  const { calls, execute } = scripted([
    ok(), ok({ evidence: { domChanged: true } }), fail('SITE_ERROR'),
    ok(), ok({ evidence: { domChanged: true } }), ok(),
  ]);
  const result = await wfs.run(wf, { execute, groupRetryDelaysMs: [0, 0] });
  assert.equal(result.ok, true, result.summary);
  assert.match(result.summary, /Recovered 1 time/);
  assert.deepEqual(result.evidence.recoveries, [{ at: 2, code: 'SITE_ERROR', from: 0, attempt: 1, cause: 'site_error' }]);
  const restarted = result.evidence.steps.find((s) => s.index === 0 && s.recovered);
  assert.deepEqual(restarted.recovered, { from: 0, attempt: 1, cause: 'site_error' });
  assert.equal(calls.length, 6, 'the navigation, the first wait and the wait ran again');
  assert.equal(result.evidence.completedSteps, 3, 'steps count once however often they were replayed');
});

test('default and configured recovery never repeat an earlier click', async () => {
  for (const retry of [undefined, { from: 1, attempts: 1, backoffMs: [0] }]) {
    for (const requestsStarted of [1, 0, undefined]) {
      const wf = wfs.normalise({
        name: 'group', origins: [ORIGIN],
        steps: [
          { tool: 'browser_navigate', args: { url: ORIGIN } },
          { tool: 'element_click', args: { target: { name: 'Open' } } },
          { tool: 'wait_for_state', args: { text: 'Ready' }, ...(retry ? { retry } : {}) },
        ],
      }, { name: 'group' });
      const { calls, execute } = scripted([
        ok(), ok({ evidence: { domChanged: true, risk: 'reversible', requestsStarted } }), fail('TARGET_NOT_FOUND'),
      ]);
      const result = await wfs.run(wf, { execute, groupRetryDelaysMs: [0] });
      assert.equal(result.retrySkipped.from, 1);
      assert.equal(calls.length, 3);
    }
  }
});

test('a recovery never repeats a step that needed approval, a sensitive fill, or a click that may have submitted', async () => {
  const approved = wfs.normalise({
    name: 'approved', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      { tool: 'element_click', args: { target: { name: 'Submit Registration' } } },
      { tool: 'wait_for_state', args: { text: 'Never appears' } },
    ],
  }, { name: 'approved' });
  const first = scripted([ok(), ok({ evidence: { navigated: true, risk: 'external_side_effect' } }), fail('TARGET_NOT_FOUND')]);
  const stopped = await wfs.run(approved, { execute: first.execute, groupRetryDelaysMs: [0, 0] });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.error.code, 'TARGET_NOT_FOUND');
  assert.deepEqual(stopped.retrySkipped, { from: 1, reason: "step 2 (element_click) needed the user's approval" });
  assert.match(stopped.summary, /Not retried:/);
  assert.equal(first.calls.length, 3, 'nothing was repeated');
  assert.equal(stopped.evidence.recoveries, undefined);

  const sensitive = wfs.normalise({
    name: 'sensitive', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      { tool: 'wait_for_state', args: { text: 'Open' } },
      { tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } },
      { tool: 'wait_for_state', args: { text: 'Never appears' }, retry: { from: 1, attempts: 1 } },
    ],
    params: { pw: { description: 'Password' } },
  }, { name: 'sensitive' });
  const second = scripted([
    ok(), ok({ evidence: { domChanged: true } }), ok(), fail('TARGET_NOT_FOUND'),
  ]);
  const refused = await wfs.run(sensitive, { params: { pw: 'x' }, execute: second.execute, groupRetryDelaysMs: [0, 0] });
  assert.equal(refused.ok, false);
  assert.match(refused.retrySkipped.reason, /sensitive field/);
  assert.equal(second.calls.length, 4);
});

test('a configured retry repeats exactly its range, after its cleanup steps, at most its attempts', async () => {
  const wf = wfs.normalise({
    name: 'configured', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/index.html` } },
      { tool: 'wait_for_state', args: { text: 'Open' } },
      {
        tool: 'wait_for_state',
        args: { text: 'Ready' },
        retry: {
          from: 1, attempts: 2, backoffMs: [0],
          before: [{ tool: 'wait_for_state', args: { text: 'Ready for retry' } }],
        },
      },
    ],
  }, { name: 'configured' });
  const { calls, execute } = scripted([
    ok(), ok({ evidence: { domChanged: true } }), fail('TARGET_NOT_FOUND'),
    ok(), ok({ evidence: { domChanged: true } }), ok(),
  ]);
  const result = await wfs.run(wf, { execute });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls[3].args.text, 'Ready for retry', 'cleanup runs before the retry');
  assert.equal(calls[3].opts.index, 1, 'cleanup acts at the step it is preparing');
  assert.deepEqual(result.evidence.recoveries, [{ at: 2, code: 'TARGET_NOT_FOUND', from: 1, attempt: 1, cause: 'page_changed' }]);

  const always = scripted([
    ok(), ok({ evidence: { domChanged: true } }), fail('TARGET_NOT_FOUND'),
    ok(), ok({ evidence: { domChanged: true } }), fail('TARGET_NOT_FOUND'),
    ok(), ok({ evidence: { domChanged: true } }), fail('TARGET_NOT_FOUND'),
  ]);
  const exhausted = await wfs.run(wf, { execute: always.execute });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.error.code, 'TARGET_NOT_FOUND');
  assert.equal(exhausted.evidence.recoveries.length, 2, 'attempts: 2 means two retries');
  assert.equal(always.calls.length, 9);
});

test('recovery stops on cleanup refusal or cancellation and never repeats a cleanup press', async () => {
  const wf = wfs.normalise({
    name: 'cleanup', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: ORIGIN } },
      { tool: 'wait_for_state', args: { text: 'Ready' }, retry: {
        from: 1, attempts: 2, backoffMs: [0], before: [{ tool: 'element_click', args: { target: { name: 'Close' } } }],
      } },
    ],
  }, { name: 'cleanup' });
  for (const code of ['USER_DENIED', 'CANCELLED', null]) {
    const cleanup = code ? fail(code) : ok({ evidence: { risk: 'reversible', requestsStarted: 1 } });
    const { calls, execute } = scripted([ok(), fail('TARGET_NOT_FOUND'), cleanup, fail('TARGET_NOT_FOUND')]);
    const result = await wfs.run(wf, { execute, retryDelaysMs: [] });
    assert.equal(result.error.code, code ?? 'TARGET_NOT_FOUND');
    assert.equal(calls.length, code ? 3 : 4);
    assert.equal(calls.filter(c => c.tool === 'element_click').length, 1);
  }
});

test('the workflow list is cached per file, re-read when a file is edited, and forgets a deleted one (AU-22)', () => {
  const wf = wfs.save(form({ name: 'cache-demo' }), { overwrite: true });
  const file = path.join(wfs.workflowsDir(), 'cache-demo.json');
  assert.equal(wfs.list().find((w) => w.name === 'cache-demo').description, wf.description);
  const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
  edited.description = 'Edited by hand';
  fs.writeFileSync(file, JSON.stringify(edited, null, 2));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.equal(wfs.list().find((w) => w.name === 'cache-demo').description, 'Edited by hand');
  wfs.remove('cache-demo');
  assert.equal(wfs.list().some((w) => w.name === 'cache-demo'), false);
});

// ─── Optional steps and failure evidence (NEXT_RELEASE_SCOPE P0-4) ───────────

const optional = (steps) => wfs.normalise({ name: 'optional', origins: [ORIGIN], steps }, { name: 'optional' });

test('onFail "skip" is only for clicks, keys, scrolls and waits, and never with a retry', () => {
  const nav = { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } };
  const wf = optional([nav, { tool: 'element_click', args: { target: { name: 'Dismiss' } }, onFail: 'skip' }]);
  assert.equal(wf.steps[1].onFail, 'skip');
  assert.equal(optional([nav, { tool: 'wait_for_state', args: { text: 'Saved' }, onFail: 'stop' }]).steps[1].onFail, undefined,
    '"stop" is the default and is not stored');
  for (const [step, reason] of [
    [{ tool: 'field_fill', args: { target: { label: 'Name' }, value: 'x' }, onFail: 'skip' }, /cannot be skipped/],
    [{ tool: 'select_option', args: { target: { label: 'Plan' }, option: { label: 'Team' } }, onFail: 'skip' }, /cannot be skipped/],
    [{ tool: 'browser_navigate', args: { url: `${ORIGIN}/b.html` }, onFail: 'skip' }, /cannot be skipped/],
    [{ tool: 'element_click', args: { target: { name: 'Dismiss' } }, onFail: 'later' }, /must be "stop" or "skip"/],
    [{ tool: 'element_click', args: { target: { name: 'Dismiss' } }, onFail: 'skip', retry: { from: 0, attempts: 1 } }, /cannot also retry/],
  ]) {
    assert.throws(() => optional([nav, step]), reason);
  }
});

test('an optional step that is missing or late is skipped and the run goes on; the result says which', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { name: 'Accept cookies' } }, onFail: 'skip' },
    { tool: 'wait_for_state', args: { text: 'Welcome' }, onFail: 'skip' },
    { tool: 'element_click', args: { target: { name: 'Open' } } },
  ]);
  const { calls, execute } = scripted([ok(), fail('TARGET_NOT_FOUND'), fail('TIMEOUT'), ok()]);
  const result = await wfs.run(wf, { execute, retryDelaysMs: [0, 0] });
  assert.equal(result.ok, true, result.summary);
  assert.equal(calls.length, 4, 'an optional wait is not retried before it is skipped');
  assert.deepEqual(result.evidence.skipped, [
    { index: 1, tool: 'element_click', code: 'TARGET_NOT_FOUND' },
    { index: 2, tool: 'wait_for_state', code: 'TIMEOUT' },
  ]);
  assert.match(result.summary, /2 optional step\(s\) skipped \(step 2, step 3\)/);
  assert.equal(result.evidence.completedSteps, 2);
});

test('an optional step still stops the run for an approval, a person\'s step, a policy refusal, ambiguity or a site error', async () => {
  for (const code of ['USER_CONFIRMATION_REQUIRED', 'USER_ACTION_REQUIRED', 'POLICY_BLOCKED', 'TARGET_AMBIGUOUS', 'SITE_ERROR']) {
    const wf = optional([
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
      { tool: 'element_click', args: { target: { name: 'Maybe' } }, onFail: 'skip' },
      { tool: 'element_click', args: { target: { name: 'Next' } } },
    ]);
    const { execute } = scripted([ok(), fail(code), ok(), ok(), ok(), ok()]);
    const result = await wfs.run(wf, { execute, groupRetryDelaysMs: [] });
    assert.equal(result.ok, false, code);
    assert.equal(result.error.code, code);
    assert.equal(result.evidence.stoppedAt, 1, code);
  }
  // A click that turned out to be consequential is never skipped past, whatever the code.
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { name: 'Maybe' } }, onFail: 'skip' },
  ]);
  const { execute } = scripted([ok(), fail('TARGET_NOT_INTERACTABLE', { evidence: { risk: 'destructive' } })]);
  assert.equal((await wfs.run(wf, { execute })).ok, false);
});

test('a step that finally fails leaves a screenshot path and the site error status in its record', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { name: 'Open' } } },
  ]);
  const captured = [];
  const capture = async (index) => { captured.push(index); return `/shots/${index}.jpeg`; };
  const { execute } = scripted([ok(), fail('SITE_ERROR', { evidence: { likelyCause: 'site_error', siteError: { status: 500, text: 'Error 500' } } })]);
  const result = await wfs.run(wf, { execute, capture, groupRetryDelaysMs: [] });
  assert.equal(result.ok, false);
  const failed = result.evidence.steps.at(-1);
  assert.equal(failed.screenshot, '/shots/1.jpeg');
  assert.equal(failed.siteErrorStatus, 500);
  assert.equal(JSON.stringify(result).includes('Error 500'), false, 'the error page\'s own text is not kept');
  assert.deepEqual(captured, [1]);

  // No screenshot for a person's step or an approval, and a failing capture never fails the run differently.
  captured.length = 0;
  const approval = scripted([ok(), fail('USER_CONFIRMATION_REQUIRED', { approvalId: 'a1' })]);
  await wfs.run(wf, { execute: approval.execute, capture });
  assert.deepEqual(captured, []);
  const broken = scripted([ok(), fail('TARGET_NOT_FOUND')]);
  const r = await wfs.run(wf, { execute: broken.execute, capture: async () => { throw new Error('no tab'); }, groupRetryDelaysMs: [] });
  assert.equal(r.error.code, 'TARGET_NOT_FOUND');
  assert.equal(r.evidence.steps.at(-1).screenshot, undefined);
});

test('a missing outcome cannot reopen an already used account switcher', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { name: 'Select an Account' } } },
    { tool: 'wait_for_state', args: { text: 'Records per page' } },
    { tool: 'field_fill', args: { target: { name: 'Search...' }, value: '{{account}}' } },
    { tool: 'element_click', args: { target: { text: '{{account}}' } } },
    { tool: 'element_click', args: { target: { name: 'Change Account' } } },
    { tool: 'wait_for_state', args: { urlContains: '/{{account}}' } },
  ]);
  const changed = () => ok({ evidence: { domChanged: true } });
  const { calls, execute } = scripted([ok(), changed(), ok(), ok(), changed(), changed(), fail('TIMEOUT')]);
  const result = await wfs.run(wf, { execute, params: { account: 'AA-1' }, retryDelaysMs: [], groupRetryDelaysMs: [0, 0] });
  assert.equal(result.retrySkipped.from, 5);
  assert.equal(calls.length, 7);
});

test('a replay that stops before the step that first failed names that step in the run and the batch report', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_hover', args: { target: { name: 'Open' } } },
    { tool: 'element_hover', args: { target: { name: 'Change' } } },
    { tool: 'wait_for_state', args: { urlContains: '/done' }, retry: { from: 1, attempts: 1 } },
  ]);
  const changed = () => ok({ evidence: { domChanged: true } });
  const { execute } = scripted([ok(), changed(), changed(), fail('TIMEOUT'), fail('TARGET_NOT_FOUND')]);
  const result = await wfs.run(wf, { execute, retryDelaysMs: [], groupRetryDelaysMs: [0, 0] });
  assert.equal(result.ok, false);
  assert.match(result.summary, /while retrying after step 4 failed with TIMEOUT/);

  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-replay-report-'));
  try {
    const pro = require('../bridge-server/workflow-archive.js').createArchive({ configDir: () => configDir, workflows: wfs });
    const batch = await pro.runBulk({ wf, labels: ['private-example'], paramSets: [{}], runOnce: async () => result });
    assert.equal(batch.evidence.runs[0].label, 'private-example');
    const persisted = pro.report(batch.evidence.report);
    assert.equal(persisted.runs[0].name, '#1');
    assert.equal(JSON.stringify(persisted).includes('private-example'), false);
    const [set] = batch.evidence.runs;
    assert.equal(set.failedStep.number, 4, 'the step that first failed');
    assert.equal(set.failedStep.code, 'TIMEOUT');
    assert.deepEqual(set.failedStep.replayStoppedAt, { number: 2, tool: 'element_hover', code: 'TARGET_NOT_FOUND' });
    assert.match(set.problem, /^step 4 \(wait_for_state .*\) TIMEOUT.*; the retry stopped at step 2 \(TARGET_NOT_FOUND\)$/);
  } finally {
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('a step record keeps the placeholder, not the value the page repeated in its error', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { text: '{{account}}' } } },
  ]);
  const { execute } = scripted([ok(), fail('TARGET_NOT_FOUND', { summary: 'No element matches text="AA-10003". (waited 4959 ms)' })]);
  const result = await wfs.run(wf, { execute, params: { account: 'AA-10003' }, groupRetryDelaysMs: [] });
  assert.equal(result.ok, false);
  const failed = result.evidence.steps.at(-1);
  assert.equal(failed.error.message, 'No element matches text="{{account}}". (waited 4959 ms)');
  assert.equal(JSON.stringify(result.evidence.steps).includes('AA-10003'), false);
});

test('SEC-M3: the run result (stored as last run) keeps the placeholder too, in the summary, the error and the next action', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { text: '{{account}}' } } },
  ]);
  const miss = scripted([ok(), fail('TARGET_NOT_FOUND', { summary: 'No element matches text="AA-10003". (waited 4959 ms)', nextAction: 'Try text="AA-10003" again.' })]);
  const result = await wfs.run(wf, { execute: miss.execute, params: { account: 'AA-10003' }, groupRetryDelaysMs: [] });
  assert.equal(result.ok, false);
  assert.match(result.summary, /did not complete: No element matches text="\{\{account\}\}"\./);
  for (const text of [result.summary, result.error.message, result.nextAction ?? '']) assert.equal(text.includes('AA-10003'), false, text);
  assert.match(result.summary, /^Step 2 of 2/, 'only the quoted page text is masked, not the step numbers');

  const ask = scripted([ok(), fail('USER_CONFIRMATION_REQUIRED', { summary: 'Click "AA-10003"?', approvalId: 'ap-1' })]);
  const asked = await wfs.run(wf, { execute: ask.execute, params: { account: 'AA-10003' }, groupRetryDelaysMs: [] });
  assert.equal(JSON.stringify(asked).includes('AA-10003'), false, 'the approval prompt names the placeholder');
  assert.match(asked.nextAction, /approve "Click "\{\{account\}\}"\?"/);
});

test('SEC-M4: a parameter that fills a sensitive field cannot carry a default, and a template URL is described without user:password@', () => {
  const def = (extra) => ({
    name: 'pw', origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/login.html` } },
      { tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{who}}' } },
    ],
    ...extra,
  });
  assert.throws(() => wfs.normalise(def({ params: { pw: { default: 'hunter2' } } }), { name: 'pw' }),
    (err) => err.code === 'INVALID_ARGUMENT' && /"pw".*sensitive field.*default/.test(err.message));
  // A default is fine for an ordinary field, and a sensitive parameter without one is fine.
  const ok = wfs.normalise(def({ params: { pw: { description: 'asked every run' }, who: { default: 'Robin' } } }), { name: 'pw' });
  assert.equal(ok.params.who.default, 'Robin');
  assert.equal(ok.params.pw.default, undefined);
  // An empty default stores no value (the side panel's own sensitive-field workflow uses one to make the field optional).
  assert.doesNotThrow(() => wfs.normalise(def({ params: { pw: { default: '' } } }), { name: 'pw' }));

  // The same fill in a retry's cleanup steps is refused too (it used to slip through and keep the default).
  const viaRetry = def({
    params: { pw: { default: 'hunter2' } },
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/login.html` } },
      { tool: 'element_click', args: { target: { label: 'Sign in' } },
        retry: { from: 0, attempts: 2, before: [{ tool: 'field_fill', args: { target: { label: 'Password' }, value: '{{pw}}' } }] } },
    ],
  });
  assert.throws(() => wfs.normalise(viaRetry, { name: 'pw' }), (err) => err.code === 'INVALID_ARGUMENT' && /"pw".*sensitive field/.test(err.message));

  assert.equal(wfs.describeTarget('browser_navigate', { url: 'https://{{user}}:{{pw}}@shop.example/{{id}}?x=1' }), 'https://shop.example/{{id}}');
  assert.equal(wfs.describeTarget('browser_navigate', { url: 'https://admin:hunter2@shop.example/{{id}}' }), 'https://shop.example/{{id}}');
});

test('SEC-M7: a step whose args nest absurdly deep is refused instead of exhausting the stack', () => {
  let deep = { name: 'x' };
  for (let i = 0; i < 50_000; i++) deep = { within: deep };
  const def = { name: 'deep', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: deep } }] };
  assert.throws(() => wfs.normalise(def, { name: 'deep' }), (err) => err.code === 'INVALID_ARGUMENT' && /nested more than \d+ levels/.test(err.message));
  // Real steps are far shallower than the bound.
  const real = wfs.normalise({ name: 'real', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { role: 'button', name: 'Save', within: 'Form' }, expect: { target: { name: 'Done' } } } }] }, { name: 'real' });
  assert.equal(real.steps.length, 1);
});

test('a dropped bridge connection is retried for safe steps only, never for a click', async () => {
  const wf = optional([
    { tool: 'browser_navigate', args: { url: `${ORIGIN}/a.html` } },
    { tool: 'element_click', args: { target: { name: 'Open' } } },
  ]);
  const safe = scripted([fail('BRIDGE_DISCONNECTED'), ok(), ok()]);
  assert.equal((await wfs.run(wf, { execute: safe.execute, retryDelaysMs: [0, 0] })).ok, true);
  assert.equal(safe.calls.length, 3, 'the navigation was sent again');
  const click = scripted([ok(), fail('BRIDGE_DISCONNECTED'), ok()]);
  const result = await wfs.run(wf, { execute: click.execute, retryDelaysMs: [0, 0], groupRetryDelaysMs: [] });
  assert.equal(result.error.code, 'BRIDGE_DISCONNECTED');
  assert.equal(click.calls.length, 2, 'a click that may have reached the page is not sent twice');
});

test('individual run reports retain structured diagnostics without live details', () => {
  const { createArchive } = require('../bridge-server/workflow-archive.js');
  const configDir = fs.mkdtempSync(path.join(sandbox, 'private-report-'));
  const archive = createArchive({ configDir: () => configDir, workflows: wfs });
  const marker = 'private-fixture';
  const step = {
    index: 0, tool: 'field_fill', ok: false, code: 'TARGET_NOT_FOUND', ms: 120,
    target: marker, error: { message: marker }, screenshot: marker, summary: marker,
    blocker: { by: 'target_not_ready', attempt: 1, details: marker }, likelyCause: 'not_on_page',
  };
  const report = archive.recordRun({
    wf: { name: 'redaction', version: 1, steps: [{}] }, params: { city: marker },
    startedAt: new Date().toISOString(), result: { ok: false, evidence: { steps: [step] } },
  });
  const raw = fs.readFileSync(archive.reportPath(report.id), 'utf8');
  assert.equal(raw.includes(marker), false);
  assert.deepEqual(JSON.parse(raw).steps[0], {
    index: 0, tool: 'field_fill', ok: false, code: 'TARGET_NOT_FOUND', ms: 120,
    blocker: { by: 'target_not_ready', attempt: 1 }, likelyCause: 'not_on_page',
  });
  assert.equal(step.error.message, marker, 'the live result is unchanged');
});

test('the report limit spans runs and batches and leaves non-JSON files alone', async () => {
  const { createArchive } = require('../bridge-server/workflow-archive.js');
  const home = fs.mkdtempSync(path.join(sandbox, 'report-limit-'));
  const dir = path.join(home, 'runs');
  fs.mkdirSync(dir);
  for (let i = 0; i < 500; i++) {
    const stamp = new Date(i * 1000).toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(dir, stamp + (i % 2 ? '-run.json' : '-batch.json')), '{}');
  }
  fs.writeFileSync(path.join(dir, '0-note.txt'), 'keep');
  const archive = createArchive({ configDir: () => home, workflows: wfs });
  const report = archive.recordRun({
    wf: { name: 'test', version: 1, steps: [] }, result: { ok: true },
    startedAt: new Date().toISOString(),
  });
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.json')).length, 500);
  assert.equal(fs.existsSync(path.join(dir, '1970-01-01T00-00-00-000Z-batch.json')), false);
  assert.equal(fs.readFileSync(path.join(dir, '0-note.txt'), 'utf8'), 'keep');
  assert.equal(archive.report(report.id).ok, true);
  const batch = await archive.runBulk({
    wf: { name: 'test', version: 1, steps: [] }, paramSets: [{}],
    runOnce: async () => ok({ evidence: { steps: [], completedSteps: 0 } }),
  });
  assert.equal(archive.report(batch.evidence.report).kind, 'batch');
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.json')).length, 500);
  assert.equal(fs.existsSync(path.join(dir, '1970-01-01T00-00-01-000Z-run.json')), false);
  assert.equal(fs.readFileSync(path.join(dir, '0-note.txt'), 'utf8'), 'keep');
});
