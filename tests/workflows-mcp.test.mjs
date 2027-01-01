/**
 * Workflows  through the real MCP server
 * (docs/WORKFLOWS.md). A scripted extension stands in for Chrome;
 * tests/e2e/workflows.e2e.mjs repeats the important paths in real Chromium.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const root = path.join(import.meta.dirname, '..');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-workflows-mcp-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const ORIGIN = 'http://127.0.0.1:8788';

/** A small scripted site: a form whose submit needs approval. */
function fakeSite(msg, reply) {
  const p = msg.params || {};
  const page = (url) => ({ pageState: { url, title: 'Fixture' } });
  switch (msg.action) {
    case 'navigate':
      return reply({ success: true, data: { summary: 'Loaded', evidence: { finalUrl: p.url } }, ...page(p.url) });
    case 'fill':
      if (p.value === 'FAIL-ME') {
        return reply({
          success: false, code: 'TARGET_NOT_FOUND', error: 'No textbox labelled "Full name" (waited 5000 ms).',
          data: { state: 'failed', summary: 'No textbox labelled "Full name" (waited 5000 ms).', evidence: { likelyCause: 'not_on_page' } },
          ...page(`${ORIGIN}/form.html`),
        });
      }
      return reply({
        success: true,
        data: { summary: 'Filled', evidence: { verified: true, length: String(p.value).length }, ref: 'e2', element: { role: 'textbox', name: p.target.label ?? 'Field' } },
        ...page(`${ORIGIN}/form.html`),
      });
    case 'click':
      if (p.target?.name === 'Submit Registration' && p.approvalId !== 'appr-ok') {
        return reply({
          success: false, code: 'USER_CONFIRMATION_REQUIRED', error: 'Approve the click on button "Submit Registration"',
          data: { state: 'needs_user', summary: 'Approve the click on button "Submit Registration"', approvalId: 'appr-ok' },
        });
      }
      return reply({
        success: true,
        data: { summary: 'Clicked', evidence: { navigated: true, urlChanged: true }, ref: 'e3', element: { role: 'button', name: p.target?.name ?? 'x' } },
        ...page(`${ORIGIN}/submit-result.html`),
      });
    case 'wait_for':
      return undefined; // never answers: used to test cancellation
    default:
      return reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} } });
  }
}

async function stack() {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  return startStdioStack({
    sandbox,
    home,
    onAction: fakeSite,
  });
}

const actions = (s) => s.received.filter((m) => m.type === 'action');

async function recordRegister(s, name = 'register') {
  assert.equal((await s.call('workflow_record', { action: 'start', name })).envelope.ok, true);
  await s.call('browser_navigate', { url: `${ORIGIN}/form.html` });
  await s.call('field_fill', { target: { label: 'Full name' }, value: 'Robin Typed' });
  const ask = await s.call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(ask.envelope.error.code, 'USER_CONFIRMATION_REQUIRED');
  await s.call('element_click', { target: { name: 'Submit Registration' }, approvalId: 'appr-ok' });
  return s.call('workflow_record', { action: 'stop' });
}

// ─── Free core ───────────────────────────────────────────────────────────────

test('record → save → replay: values become parameters, approvals are asked again, steps stay on the recorded origin', async (t) => {
  const s = await stack();
  t.after(() => s.stop());

  const saved = (await recordRegister(s)).envelope;
  assert.equal(saved.ok, true, saved.summary);
  assert.deepEqual(saved.workflow.params, ['full_name']);
  assert.equal(saved.workflow.steps, 3, 'the refused click is not a step');
  const file = fs.readFileSync(path.join(s.home, 'workflows', 'register.json'), 'utf8');
  assert.equal(file.includes('Robin Typed'), false, 'the typed value is not stored');
  assert.equal(file.includes('appr-ok'), false, 'the approval is not stored');

  const before = actions(s).length;
  const first = (await s.call('workflow_run', { name: 'register', params: { full_name: 'Zed Replay' } })).envelope;
  assert.equal(first.ok, false);
  assert.equal(first.state, 'needs_user');
  assert.equal(first.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(first.evidence.stoppedAt, 2);
  assert.match(first.nextAction, /startAt: 2, approvalId: "appr-ok"/);

  const done = (await s.call('workflow_run', { name: 'register', params: { full_name: 'Zed Replay' }, startAt: 2, approvalId: 'appr-ok' })).envelope;
  assert.equal(done.ok, true, done.summary);

  const sent = actions(s).slice(before);
  assert.equal(sent.find((m) => m.action === 'fill').params.value, 'Zed Replay');
  for (const m of sent) assert.deepEqual(m.params.allowedOrigins, [ORIGIN], `${m.action} is confined to the workflow origin`);
  assert.equal(s.stderr().includes('Zed Replay'), false, 'parameter values never reach the log');
  assert.equal(JSON.stringify(done).includes('Zed Replay'), false, 'or the result');

  // The session log records every call and replayed step, with no typed values.
  const logDir = path.join(s.home, 'logs');
  const logText = fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
  const entries = logText.trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(entries.some((e) => e.kind === 'tool' && e.tool === 'workflow_record'));
  assert.ok(entries.some((e) => e.kind === 'workflow_step' && e.workflow === 'register' && e.tool === 'field_fill' && e.args.valueLength === 10));
  assert.ok(entries.some((e) => e.code === 'USER_CONFIRMATION_REQUIRED'), 'failures are logged with their code');
  for (const secret of ['Zed Replay', 'Robin Typed', 'appr-ok']) assert.equal(logText.includes(secret), false, `${secret} is not logged`);
});

test('workflow_list, workflow_get and workflow_delete', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await recordRegister(s);
  const listed = (await s.call('workflow_list')).envelope;
  assert.deepEqual(listed.workflows.map((w) => w.name), ['register']);
  const got = (await s.call('workflow_get', { name: 'register' })).envelope;
  assert.equal(got.workflow.steps[2].args.expect.urlContains, '/submit-result.html');
  assert.equal((await s.call('workflow_delete', { name: 'register' })).envelope.ok, true);
  assert.equal((await s.call('workflow_get', { name: 'register' })).envelope.error.code, 'WORKFLOW_NOT_FOUND');
  assert.equal((await s.call('workflow_run', { name: '../../etc' })).envelope.error.code, 'INVALID_ARGUMENT');
});

test('BrowserZap saves more than 10 workflows, and saving a new version still works', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  const def = (name) => ({ name, steps: [{ tool: 'browser_navigate', args: { url: `${ORIGIN}/${name}.html` } }] });
  for (let i = 1; i <= 12; i++) assert.equal((await s.call('workflow_save', def(`w${i}`))).envelope.ok, true, `workflow ${i}`);
  assert.equal((await s.call('workflow_save', { ...def('w1'), overwrite: true })).envelope.ok, true);
  const status = (await s.call('browser_status')).envelope;
});

test('a running workflow can be cancelled: no response, and the session keeps working', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await s.call('workflow_save', {
    name: 'waits',
    origins: [ORIGIN],
    steps: [{ tool: 'wait_for_state', args: { text: 'never', timeoutMs: 20000 } }],
  });
  const seen = [];
  const id = s.send('tools/call', { name: 'workflow_run', arguments: { name: 'waits' } });
  s.pending.set(id, (m) => seen.push(m));
  // Cancel once the run's step is in flight (the extension was asked), and wait for the cancel to reach it.
  for (let i = 0; i < 200 && !s.received.some((m) => m.type === 'action'); i++) await new Promise((r) => setTimeout(r, 10));
  s.send('notifications/cancelled', { requestId: id }, undefined);
  for (let i = 0; i < 200 && !s.received.some((m) => m.type === 'cancel'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(s.received.some((m) => m.type === 'cancel'), 'the step in flight was cancelled in the extension');
  const next = (await s.call('workflow_list')).envelope;
  assert.equal(next.ok, true);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(seen, [], 'a cancelled run gets no response');
});

test('invalid workflow definitions and parameters are refused before anything runs', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  const bad = (await s.call('workflow_save', { name: 'x', origins: [ORIGIN], steps: [{ tool: 'element_click', args: { target: { ref: 'e1' } } }] })).envelope;
  assert.equal(bad.error.code, 'INVALID_ARGUMENT');
  assert.match(bad.summary, /refs only live/);
  await recordRegister(s);
  const before = actions(s).length;
  const missing = (await s.call('workflow_run', { name: 'register' })).envelope;
  assert.match(missing.summary, /Missing parameter\(s\).*full_name/);
  const tooLong = (await s.call('workflow_run', { name: 'register', params: { full_name: 'x'.repeat(10001) } })).envelope;
  assert.equal(tooLong.error.code, 'INVALID_ARGUMENT');
  assert.equal(actions(s).length, before);
  const twice = (await s.call('workflow_record', { action: 'start', name: 'register' })).envelope;
  assert.match(twice.summary, /already exists/);
});

// ─── Pro ─────────────────────────────────────────────────────────────────────

test('every saved version is kept, can be run and can be restored', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await recordRegister(s);
  await s.call('workflow_save', {
    name: 'register', overwrite: true, steps: [{ tool: 'browser_navigate', args: { url: `${ORIGIN}/v2.html` } }],
  });
  const history = (await s.call('workflow_history', { name: 'register' })).envelope;
  assert.deepEqual(history.versions.map((v) => [v.version, v.steps]), [[1, 3], [2, 1]]);

  const before = actions(s).length;
  const v1 = (await s.call('workflow_run', { name: 'register', version: 1, params: { full_name: 'Old Version' } })).envelope;
  assert.equal(v1.evidence.version, 1);
  assert.equal(actions(s).slice(before)[0].params.url, `${ORIGIN}/form.html`, 'the old version ran');

  const restored = (await s.call('workflow_history', { name: 'register', restoreVersion: 1 })).envelope;
  assert.equal(restored.workflow.version, 3);
  assert.equal(restored.workflow.steps, 3);
  assert.equal((await s.call('workflow_delete', { name: 'register' })).envelope.summary.includes('restored'), true);
  assert.equal((await s.call('workflow_history', { name: 'register' })).envelope.versions.length, 3, 'history survives deletion');
  const recovered = (await s.call('workflow_history', { name: 'register', restoreVersion: 2 })).envelope;
  assert.equal(recovered.workflow.version, 4);
  const retained = (await s.call('workflow_history', { name: 'register' })).envelope;
  assert.deepEqual(retained.versions.map((v) => [v.version, v.steps]), [[1, 3], [2, 1], [3, 3], [4, 1]]);
});

test('bulk runs go set by set; unattended, a set that needs the user is reported and the next one runs (AU-19)', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await s.call('workflow_save', {
    name: 'names',
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{full_name}}' } },
    ],
  });
  const before = actions(s).length;
  const bulk = (await s.call('workflow_run', { name: 'names', paramSets: [{ full_name: 'A' }, { full_name: 'B' }, { full_name: 'C' }] })).envelope;
  assert.equal(bulk.ok, true, bulk.summary);
  assert.equal(bulk.evidence.completedRuns, 3);
  assert.deepEqual(actions(s).slice(before).filter((m) => m.action === 'fill').map((m) => m.params.value), ['A', 'B', 'C']);

  await recordRegister(s);
  const both = (await s.call('workflow_run', { name: 'register', paramSets: [{ full_name: 'A' }, { full_name: 'B' }] })).envelope;
  assert.equal(both.ok, false);
  assert.equal(both.state, 'needs_user');
  assert.equal(both.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(both.evidence.runs.length, 2, 'the second set ran although the first needed the user');
  assert.equal(both.evidence.needAttention, 2);
  assert.equal(both.evidence.runs[0].failedStep.target, '"Submit Registration"');
  assert.match(both.evidence.runs[0].retry, /startAt: 2, approvalId: "appr-ok"/);

  const stops = (await s.call('workflow_run', { name: 'register', paramSets: [{ full_name: 'A' }, { full_name: 'B' }], onError: 'stop' })).envelope;
  assert.equal(stops.evidence.runs.length, 1, 'with onError "stop" the second set never started');
  assert.equal(stops.evidence.nextParamSetIndex, 1);
  assert.equal(stops.evidence.notRun, 1);
});

test('a batch report says which set failed, at which step, on what and why — never the values (AU-19)', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await s.call('workflow_save', {
    name: 'people',
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/form.html` } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{full_name}}' } },
    ],
  });
  const sets = [{ full_name: 'Ann Private' }, { full_name: 'FAIL-ME' }, { full_name: 'Cy Private' }];
  const batch = (await s.call('workflow_run', { name: 'people', paramSets: sets, labels: ['Ann', 'Bea', 'Cy'] })).envelope;
  assert.equal(batch.ok, false);
  assert.equal(batch.evidence.completedRuns, 2, 'sets 1 and 3 completed although set 2 failed');
  assert.match(batch.summary, /2 completed; 1 need attention \(#2 \(Bea\)\)/);
  const failed = batch.evidence.runs[1];
  assert.deepEqual(failed.failedStep, {
    number: 2, tool: 'field_fill', target: '"Full name"', code: 'TARGET_NOT_FOUND', likelyCause: 'not_on_page',
    message: 'No textbox labelled "Full name" (waited 5000 ms).',
  });
  assert.match(failed.retry, /startAt: 1/);

  const file = path.join(s.home, 'runs', `${batch.evidence.report}.json`);
  const text = fs.readFileSync(file, 'utf8');
  for (const secret of ['Ann Private', 'Cy Private', 'FAIL-ME']) assert.equal(text.includes(secret), false, `${secret} must not be stored`);
  assert.equal(JSON.parse(text).kind, 'batch');

  const cli = spawnSync(process.execPath, [path.join(root, 'bridge-server', 'index.js'), '--runs', '5'], { env: { ...process.env, BROWSERZAP_HOME: s.home }, encoding: 'utf8' });
  assert.match(cli.stdout, /BATCH {2}"people" v1 {2}NEEDS ATTENTION/);
  assert.match(cli.stdout, /✗ #2 {2}stopped at step 2 of 2: field_fill\r?\n/);
  assert.doesNotMatch(cli.stdout, /next:\s+undefined/);
  assert.doesNotMatch(text, /Bea|Full name/);
  assert.match(cli.stdout, /error: TARGET_NOT_FOUND \(likely not_on_page\)/);
});

test('run reports are kept locally: where each run stopped and why, never parameter values (AU-19)', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  await recordRegister(s);
  await s.call('workflow_run', { name: 'register', params: { full_name: 'Report Secret' } });
  await s.call('workflow_run', { name: 'register', params: { full_name: 'Report Secret' }, startAt: 2, approvalId: 'appr-ok' });
  const reports = (await s.call('workflow_reports', { name: 'register' })).envelope;
  assert.equal(reports.reports.length, 2);
  const [latest, earlier] = reports.reports;
  assert.equal(latest.ok, true);
  assert.equal(earlier.code, 'USER_CONFIRMATION_REQUIRED');
  assert.deepEqual(latest.paramNames, ['full_name']);
  const onDisk = fs.readdirSync(path.join(s.home, 'runs')).map((f) => fs.readFileSync(path.join(s.home, 'runs', f), 'utf8')).join('');
  assert.equal(onDisk.includes('Report Secret'), false, 'a parameter value is never stored');
  const stopped = earlier.steps.find((st) => !st.ok);
  assert.equal(stopped.tool, 'element_click');
  assert.equal(stopped.code, 'USER_CONFIRMATION_REQUIRED');
  assert.doesNotMatch(onDisk, /Submit Registration|Approve the click/);
  assert.equal(latest.steps.some((st) => st.error), false, 'successful steps carry no message');
});

test('a workflow run reports progress per step when the client asks for it (AU-04)', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  assert.equal((await recordRegister(s)).envelope.ok, true);
  const response = await s.request('tools/call', {
    name: 'workflow_run', arguments: { name: 'register', params: { full_name: 'Pat Progress' } }, _meta: { progressToken: 'run-1' },
  });
  const progress = s.notifications.filter((n) => n.method === 'notifications/progress' && n.params.progressToken === 'run-1');
  assert.ok(progress.length >= 3, `got ${progress.length} progress notifications`);
  assert.match(progress[0].params.message, /^Step 1 of 3: browser_navigate/);
  const values = progress.map((n) => n.params.progress);
  assert.deepEqual(values, [...values].sort((a, b) => a - b), 'progress only increases');
  assert.ok(response.result, 'the run still answers');

  const quiet = s.notifications.length;
  await s.call('workflow_list', {});
  assert.equal(s.notifications.length, quiet, 'no progress without a progressToken');
});

test('recording defaults require consent in this MCP process and on this save', async t => {
  const open = async enabled => {
    const s = await startStdioStack({
      sandbox, home: fs.mkdtempSync(path.join(sandbox, 'consent-')), onAction: fakeSite,
      env: { BROWSERZAP_ALLOW_RECORDED_DEFAULTS: enabled ? '1' : '0' },
    });
    t.after(() => s.stop());
    return s;
  };
  const optedIn = await open(true);
  const ordinary = await open(false);
  async function record(s, name) {
    assert.ok((await s.call('workflow_record', { action: 'start', name })).envelope.ok);
    assert.ok((await s.call('browser_navigate', { url: ORIGIN + '/form.html' })).envelope.ok);
    assert.ok((await s.call('field_fill', { target: { label: 'Full name' }, value: 'Consent Fixture' })).envelope.ok);
  }
  const stop = async (s, keepValues) => (await s.call('workflow_record', { action: 'stop', keepValues })).envelope;
  const saved = (s, name) => JSON.parse(fs.readFileSync(path.join(s.home, 'workflows', name + '.json'), 'utf8'));
  await record(optedIn, 'enabled');
  await record(ordinary, 'ordinary');
  assert.equal((await stop(ordinary, true)).error.code, 'INVALID_ARGUMENT');
  assert.equal(fs.existsSync(path.join(ordinary.home, 'workflows', 'ordinary.json')), false);
  assert.ok((await stop(optedIn, true)).ok);
  assert.equal(saved(optedIn, 'enabled').params.full_name.default, 'Consent Fixture');
  assert.ok((await stop(ordinary, false)).ok);
  assert.doesNotMatch(JSON.stringify(saved(ordinary, 'ordinary')), /Consent Fixture/);
  await record(optedIn, 'explicit');
  assert.ok((await stop(optedIn, false)).ok);
  assert.doesNotMatch(JSON.stringify(saved(optedIn, 'explicit')), /Consent Fixture/);
});
