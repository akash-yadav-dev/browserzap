/**
 * BrowserZap — the side panel's workflow runner (Phase 9).
 *
 * Lets a person list, run and save workflows from the side panel with no AI
 * agent connected. It lives in the bridge, registers a built-in session
 * ("panel") and sends each step to the extension exactly as an agent session
 * would, so every step gets the same checks: exact targeting, approvals,
 * sensitive-field refusal, CAPTCHA/MFA handoff, origin confinement.
 *
 * Differences from an agent run, all in the person's favour:
 *   - a step that needs approval waits for the person's decision in the side
 *     panel and then continues by itself (up to the approval's 5-minute life)
 *   - a step only the person can do (a password, a CAPTCHA) stops the run with
 *     "Continue" offered from the next step
 *
 * Parameter values arrive with the run request, are used for that run only and
 * are never written to disk or sent back. Progress events carry step tools,
 * codes and summaries, never values.
 *
 * Pro: "Run for many" takes a pasted CSV or list and runs one set after the
 * other, unattended (a failed set is reported and the next one runs); the
 * sets that did not complete can be run again while the bridge is up (their
 * values stay in memory only). A step that finally fails leaves a local
 * screenshot, taken through the same screenshot action as an agent's.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { currentPlan, activateLicense, removeLicense } = require('./entitlements');
const { getDevice, shortId } = require('./device');
const workflows = require('./workflows');
const { executeStep, createActionClient } = require('./executor');
const { CALL_DEADLINE_MS } = require('./limits');
const { createWorkflowService, checkStep, stepLogEntry } = require('./workflow-service');
const { createSessionLog, describeResult } = require('./session-log');
const { parseParamSets } = require('./param-sets');
const { resumePlan, probeResume } = require('./background-runs');
const screenshots = require('./screenshots');
const feedback = require('./feedback');

const PANEL_SESSION = 'panel';
const PANEL_SESSION_NAME = 'BrowserZap workflows';
const APPROVAL_WAIT_TOTAL_MS = 5 * 60_000;
/** How often a running step's elapsed time is shown in the side panel. */
const HEARTBEAT_MS = 2_000;
const OPEN = 1; // WebSocket.OPEN, for the bridge's routing checks

const lastRunsPath = () => path.join(configDir(), 'last-runs.json');

function readLastRuns() {
  try {
    const data = JSON.parse(fs.readFileSync(lastRunsPath(), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeLastRuns(runs) {
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    const tmp = `${lastRunsPath()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(runs, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, lastRunsPath());
  } catch { /* best effort: the panel still shows the live result */ }
}

/**
 * @param {object} io
 * @param {(msg: object, socket: object, profile: string) => boolean} io.deliver  send an action for the panel session to that profile; false if it is not connected
 * @param {(msg: object, profile: string) => void} io.toExtension                  send a panel_event / cancel to that profile's extension
 * @param {(session: string | null) => void} [io.onFeedback]                       a batch was saved for this session (null: any)
 * @param {(event: string, fields?: object) => void} [io.log]
 */
function createPanelRunner({ deliver, toExtension, isSessionLive = () => true, onFeedback = () => {}, log = () => {} }) {
  const service = createWorkflowService({ log });
  const sessionLog = createSessionLog({ session: PANEL_SESSION, client: () => 'side panel' });
  let current = null;
  /** The last batch's sets, for "Re-run failed". In memory only, never written. */
  let lastBatch = null;
  /** The Chrome profile whose side panel started the current run: its steps act there (multi-profile). */
  let runProfile = null;

  /** Stands in for an agent's WebSocket: the bridge routes the panel session's results here. */
  const socket = {
    readyState: OPEN,
    send(data) {
      try {
        const msg = JSON.parse(String(data));
        // Stop on the page (or "take control") stops the whole run, batch included.
        if (msg.type === 'event' && msg.event === 'user_handoff' && current?.controller) current.controller.abort();
        actions.deliver(msg);
      } catch { /* not a result for us */ }
    },
  };

  const actions = createActionClient({
    session: PANEL_SESSION,
    send: (msg) => {
      if (msg.type === 'action') return deliver(msg, socket, runProfile);
      toExtension(msg, runProfile);
      return true;
    },
    deadlineMs: CALL_DEADLINE_MS,
    cancelMessage: 'Cancelled from the side panel.',
  });
  const startAction = (action, params, deadlineMs) => actions.start(action, params, deadlineMs);

  function publicRun(run) {
    if (!run) return null;
    const { controller: _c, profile: _p, ...rest } = run;
    return rest;
  }

  /** A screenshot of the page a step finally failed on, kept locally; null when there is none. */
  async function capture() {
    const env = await executeStep(startAction, 'screenshot_capture', {}, {});
    if (!env.ok || typeof env.screenshot !== 'string') return null;
    try {
      return screenshots.save(env.screenshot, env.format || 'jpeg');
    } catch {
      return null;
    }
  }

  function update(patch) {
    Object.assign(current, patch, { updatedAt: new Date().toISOString() });
    toExtension({ type: 'panel_event', event: 'run_update', data: publicRun(current) }, current.profile);
  }

  async function runWorkflow(wf, params, startAt, profile, batch = null) {
    const controller = new AbortController();
    runProfile = profile;
    current = {
      profile,
      runId: `run-${Date.now().toString(36)}`,
      workflow: wf.name,
      version: wf.version,
      status: 'running',
      startAt,
      totalSteps: wf.steps.length,
      stepIndex: startAt,
      steps: [],
      summary: `Running "${wf.name}"…`,
      code: null,
      nextAction: null,
      canContinueFrom: null,
      startedAt: new Date().toISOString(),
      controller,
      ...(batch ? { batch: { total: batch.paramSets.length, index: 0, done: 0, failed: 0, attention: [], report: null } } : {}),
    };
    update({});
    let inFlight = null;
    controller.signal.addEventListener('abort', () => inFlight?.cancel());

    const execute = async (tool, stepArgs, { allowedOrigins, index: stepIndex }) => {
      // A step-group retry replays earlier steps, so the runner says which one.
      const index = Number.isInteger(stepIndex) ? stepIndex : current.stepIndex;
      const stepStarted = Date.now();
      const label = `Step ${index + 1} of ${wf.steps.length}: ${tool}`;
      update({ status: 'running', summary: label });
      // A slow site should look slow, not stuck: show how long this step has been waiting.
      const beat = setInterval(() => {
        if (current?.status === 'running') update({ summary: `${label} (waiting ${Math.round((Date.now() - stepStarted) / 1000)} s)` });
      }, HEARTBEAT_MS);
      let env = checkStep(`${PANEL_SESSION}-v`, tool, stepArgs)
        ?? await executeStep(startAction, tool, stepArgs, { allowedOrigins, onStart: (c) => { inFlight = c; } });
      // A consequential step waits here for the person's decision in the side
      // panel; the extension holds each call up to 20 s while it is pending.
      const until = Date.now() + APPROVAL_WAIT_TOTAL_MS;
      const waitStarted = Date.now();
      let waited = false;
      while (env.error?.code === 'USER_CONFIRMATION_REQUIRED' && env.approvalId && Date.now() < until && !controller.signal.aborted) {
        waited = true;
        update({ status: 'awaiting_approval', summary: `Step ${index + 1}: approve "${env.summary}" in the side panel.` });
        env = await executeStep(startAction, tool, { ...stepArgs, approvalId: env.approvalId }, { allowedOrigins, onStart: (c) => { inFlight = c; } });
      }
      clearInterval(beat);
      inFlight = null;
      // Time spent waiting for the person never counts toward the run's limit.
      if (waited) env = { ...env, evidence: { ...env.evidence, waitedForPersonMs: Date.now() - waitStarted } };
      sessionLog.write(stepLogEntry(wf, tool, stepArgs, env, Date.now() - stepStarted));
      current.steps.push({ index, tool, ok: env.ok, code: env.error?.code ?? null, likelyCause: env.evidence?.likelyCause ?? null, summary: env.summary });
      current.stepIndex = index + 1;
      return env;
    };

    const runOnce = async (setParams, setStartAt) => {
      const setStarted = new Date().toISOString();
      const history = workflows.runHistory(wf);
      let out;
      try {
        out = await workflows.run(wf, { params: setParams, startAt: setStartAt, execute, signal: controller.signal, history, capture });
        history.save();
      } catch (err) {
        out = { ok: false, state: 'failed', summary: err.message, error: { code: err.code || 'INTERNAL', message: err.message }, evidence: { stoppedAt: setStartAt } };
      }
      service.recordRun({ wf, result: out, params: setParams, startedAt: setStarted });
      return out;
    };

    if (batch) {
      const result = await service.pro.runBulk({
        wf,
        paramSets: batch.paramSets,
        labels: batch.labels,
        // Where each set resumes ("Re-run failed", lastBatch.resumeByIndex); absent on a first run, so every set starts at step 1.
        resume: batch.resume,
        onError: 'continue',
        signal: controller.signal,
        onSet: ({ index }) => {
          current.batch.index = index;
          current.steps = [];
          current.stepIndex = 0;
          update({ summary: `Set ${index + 1} of ${batch.paramSets.length}` });
        },
        onSetDone: ({ ok }) => {
          if (ok) current.batch.done += 1;
          else current.batch.failed += 1;
        },
        // "Re-run failed" probes the failed step's target before resuming there,
        // as a real wait_for_state; a page that has moved starts at the
        // navigation anchor, and with no anchor the set fails without acting (A6-09).
        resumeStart: ({ plan, params: setParams }) => probeResume({
          wf, plan, params: setParams, execute, allowedOrigins: wf.origins,
        }),
        runOnce: (setParams, setStartAt) => runOnce(setParams, setStartAt ?? 0),
      });
      const runs = result.evidence?.runs ?? [];
      lastBatch = {
        workflow: wf.name,
        paramSets: batch.paramSets,
        labels: batch.labels,
        unfinished: batch.paramSets.map((_, i) => i).filter((i) => !runs.some((r) => r.index === i && r.ok)),
        // Where each set may resume when the person presses "Re-run failed" (0.6.0):
        // the plan a probe proves before it is used (A6-09).
        resumeByIndex: Object.fromEntries(runs.filter((r) => !r.ok).map((r) => [r.index, resumePlan(wf, r)])),
      };
      // What the person needs to find each problem: step, cause, screenshot. Never values.
      const attention = runs.filter((r) => !r.ok).map((r) => ({
        label: r.label ?? `#${r.index + 1}`,
        code: r.code,
        step: r.failedStep?.number ?? null,
        tool: r.failedStep?.tool ?? null,
        target: r.failedStep?.target ?? null,
        cause: r.failedStep?.likelyCause ?? null,
        screenshot: r.failedStep?.screenshot ?? null,
      }));
      update({
        status: result.ok ? 'completed' : controller.signal.aborted ? 'cancelled' : 'failed',
        summary: result.summary,
        code: result.error?.code ?? null,
        nextAction: lastBatch.unfinished.length ? `${lastBatch.unfinished.length} set(s) did not complete. "Re-run failed" runs just those, from the step that failed where the page allows it.` : null,
        canContinueFrom: null,
        batch: { ...current.batch, attention, report: result.evidence?.report ?? null, canRerun: lastBatch.unfinished.length > 0 },
        finishedAt: new Date().toISOString(),
      });
      const lastRuns = readLastRuns();
      lastRuns[wf.name] = {
        at: new Date().toISOString(),
        ok: result.ok,
        code: result.error?.code ?? null,
        stoppedAt: null,
        completedSteps: 0,
        totalSteps: wf.steps.length,
        summary: result.summary,
      };
      writeLastRuns(lastRuns);
      log('panel_batch_finished',{ workflow: wf.name, done: result.evidence?.completedRuns ?? 0, sets: batch.paramSets.length });
      sessionLog.write({ kind: 'workflow_run', workflow: wf.name, version: wf.version, params: Object.keys(wf.params), batch: batch.paramSets.length, ...describeResult(result) });
      notifyFinished(wf.name, result);
      return;
    }

    const result = await runOnce(params, startAt);

    const stoppedAt = result.evidence?.stoppedAt ?? null;
    const code = result.error?.code ?? null;
    const needsPerson = code === 'USER_ACTION_REQUIRED';
    const lastRuns = readLastRuns();
    lastRuns[wf.name] = {
      at: new Date().toISOString(),
      ok: result.ok,
      code,
      stoppedAt,
      completedSteps: result.evidence?.completedSteps ?? 0,
      totalSteps: wf.steps.length,
      summary: result.summary,
    };
    writeLastRuns(lastRuns);
    update({
      status: result.ok ? 'completed' : needsPerson ? 'needs_user' : code === 'CANCELLED' ? 'cancelled' : 'failed',
      summary: result.summary,
      code,
      nextAction: needsPerson
        ? `Do step ${stoppedAt + 1} yourself in the workflow's tab, then press Continue.`
        : result.nextAction ?? null,
      canContinueFrom: needsPerson && stoppedAt + 1 < wf.steps.length ? stoppedAt + 1 : null,
      finishedAt: new Date().toISOString(),
    });
    log('panel_run_finished', { workflow: wf.name, ok: result.ok, code });
    sessionLog.write({ kind: 'workflow_run', workflow: wf.name, version: wf.version, params: Object.keys(params), ...describeResult(result) });
  }

  /** "5 of 5 done" / "3 of 5 done, 2 need attention": counts only. */
  function notifyFinished(name, result) {
    const ev = result?.evidence ?? {};
    const attention = (ev.paramSets ?? 0) - (ev.completedRuns ?? 0);
    const message = `${ev.completedRuns ?? 0} of ${ev.paramSets ?? 0} done${attention ? `, ${attention} need attention` : ''}.`;
    startAction('notify', { title: `BrowserZap: "${name}" finished`, message }, 5_000).promise.catch(() => {});
  }

  function busy(profile) {
    if (current && ['running', 'awaiting_approval'].includes(current.status)) {
      const elsewhere = current.profile !== profile ? ' in another Chrome profile' : '';
      return { ok: false, error: { code: 'TAB_BUSY', message: `"${current.workflow}" is still running${elsewhere}. Wait or cancel it first.` } };
    }
    return null;
  }

  /** Pro gate for batches, answered as a panel error. */
  function batchGate() {
    const gate = service.proGate(`${PANEL_SESSION}-batch`, 'workflow.bulk');
    return gate ? { ok: false, error: gate.error, data: { summary: gate.summary } } : null;
  }

  /** Handle one side-panel request. Never throws. */
  async function handle(op, args = {}, { profile = null } = {}) {
    try {
      switch (op) {
        case 'list': {
          const plan = currentPlan();
          const device = getDevice();
          const run = current && current.profile === profile ? publicRun(current) : null;
          return {
            ok: true,
            data: {
              workflows: workflows.list(),
              plan: {
                plan: plan.plan,
                status: plan.licenseStatus,
                limits: plan.limits,
                features: plan.features,
                licenseId: plan.licenseId ?? null,
                expiresAt: plan.expiresAt ?? null,
                notice: plan.notice ?? null,
                reason: plan.reason ?? null,
              },
              device: { short: shortId(device.id), createdAt: device.createdAt ?? null },
              lastRuns: readLastRuns(),
              run,
            },
          };
        }
        case 'licence_activate': {
          // The token is never logged, echoed, or written when it is invalid.
          const token = typeof args.token === 'string' ? args.token.trim() : '';
          if (!token) return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'Paste a licence token first.' } };
          const result = activateLicense(token);
          if (result.status === 'invalid') {
            return { ok: false, error: { code: 'INVALID_LICENCE', message: result.reason || 'That licence was not accepted.' } };
          }
          // A token bound to another install must not stay on this one.
          const plan = currentPlan();
          if (plan.plan === 'free' && plan.reason === 'this licence is bound to a different device') {
            removeLicense();
            return {
              ok: false,
              error: {
                code: 'WRONG_DEVICE',
                message: `That licence belongs to another install (device ${shortId(getDevice().id)}). Ask for one bound to this device.`,
              },
            };
          }
          log('licence_activated', { plan: plan.plan, status: plan.licenseStatus });
          return { ok: true, data: { plan } };
        }
        case 'licence_remove':
          removeLicense();
          log('licence_removed', {});
          return { ok: true, data: { plan: currentPlan() } };
        case 'get':
          return { ok: true, data: { workflow: workflows.load(String(args.name)) } };
        case 'run_batch': {
          const blocked = busy(profile) ?? batchGate();
          if (blocked) return blocked;
          const wf = workflows.load(String(args.name));
          const { paramSets, labels } = parseParamSets(args.text, wf);
          paramSets.forEach((set, i) => {
            try {
              workflows.resolveParams(wf, set);
            } catch (err) {
              throw Object.assign(new Error(`Row ${i + 1}: ${err.message}`), { code: err.code });
            }
          });
          runWorkflow(wf, {}, 0, profile, { paramSets, labels }).catch((err) => log('panel_run_error', { message: err.message }));
          return { ok: true, data: { runId: current.runId, sets: paramSets.length } };
        }
        case 'rerun_failed': {
          const blocked = busy(profile) ?? batchGate();
          if (blocked) return blocked;
          if (!lastBatch || lastBatch.unfinished.length === 0) {
            return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'There are no failed sets to run again (they are kept until the bridge restarts).' } };
          }
          const wf = workflows.load(lastBatch.workflow);
          const paramSets = lastBatch.unfinished.map((i) => lastBatch.paramSets[i]);
          const labels = lastBatch.unfinished.map((i) => lastBatch.labels[i] ?? `#${i + 1}`);
          const resume = lastBatch.unfinished.map((i) => lastBatch.resumeByIndex?.[i] ?? null);
          runWorkflow(wf, {}, 0, profile, { paramSets, labels, resume }).catch((err) => log('panel_run_error', { message: err.message }));
          return { ok: true, data: { runId: current.runId, sets: paramSets.length } };
        }
        case 'run':
        case 'continue': {
          const blocked = busy(profile);
          if (blocked) return blocked;
          const wf = workflows.load(String(args.name));
          const params = args.params && typeof args.params === 'object' ? args.params : {};
          workflows.resolveParams(wf, params); // refuse bad input before anything runs
          const startAt = op === 'continue' ? Number(args.startAt) : 0;
          if (!Number.isInteger(startAt) || startAt < 0 || startAt >= wf.steps.length) {
            return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'There is no step to continue from.' } };
          }
          runWorkflow(wf, params, startAt, profile).catch((err) => log('panel_run_error', { message: err.message }));
          return { ok: true, data: { runId: current.runId } };
        }
        case 'cancel':
          // A side panel cancels only a run it started.
          if (current && current.profile === profile) current.controller.abort();
          return { ok: true, data: {} };
        case 'save': {
          const { gate, wf } = service.saveWorkflow(`${PANEL_SESSION}-save`, args.definition ?? {}, args.overwrite === true);
          if (gate) return { ok: false, error: gate.error, data: { summary: gate.summary } };
          return { ok: true, data: { workflow: workflows.summaryOf(wf) } };
        }
        case 'delete':
          workflows.remove(String(args.name));
          return { ok: true, data: {} };
        case 'feedback_submit': {
          // Comment mode (docs/COMMENT_MODE.md): stored on this device for the agent's feedback_get.
          // Addressed to an agent that has gone? Then "any agent" (session null), never an id nobody can read.
          const asked = args.batch && typeof args.batch.session === 'string' ? args.batch.session : null;
          const live = asked ? isSessionLive(asked) : false;
          const saved = feedback.saveBatch(live ? args.batch : { ...args.batch, session: null });
          log('feedback_saved', { batch: saved.id, comments: saved.count, live });
          // Wake a waiting feedback_wait now instead of on its next poll.
          onFeedback(live ? asked : null);
          return { ok: true, data: { batchId: saved.id, count: saved.count, session: live ? asked : null, live } };
        }
        default:
          return { ok: false, error: { code: 'INVALID_ARGUMENT', message: `Unknown panel request "${op}".` } };
      }
    } catch (err) {
      return { ok: false, error: { code: err.code || 'INTERNAL', message: err.message } };
    }
  }

  function close() {
    current?.controller?.abort();
    actions.failAll('CANCELLED', 'The bridge is shutting down.');
  }

  return { session: PANEL_SESSION, sessionName: PANEL_SESSION_NAME, socket, handle, close };
}

module.exports = { createPanelRunner, PANEL_SESSION };
