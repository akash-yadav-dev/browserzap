/**
 * Unattended batches through the real MCP server (NEXT_RELEASE_SCOPE P0-4,
 * P0-5): background runs, workflow_status, rerunFailed, the finish
 * notification, failure screenshots and the result size budget. A scripted
 * extension stands in for Chrome; tests/e2e/unattended.e2e.mjs repeats the
 * main path in real Chromium.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { startStdioStack } from './helpers/stdio-stack.mjs';

const require = createRequire(import.meta.url);
const { resumeAtFor, resumePlan, probeResume, createRunRegistry, keepForRerun, unfinishedIndexes } = require('../bridge-server/background-runs.js');
const wfs = require('../bridge-server/workflows.js');
const { LIMITS } = require('../bridge-server/limits.js');

const root = path.join(import.meta.dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-background-test-'));
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const ORIGIN = 'http://127.0.0.1:8788';
const PRELOAD = path.join(import.meta.dirname, 'helpers', 'trust-test-key.cjs');
const keys = crypto.generateKeyPairSync('ed25519');
const tinyJpeg = Buffer.from('ffd8ffd9', 'hex').toString('base64');

function license(home) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, kid: 'test', lid: 'lic_test', plan: 'pro', iat: now, exp: now + 86400 };
  const body = `browserzap-lic-1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  fs.writeFileSync(path.join(home, 'license'), `${body}.${crypto.sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}\n`);
}

/**
 * An account switcher: search, click the row, done. "MISSING" has no row.
 * `gate.hold` keeps clicks waiting until released, to look at a run mid-way;
 * `gate.probeFails` answers a resume probe as a page that moved would (A6-09).
 */
function fakeSwitcher(gate = {}) {
  return (msg, send) => {
    // A browser takes a moment per action; an instant fake would trip the bridge's message-rate cap.
    const reply = (result) => setTimeout(() => send(result), 25);
    const p = msg.params || {};
    const page = { pageState: { url: `${ORIGIN}/accounts.html`, title: 'Accounts' } };
    switch (msg.action) {
      case 'navigate':
        return reply({ success: true, data: { summary: 'Loaded', evidence: { finalUrl: p.url } }, ...page });
      case 'fill':
        return reply({ success: true, data: { summary: 'Filled', evidence: { verified: true, length: String(p.value).length } }, ...page });
      case 'wait_for':
        return reply(gate.probeFails
          ? { success: false, code: 'TIMEOUT', error: 'Waited 3000 ms for the target to be actionable.', data: { state: 'failed', summary: 'Waited 3000 ms for the target to be actionable.', evidence: {} }, ...page }
          : { success: true, data: { state: 'completed', summary: 'Ready', evidence: { elapsedMs: 5 } }, ...page });
      case 'click': {
        const answer = () => (p.target?.text === 'MISSING'
          ? reply({
            success: false, code: 'TARGET_NOT_FOUND', error: 'No element matches text="MISSING".',
            data: { state: 'failed', summary: 'No element matches text="MISSING".', evidence: { likelyCause: 'not_on_page' } }, ...page,
          })
          : reply({ success: true, data: { summary: 'Clicked', evidence: { domChanged: true } }, ...page }));
        if (gate.hold) gate.waiting.push(answer);
        else answer();
        return undefined;
      }
      case 'screenshot':
        return reply({ success: true, data: { state: 'completed', summary: 'shot', screenshot: tinyJpeg, format: 'jpeg' } });
      default:
        return reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} } });
    }
  };
}

async function stack({ licensed = true, gate } = {}) {
  const home = fs.mkdtempSync(path.join(sandbox, 'home-'));
  if (licensed) license(home);
  const s = await startStdioStack({
    sandbox,
    home,
    onAction: fakeSwitcher(gate),
    nodeArgs: ['-r', PRELOAD],
    env: { BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  const saved = (await s.call('workflow_save', {
    name: 'switch-account',
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/accounts.html` } },
      { tool: 'field_fill', args: { target: { label: 'Search' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' } } },
    ],
  })).envelope;
  assert.equal(saved.ok, true, saved.summary);
  return s;
}

/** Bytes the agent receives for one call: what an MCP client puts in front of the model. */
const bytesOf = (call) => Buffer.byteLength(JSON.stringify(call.result));

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('condition not met in time');
}

const accounts = (n, missing = []) => Array.from({ length: n }, (_, i) => ({ account: missing.includes(i) ? 'MISSING' : `AA-${10000 + i}` }));

test('20 sets in the background: the agent makes 3 calls and gets under 6 KB; a missing row is reported with its step, cause and screenshot', async (t) => {
  const s = await stack();
  t.after(() => s.stop());

  const calls = [];
  const start = await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(20, [6]), background: true });
  calls.push(start);
  assert.equal(start.envelope.ok, true, start.envelope.summary);
  const { runId } = start.envelope;
  assert.match(runId, /^run_[0-9a-f]{8}$/);

  const mid = await s.call('workflow_status', { runId });
  calls.push(mid);
  assert.match(mid.envelope.summary, /"switch-account" run_[0-9a-f]{8}: /);

  const done = await until(async () => {
    const st = await s.call('workflow_status', { runId });
    return st.envelope.runState !== 'running' ? st : null;
  });
  calls.push(done);
  const env = done.envelope;
  assert.equal(env.runState, 'finished_with_failures');
  assert.match(env.summary, /19 of 20 done, 1 need attention/, JSON.stringify(env.result));
  assert.equal(env.result.completed, 19);
  assert.equal(env.result.attention.length, 1);
  const [problem] = env.result.attention;
  assert.equal(problem.set, 7);
  assert.equal(problem.step, 3);
  assert.equal(problem.tool, 'element_click');
  assert.equal(problem.code, 'TARGET_NOT_FOUND');
  assert.equal(problem.cause, 'not_on_page');
  assert.ok(fs.existsSync(problem.screenshot), 'the failure screenshot is on disk');
  assert.ok(fs.existsSync(env.reportPath), 'the batch report is on disk');
  const report = JSON.parse(fs.readFileSync(env.reportPath, 'utf8'));
  assert.equal(report.runs[6].failedStep.screenshot, problem.screenshot);
  assert.match(env.nextAction, /rerunFailed: "run_/);

  // Budget: one start, one look, one result (the polls in between are this test's, not an agent's).
  const total = calls.reduce((n, c) => n + bytesOf(c), 0);
  assert.ok(total < 6 * 1024, `the agent received ${total} bytes`);
  assert.ok(bytesOf(done) < 700 * 20, 'under 700 bytes per set');
  for (const value of accounts(20).map((a) => a.account)) {
    assert.equal(JSON.stringify(calls.map((c) => c.result)).includes(value), false, `${value} is never sent back`);
    assert.equal(fs.readFileSync(env.reportPath, 'utf8').includes(value), false, `${value} is not in the report`);
  }

  // The person hears about it once, with counts only.
  const note = await until(() => s.received.find((m) => m.type === 'action' && m.action === 'notify'));
  assert.equal(note.params.message, '19 of 20 done, 1 need attention.');
});

test('closing stdin mid-batch delivers the completion notice before session_end', async (t) => {
  const gate = { hold: true, waiting: [] };
  const s = await stack({ gate });
  let stopping;
  t.after(() => stopping ?? s.stop());
  const start = await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(2), background: true });
  assert.equal(start.envelope.ok, true, start.envelope.summary);
  await until(() => gate.waiting.length);
  stopping = s.stop();
  await until(() => s.stderr().includes('waiting_for_background_run'));
  gate.hold = false;
  gate.waiting.shift()();
  await stopping;
  const session = s.received.find((m) => m.action === 'click').session;
  const events = s.received.filter((m) => m.session === session && (m.action === 'notify' || m.type === 'session_end'));
  assert.deepEqual(events.map((m) => m.action ?? m.type), ['notify', 'session_end']);
  assert.equal(events[0].params.message, '2 of 2 done.');
});

test('rerunFailed repeats only the sets that did not complete, and resumes at the failed step', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  const first = (await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(4, [1, 3]), background: true })).envelope;
  await until(async () => (await s.call('workflow_status', { runId: first.runId })).envelope.runState !== 'running');

  const fills = () => s.received.filter((m) => m.action === 'fill');
  const clicks = () => s.received.filter((m) => m.action === 'click');
  const navigations = () => s.received.filter((m) => m.action === 'navigate');
  const before = { fills: fills().length, clicks: clicks().length, navigations: navigations().length };

  const again = (await s.call('workflow_run', { name: 'switch-account', rerunFailed: first.runId })).envelope;
  assert.equal(again.ok, true, again.summary);
  assert.match(again.summary, /2 set\(s\) of run_[0-9a-f]{8} that did not complete/);
  assert.match(again.summary, /2 from the step that failed/);
  const st = await until(async () => {
    const e = (await s.call('workflow_status', { runId: again.runId })).envelope;
    return e.runState !== 'running' ? e : null;
  });
  // Resume (0.6.0): the navigate and the fill were verified, so the re-run
  // starts at the failed click, with each set's own value.
  assert.equal(navigations().length, before.navigations, 'the resume did not go back to the navigation');
  assert.equal(fills().length, before.fills, 'a verified fill is a checkpoint and is not repeated');
  assert.deepEqual(clicks().slice(before.clicks).map((m) => m.params.target?.text), ['MISSING', 'MISSING'],
    'only the failed step ran, with each set\'s own value');
  assert.deepEqual(st.result.attention.map((a) => a.label), ['#2', '#4'], 'a set keeps its name from the first run');

  assert.equal((await s.call('workflow_run', { name: 'other', rerunFailed: first.runId })).envelope.error.code, 'INVALID_ARGUMENT');
  assert.equal((await s.call('workflow_run', { name: 'switch-account', rerunFailed: 'run_nope0000' })).envelope.error.code, 'INVALID_ARGUMENT');
});

test('resume: the failed step when nothing navigated since the last verified step, else the navigation anchor', () => {
  const wf = { steps: [
    { tool: 'browser_navigate' }, { tool: 'field_fill' }, { tool: 'element_click' },
    { tool: 'browser_navigate' }, { tool: 'element_click' },
  ] };
  assert.equal(resumeAtFor(wf, { stoppedAt: 2, checkpoint: 1 }), 2, 'no navigation after the checkpoint');
  assert.equal(resumeAtFor(wf, { stoppedAt: 4, checkpoint: 1 }), 3, 'a navigation after the checkpoint: the anchor');
  assert.equal(resumeAtFor(wf, { stoppedAt: 4, checkpoint: 3 }), 4, 'verified up to the navigation: the failed step');
  assert.equal(resumeAtFor(wf, { stoppedAt: 1, checkpoint: -1 }), 0, 'nothing verified: the first navigation');
  assert.equal(resumeAtFor(wf, { stoppedAt: 0 }), 0);
  assert.equal(resumeAtFor(null, { stoppedAt: 2 }), 0);
});

test('a resume plan names the failed step, the target to prove, and the anchor to fall back to', () => {
  const wf = { steps: [
    { tool: 'browser_navigate', args: { url: 'http://127.0.0.1:8788/accounts.html' } },
    { tool: 'field_fill', args: { target: { label: 'Search' }, value: '{{account}}' } },
    { tool: 'element_click', args: { target: { text: '{{account}}' } } },
  ] };
  assert.deepEqual(resumePlan(wf, { stoppedAt: 2, checkpoint: 1 }), { at: 2, anchor: 0, target: { text: '{{account}}' } });
  // A page that moved after the last verified step still resumes at the step
  // that failed here (the navigation is before it), so it is still probed.
  assert.deepEqual(resumePlan(wf, { stoppedAt: 2, checkpoint: 0 }), { at: 2, anchor: 0, target: { text: '{{account}}' } });
  // Nothing verified: a fresh start from the top, as an ordinary set does.
  assert.deepEqual(resumePlan(wf, { stoppedAt: 1, checkpoint: -1 }), { at: 0, anchor: 0, target: null });
  assert.deepEqual(resumePlan(null, null), { at: 0, anchor: -1, target: null });
});

test('a resume at the failed step is only used when its target is actionable; else the anchor; else it refuses', async () => {
  const wf = wfs.normalise({
    name: 'resume-probe',
    origins: [ORIGIN],
    params: { account: { description: 'Which account' } },
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/accounts.html` } },
      { tool: 'field_fill', args: { target: { label: 'Search' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' } } },
    ],
  }, { name: 'resume-probe' });
  const plan = { at: 2, anchor: 0, target: { text: '{{account}}' } };
  const calls = [];
  const answer = (env) => async (tool, args, options) => {
    calls.push({ tool, args, options });
    return env;
  };
  const passes = { ok: true, state: 'completed', summary: 'Ready', evidence: {} };
  const probeFails = { ok: false, state: 'failed', summary: 'Waited for the target.', evidence: {}, error: { code: 'TIMEOUT', message: 'TIMEOUT' } };

  const at = await probeResume({ wf, plan, params: { account: 'AA-1' }, execute: answer(passes) });
  assert.equal(at, 2, 'the probe held: the set resumes at the failed step');
  assert.equal(calls[0].tool, 'wait_for_state');
  assert.deepEqual(calls[0].args, { actionable: { text: 'AA-1' }, timeoutMs: LIMITS.RESUME_PROBE_MS });
  assert.equal(calls[0].options.allowedOrigins, null, 'the caller decides what the page may touch');

  calls.length = 0;
  assert.equal(await probeResume({ wf, plan, params: { account: 'AA-1' }, execute: answer(probeFails) }), 0,
    'the page moved: the set starts at the navigation anchor');
  assert.equal(calls.length, 1, 'one check, and nothing else');

  calls.length = 0;
  await assert.rejects(
    () => probeResume({ wf, plan: { at: 2, anchor: -1, target: { text: '{{account}}' } }, params: { account: 'AA-1' }, execute: answer(probeFails) }),
    (err) => err.code === 'RESUME_UNVERIFIED' && /nothing was run/.test(err.message),
    'no anchor: the set fails instead of clicking blind',
  );
  assert.deepEqual(calls.map((c) => c.tool), ['wait_for_state'], 'only a check was sent, never a click');

  // A step with nothing to click is resumed without a probe.
  calls.length = 0;
  const navigatePlan = { at: 0, anchor: 0, target: null };
  assert.equal(await probeResume({ wf, plan: navigatePlan, params: { account: 'AA-1' }, execute: answer(passes) }), 0);
  assert.equal(calls.length, 0);
});

test('a resume at a step with no target to probe starts at the anchor, or refuses; a read-only step resumes', async () => {
  const wf = wfs.normalise({
    name: 'resume-untargeted',
    origins: [ORIGIN],
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/accounts.html` } },
      { tool: 'field_fill', args: { target: { label: 'Search' }, value: 'AA-1' } },
      { tool: 'browser_press_key', args: { key: 'Enter' } },
      { tool: 'wait_for_state', args: { networkQuiet: true } },
    ],
  }, { name: 'resume-untargeted' });
  const calls = [];
  const execute = async (tool) => { calls.push(tool); return { ok: true, state: 'completed', evidence: {} }; };

  assert.equal(await probeResume({ wf, plan: { at: 2, anchor: 0, target: null }, execute }), 0,
    'an untargeted key press is not resumed blind: the set starts at the anchor');
  await assert.rejects(
    () => probeResume({ wf, plan: { at: 2, anchor: -1, target: null }, execute }),
    (err) => err.code === 'RESUME_UNVERIFIED' && /no target to check/.test(err.message),
  );
  assert.equal(await probeResume({ wf, plan: { at: 3, anchor: 0, target: null }, execute }), 3,
    'a step that only reads the page resumes where it failed');
  assert.equal(calls.length, 0, 'nothing was sent to the page');
});

test('the agent path: a resume whose probe fails starts at the navigation anchor and says so', async (t) => {
  const gate = { probeFails: false };
  const s = await stack({ gate });
  t.after(() => s.stop());
  const first = (await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(4, [1, 3]), background: true })).envelope;
  await until(async () => (await s.call('workflow_status', { runId: first.runId })).envelope.runState !== 'running');

  const fills = () => s.received.filter((m) => m.action === 'fill');
  const clicks = () => s.received.filter((m) => m.action === 'click');
  const navigations = () => s.received.filter((m) => m.action === 'navigate');
  const probes = () => s.received.filter((m) => m.action === 'wait_for');
  const before = { fills: fills().length, clicks: clicks().length, navigations: navigations().length, probes: probes().length };

  // The failure was fixed... but the page is not where the failed step expects it.
  gate.probeFails = true;
  const again = (await s.call('workflow_run', { name: 'switch-account', rerunFailed: first.runId })).envelope;
  assert.equal(again.ok, true, again.summary);
  await until(async () => (await s.call('workflow_status', { runId: again.runId })).envelope.runState !== 'running');

  assert.ok(probes().length - before.probes >= 2, 'each set was probed before it resumed');
  assert.equal(navigations().length - before.navigations, 2, 'the navigation anchor ran again for both sets');
  assert.equal(fills().length - before.fills, 2, 'so did the fill');
  assert.deepEqual(clicks().slice(before.clicks).map((m) => m.params.target?.text), ['MISSING', 'MISSING']);
});

test('the agent path: no navigation anchor and a failed probe means the set is not run at all', async (t) => {
  const gate = { probeFails: false };
  const s = await stack({ gate });
  t.after(() => s.stop());
  const saved = (await s.call('workflow_save', {
    name: 'click-only',
    origins: [ORIGIN],
    params: { account: { description: 'Which account' } },
    steps: [
      { tool: 'field_fill', args: { target: { label: 'Search' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' } } },
    ],
  })).envelope;
  assert.equal(saved.ok, true, saved.summary);

  const first = (await s.call('workflow_run', { name: 'click-only', paramSets: [{ account: 'AA-1' }, { account: 'MISSING' }], background: true })).envelope;
  await until(async () => (await s.call('workflow_status', { runId: first.runId })).envelope.runState !== 'running');
  const [problem] = (await s.call('workflow_status', { runId: first.runId })).envelope.result.attention;
  assert.equal(problem.step, 2);

  const clicks = () => s.received.filter((m) => m.action === 'click').length;
  const before = clicks();
  gate.probeFails = true;
  const again = (await s.call('workflow_run', { name: 'click-only', rerunFailed: first.runId })).envelope;
  const end = await until(async () => {
    const e = (await s.call('workflow_status', { runId: again.runId })).envelope;
    return e.runState !== 'running' ? e : null;
  });
  assert.equal(end.result.completed, 0);
  assert.equal(end.result.attention[0].code, 'RESUME_UNVERIFIED', JSON.stringify(end.result.attention));
  assert.equal(clicks(), before, 'nothing was clicked on a page nobody verified');
});

test('while a background run drives the tab: reads are fine, acting and a second run are TAB_BUSY; cancel stops it', async (t) => {
  const gate = { hold: true, waiting: [] };
  const s = await stack({ gate });
  t.after(() => s.stop());
  const { runId } = (await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(3), background: true })).envelope;
  await until(() => gate.waiting.length > 0);

  const status = (await s.call('workflow_status', { runId })).envelope;
  assert.equal(status.runState, 'running');
  assert.match(status.summary, /0\/3 finished .* running set 1, step 3\/3/);
  assert.equal((await s.call('element_click', { target: { name: 'x' } })).envelope.error.code, 'TAB_BUSY');
  assert.equal((await s.call('workflow_run', { name: 'switch-account', params: { account: 'A' } })).envelope.error.code, 'TAB_BUSY');
  assert.equal((await s.call('page_inspect', {})).envelope.ok, true, 'reading the page is allowed');

  const cancelled = (await s.call('workflow_status', { runId, cancel: true })).envelope;
  assert.equal(cancelled.ok, true);
  gate.hold = false;
  gate.waiting.splice(0).forEach((answer) => answer());
  const end = await until(async () => {
    const e = (await s.call('workflow_status', { runId })).envelope;
    return e.runState !== 'running' ? e : null;
  });
  assert.equal(end.runState, 'cancelled');
  assert.ok(end.result.completed < 3);
  assert.equal((await s.call('element_click', { target: { name: 'x' } })).envelope.ok, true, 'the tab is free again');
});

test('the person pressing Stop on the page stops a background run', async (t) => {
  const gate = { hold: true, waiting: [] };
  const s = await stack({ gate });
  t.after(() => s.stop());
  const { runId } = (await s.call('workflow_run', { name: 'switch-account', paramSets: accounts(3), background: true })).envelope;
  await until(() => gate.waiting.length > 0);
  const session = s.received.find((m) => m.type === 'action').session;
  // What the extension sends when Stop is pressed (src/background/handoff.ts takeControl).
  s.fromExtension({ type: 'event', event: 'user_handoff', session, data: { message: 'Stopped from the page' } });
  const end = await until(async () => {
    const e = (await s.call('workflow_status', { runId })).envelope;
    return e.runState !== 'running' ? e : null;
  });
  assert.equal(end.runState, 'cancelled');
  assert.equal(end.result.completed, 0);
});

test('free plan: background, rerunFailed and workflow_status answer FEATURE_REQUIRES_PRO', async (t) => {
  const s = await stack({ licensed: false });
  t.after(() => s.stop());
  for (const [tool, args] of [
    ['workflow_run', { name: 'switch-account', params: { account: 'A' }, background: true }],
    ['workflow_run', { name: 'switch-account', rerunFailed: 'run_00000000' }],
    ['workflow_status', {}],
  ]) {
    assert.equal((await s.call(tool, args)).envelope.error.code, 'FEATURE_REQUIRES_PRO', `${tool} ${JSON.stringify(args)}`);
  }
  // A bad set is refused before anything runs.
  const licensed = await stack();
  t.after(() => licensed.stop());
  const bad = (await licensed.call('workflow_run', { name: 'switch-account', paramSets: [{ account: 'A' }, { acct: 'B' }], background: true })).envelope;
  assert.equal(bad.error.code, 'INVALID_ARGUMENT');
  assert.match(bad.summary, /Parameter set 2/);
});

test('browserzap run --params: a CSV from a terminal, through the same MCP path', async (t) => {
  const s = await stack();
  t.after(() => s.stop());
  const csv = path.join(s.home, 'accounts.csv');
  fs.writeFileSync(csv, '﻿account\r\nAA-1\r\nMISSING\r\nAA-3\r\n');
  const child = spawn(process.execPath, ['-r', PRELOAD, path.join(root, 'bridge-server', 'index.js'), 'run', 'switch-account', '--params', csv], {
    env: {
      ...process.env,
      BROWSERZAP_HOME: s.home,
      BROWSERZAP_AUTO_LAUNCH: '0',
      BROWSERZAP_BRIDGE_PORT: String(s.port),
      BROWSERZAP_TEST_LICENSE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }),
      NODE_OPTIONS: `-r ${PRELOAD}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1, `${out}\n${err}`);
  assert.match(out, /2 completed; 1 need attention/);
  assert.match(out, /#2 \(row 2\): step 3 \(element_click "\{\{account\}\}"\) — TARGET_NOT_FOUND, not_on_page/);
  assert.match(out, /screenshot: /);
  assert.equal(out.includes('MISSING') || err.includes('MISSING'), false, 'values are not printed');

  const bad = spawn(process.execPath, [path.join(root, 'bridge-server', 'index.js'), 'run'], { stdio: ['ignore', 'ignore', 'pipe'] });
  assert.equal(await new Promise((resolve) => bad.on('exit', resolve)), 2);
});

test('browserzap run --params with one row is an ordinary run, so the free plan can use it', async (t) => {
  const s = await stack({ licensed: false });
  t.after(() => s.stop());
  const csv = path.join(s.home, 'one.csv');
  fs.writeFileSync(csv, 'account\nAA-1\n');
  const child = spawn(process.execPath, [path.join(root, 'bridge-server', 'index.js'), 'run', 'switch-account', '--params', csv], {
    env: { ...process.env, BROWSERZAP_HOME: s.home, BROWSERZAP_AUTO_LAUNCH: '0', BROWSERZAP_BRIDGE_PORT: String(s.port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0, `${out}\n${err}`);
  assert.equal(out.includes('FEATURE_REQUIRES_PRO'), false);
});

// ─── perf 3a: parameter values are kept only while a re-run could still need them ───

test('a finished batch where every set completed keeps no parameter values; one with a failure keeps them for a re-run (perf 3a)', async () => {
  const wf = { name: 'w', version: 1, steps: [{ tool: 'browser_navigate', args: { url: 'https://example.com' } }] };
  const runsOf = (oks) => ({ ok: oks.every(Boolean), evidence: { runs: oks.map((ok, index) => ({ index, ok })) } });
  let next;
  const registry = createRunRegistry({ execute: async () => next });

  next = runsOf([true, true]);
  const clean = registry.start({ wf, paramSets: [{ account: 'secret-1' }, { account: 'secret-2' }], labels: ['a', 'b'] });
  await clean.promise;
  assert.equal(clean.state, 'completed');
  assert.deepEqual([clean.paramSets, clean.labels, clean.resume], [[], [], []], 'every set completed: no values kept');
  assert.equal(clean.total, 2, 'the count stays for the one-line status');
  assert.match(registry.line(clean), /2 of 2 done/);
  assert.deepEqual(registry.failedSets(clean.runId).paramSets, [], 'nothing to run again');

  next = runsOf([true, false]);
  const partial = registry.start({ wf, paramSets: [{ account: 'secret-1' }, { account: 'secret-2' }], labels: ['a', 'b'] });
  await partial.promise;
  assert.equal(partial.paramSets.length, 2, 'a set failed: the values stay for "re-run failed"');
  const again = registry.failedSets(partial.runId);
  assert.deepEqual(again.paramSets, [{ account: 'secret-2' }]);
  assert.deepEqual(again.labels, ['b']);

  // A batch cancelled before some sets ran still has sets that did not complete.
  next = { ok: false, evidence: { runs: [{ index: 0, ok: true }] } };
  const cut = registry.start({ wf, paramSets: [{ account: 'secret-1' }, { account: 'secret-2' }], labels: ['a', 'b'] });
  await cut.promise;
  assert.deepEqual(registry.failedSets(cut.runId).paramSets, [{ account: 'secret-2' }], 'a set that never ran is kept');
});

test('keepForRerun: nothing is kept when every set completed, the unfinished sets and their resume plans otherwise (perf 3a)', () => {
  const wf = { name: 'w', steps: [{ tool: 'browser_navigate', args: {} }, { tool: 'element_click', args: { target: { text: 'Go' } } }] };
  const paramSets = [{ a: '1' }, { a: '2' }, { a: '3' }];
  assert.deepEqual(unfinishedIndexes(3, [{ index: 0, ok: true }, { index: 2, ok: true }]), [1]);
  assert.equal(keepForRerun({ wf, paramSets, labels: [], runs: paramSets.map((_, index) => ({ index, ok: true })) }), null);
  const kept = keepForRerun({ wf, paramSets, labels: ['x'], runs: [{ index: 0, ok: true }, { index: 1, ok: false, stoppedAt: 1, checkpoint: 0 }] });
  assert.equal(kept.workflow, 'w');
  assert.deepEqual(kept.unfinished, [1, 2], 'the failed set and the one that never ran');
  assert.equal(kept.paramSets, paramSets);
  assert.deepEqual(Object.keys(kept.resumeByIndex), ['1']);
});

test('BUG-H1: the side panel\'s "Re-run failed" resumes at the failed step, after probing it', async (t) => {
  const home = fs.mkdtempSync(path.join(sandbox, 'panel-home-'));
  license(home);
  const was = process.env.BROWSERZAP_HOME;
  process.env.BROWSERZAP_HOME = home;
  t.after(() => { if (was === undefined) delete process.env.BROWSERZAP_HOME; else process.env.BROWSERZAP_HOME = was; });
  require('../bridge-server/entitlements.js').trustKeyForTests('test', keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const { createPanelRunner } = require('../bridge-server/panel.js');
  wfs.save({
    name: 'switch-account',
    steps: [
      { tool: 'browser_navigate', args: { url: `${ORIGIN}/accounts.html` } },
      { tool: 'field_fill', args: { target: { label: 'Search' }, value: '{{account}}' } },
      { tool: 'element_click', args: { target: { text: '{{account}}' } } },
    ],
  });

  const actions = [];
  const switcher = fakeSwitcher();
  let panel;
  panel = createPanelRunner({
    deliver: (msg, socket) => {
      actions.push({ action: msg.action, value: msg.params?.value ?? msg.params?.target?.text });
      switcher(msg, (result) => socket.send(JSON.stringify({ type: 'result', id: msg.id, ...result })));
      return true;
    },
    toExtension: () => {},
  });
  t.after(() => panel.close());
  const finished = async () => until(async () => {
    const { data } = await panel.handle('list', {}, { profile: null });
    return data.run && data.run.status !== 'running' && data.run.status !== 'awaiting_approval' ? data.run : null;
  });

  const text = 'account\nAA-10000\nMISSING';
  const first = await panel.handle('run_batch', { name: 'switch-account', text });
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstRun = await finished();
  assert.equal(firstRun.batch.failed, 1, 'the second set fails at the click');
  assert.equal(actions.slice(0, 3).map((a) => a.action).join(), 'navigate,fill,click');

  actions.length = 0;
  const again = await panel.handle('rerun_failed', {});
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.data.sets, 1);
  await until(() => actions.length >= 2);
  await finished();
  assert.equal(actions[0].action, 'wait_for', 'the failed step\'s target is probed first');
  assert.equal(actions[1].action, 'click', 'then the set resumes at the failed click');
  assert.equal(actions.some((a) => a.action === 'navigate' || a.action === 'fill'), false, 'steps 1 and 2 are not repeated');

  // perf 3a: a batch where every set completes leaves nothing to re-run (and the panel keeps none of its values).
  await finished();
  const clean = await panel.handle('run_batch', { name: 'switch-account', text: 'account\nAA-1\nAA-2' });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  const cleanRun = await until(async () => {
    const { data } = await panel.handle('list', {}, { profile: null });
    return data.run?.runId === clean.data.runId && data.run.status !== 'running' ? data.run : null;
  });
  assert.equal(cleanRun.status, 'completed');
  assert.equal(cleanRun.batch.canRerun, false);
  const nothing = await panel.handle('rerun_failed', {});
  assert.equal(nothing.ok, false);
  assert.equal(nothing.error.code, 'INVALID_ARGUMENT');
});
