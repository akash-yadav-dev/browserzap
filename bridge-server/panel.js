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
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { currentPlan } = require('./entitlements');
const workflows = require('./workflows');
const { MCP_TOOLS, validateArguments } = require('./tools');
const { errorEnvelope, executeStep } = require('./executor');
const { createWorkflowService } = require('./workflow-service');
const { createSessionLog, describeArgs, describeResult } = require('./session-log');

const PANEL_SESSION = 'panel';
const PANEL_SESSION_NAME = 'BrowserZap workflows';
const STEP_DEADLINE_MS = 45_000;
const APPROVAL_WAIT_TOTAL_MS = 5 * 60_000;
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
 * @param {(msg: object, socket: object) => boolean} io.deliver  send an action for the panel session; false if no extension
 * @param {(msg: object) => void} io.toExtension                  send a panel_event / cancel to the extension
 * @param {(event: string, fields?: object) => void} [io.log]
 */
function createPanelRunner({ deliver, toExtension, log = () => {} }) {
  const service = createWorkflowService({ log });
  const sessionLog = createSessionLog({ session: PANEL_SESSION, client: () => 'side panel' });
  const pending = new Map();
  let nextId = 0;
  let current = null;

  /** Stands in for an agent's WebSocket: the bridge routes the panel session's results here. */
  const socket = {
    readyState: OPEN,
    send(data) {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg?.type !== 'result' || !pending.has(msg.id)) return;
      const { resolve, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      resolve(msg);
    },
  };

  function startAction(action, params) {
    const id = `${PANEL_SESSION}-${++nextId}`;
    let cancel = () => {};
    const promise = new Promise((resolve, reject) => {
      const fail = (code, message) => reject(Object.assign(new Error(message), { code }));
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        toExtension({ type: 'cancel', id, session: PANEL_SESSION });
        fail('TIMEOUT', `No result from the browser within ${STEP_DEADLINE_MS / 1000} s.`);
      }, STEP_DEADLINE_MS);
      pending.set(id, { resolve, timer });
      cancel = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        toExtension({ type: 'cancel', id, session: PANEL_SESSION });
        fail('CANCELLED', 'Cancelled from the side panel.');
      };
      const sent = deliver({ type: 'action', action, id, session: PANEL_SESSION, params }, socket);
      if (!sent) {
        pending.delete(id);
        clearTimeout(timer);
        fail('BRIDGE_DISCONNECTED', 'The BrowserZap extension is not connected to the bridge.');
      }
    });
    return { id, promise, cancel: () => cancel() };
  }

  function publicRun(run) {
    if (!run) return null;
    const { controller: _c, ...rest } = run;
    return rest;
  }

  function update(patch) {
    Object.assign(current, patch, { updatedAt: new Date().toISOString() });
    toExtension({ type: 'panel_event', event: 'run_update', data: publicRun(current) });
  }

  async function runWorkflow(wf, params, startAt) {
    const controller = new AbortController();
    current = {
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
    };
    update({});
    let inFlight = null;
    controller.signal.addEventListener('abort', () => inFlight?.cancel());

    const execute = async (tool, stepArgs, { allowedOrigins }) => {
      const index = current.stepIndex;
      const stepStarted = Date.now();
      update({ status: 'running', summary: `Step ${index + 1} of ${wf.steps.length}: ${tool}` });
      const problem = validateArguments(MCP_TOOLS.find((t) => t.name === tool), stepArgs);
      let env = problem
        ? errorEnvelope(`${PANEL_SESSION}-v`, 'INVALID_ARGUMENT', `${problem} (after filling in parameters)`)
        : await executeStep(startAction, tool, stepArgs, { allowedOrigins, onStart: (c) => { inFlight = c; } });
      // A consequential step waits here for the person's decision in the side
      // panel; the extension holds each call up to 20 s while it is pending.
      const until = Date.now() + APPROVAL_WAIT_TOTAL_MS;
      while (env.error?.code === 'USER_CONFIRMATION_REQUIRED' && env.approvalId && Date.now() < until && !controller.signal.aborted) {
        update({ status: 'awaiting_approval', summary: `Step ${index + 1}: approve "${env.summary}" in the side panel.` });
        env = await executeStep(startAction, tool, { ...stepArgs, approvalId: env.approvalId }, { allowedOrigins, onStart: (c) => { inFlight = c; } });
      }
      inFlight = null;
      sessionLog.write({ kind: 'workflow_step', workflow: wf.name, tool, traceId: env.traceId, args: describeArgs(stepArgs), ...describeResult(env), ms: Date.now() - stepStarted });
      current.steps.push({ index, tool, ok: env.ok, code: env.error?.code ?? null, summary: env.summary });
      current.stepIndex = index + 1;
      return env;
    };

    const startedAt = current.startedAt;
    let result;
    try {
      result = await workflows.run(wf, { params, startAt, execute, signal: controller.signal });
    } catch (err) {
      result = { ok: false, state: 'failed', summary: err.message, error: { code: err.code || 'INTERNAL', message: err.message }, evidence: { stoppedAt: startAt } };
    }
    service.recordRun({ wf, result, params, startedAt });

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

  /** Handle one side-panel request. Never throws. */
  async function handle(op, args = {}) {
    try {
      switch (op) {
        case 'list': {
          const plan = currentPlan();
          return { ok: true, data: { workflows: workflows.list(), plan: { plan: plan.plan, limits: plan.limits }, lastRuns: readLastRuns(), run: publicRun(current) } };
        }
        case 'get':
          return { ok: true, data: { workflow: workflows.load(String(args.name)) } };
        case 'run':
        case 'continue': {
          if (current && ['running', 'awaiting_approval'].includes(current.status)) {
            return { ok: false, error: { code: 'TAB_BUSY', message: `"${current.workflow}" is still running. Wait or cancel it first.` } };
          }
          const wf = workflows.load(String(args.name));
          const params = args.params && typeof args.params === 'object' ? args.params : {};
          workflows.resolveParams(wf, params); // refuse bad input before anything runs
          const startAt = op === 'continue' ? Number(args.startAt) : 0;
          if (!Number.isInteger(startAt) || startAt < 0 || startAt >= wf.steps.length) {
            return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'There is no step to continue from.' } };
          }
          runWorkflow(wf, params, startAt).catch((err) => log('panel_run_error', { message: err.message }));
          return { ok: true, data: { runId: current.runId } };
        }
        case 'cancel':
          current?.controller.abort();
          return { ok: true, data: {} };
        case 'save': {
          const { gate, wf } = service.saveWorkflow(`${PANEL_SESSION}-save`, args.definition ?? {}, args.overwrite === true);
          if (gate) return { ok: false, error: gate.error, data: { summary: gate.summary } };
          return { ok: true, data: { workflow: workflows.summaryOf(wf) } };
        }
        case 'delete':
          workflows.remove(String(args.name));
          return { ok: true, data: {} };
        default:
          return { ok: false, error: { code: 'INVALID_ARGUMENT', message: `Unknown panel request "${op}".` } };
      }
    } catch (err) {
      return { ok: false, error: { code: err.code || 'INTERNAL', message: err.message } };
    }
  }

  function close() {
    current?.controller?.abort();
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  return { session: PANEL_SESSION, sessionName: PANEL_SESSION_NAME, socket, handle, close };
}

module.exports = { createPanelRunner, PANEL_SESSION };
