'use strict';

/**
 * BrowserZap — the workflow tools of one MCP session (docs/WORKFLOWS.md).
 *
 * workflow_record, _save, _list, _get, _delete, _history, _reports, _run and _status: the recording in progress, the
 * runs started with `background: true`, and a workflow run itself. It was the workflow part of mcp-server.js and
 * moved here unchanged. Every step of a run goes through `executeTool` (mcp-server.js), the one path a live call
 * takes, so a replayed step gets exactly the checks a live call gets; this module never talks to the extension directly.
 *
 * State, one set per `createWorkflowTools` call: the active recording (in memory only), and the
 * background-run registry (parameter values stay in memory).
 */

const { errorEnvelope, okEnvelope } = require('./executor');
const { STATUS_DEADLINE_MS } = require('./limits');
const { createWorkflowService, checkStep, stepLogEntry } = require('./workflow-service');
const { describeResult } = require('./session-log');
const workflows = require('./workflows');
const { createRunRegistry, compactBatch, probeResume, RunError } = require('./background-runs');

const { WorkflowError, Recorder } = workflows;

/**
 * @param {object} options
 * @param {string} options.session this MCP server's session id
 * @param {*} options.log (event, fields) -> void
 * @param {{ write: (entry: object) => void }} options.sessionLog
 * @param {string[]|null} options.allowedOrigins BROWSERZAP_ALLOWED_ORIGINS
 * @param {Function} options.executeTool the one path for live calls and workflow steps (mcp-server.js)
 * @param {Function} options.waitForPerson a step that needs the person waits for them (person-wait.js)
 * @param {Function} options.startAction sends an action to the extension (the action client)
 * @param {Map<unknown, { cancel: () => void }>} options.inflightByRequest JSON-RPC request id -> in-flight call
 * @param {() => boolean} options.stdinClosed whether the client closed stdin (the server exits once runs finish)
 * @param {() => void} options.shutdown
 */
function createWorkflowTools({
  session: SESSION_ID, log, sessionLog, allowedOrigins: ALLOWED_ORIGINS, executeTool, waitForPerson, startAction, inflightByRequest,
  stdinClosed, shutdown,
}) {
  /** The active recording for this MCP session, if any. In memory only. */
  let recorder = null;
  // The person configures this outside tool arguments, before the MCP process starts.
  const allowRecordedDefaults = process.env.BROWSERZAP_ALLOW_RECORDED_DEFAULTS === '1';

  /** History and reports: shared with the side-panel runner. */
  const service = createWorkflowService({ log });
  const { archive, saveWorkflow } = service;

  function fromWorkflowError(traceId, err) {
    if (err instanceof WorkflowError) return errorEnvelope(traceId, err.code, err.message, err.nextAction);
    log('workflow_internal', { message: err.message });
    return errorEnvelope(traceId, 'INTERNAL', `Workflow error: ${err.message}`);
  }

  async function workflowTool(requestId, traceId, toolName, args, progress) {
    try {
      switch (toolName) {
        case 'workflow_record': return recordTool(traceId, args);
        case 'workflow_save': {
          const { wf } = saveWorkflow(traceId, args, args.overwrite === true);
          return okEnvelope(traceId, `Saved "${wf.name}" v${wf.version}: ${wf.steps.length} step(s) on ${wf.origins.join(', ')}.`,
            { workflow: workflows.summaryOf(wf) });
        }
        case 'workflow_list': {
          const saved = workflows.list();
          return okEnvelope(traceId, `${saved.length} saved workflow(s).`, {
            workflows: saved,
          });
        }
        case 'workflow_get': {
          const wf = workflows.load(args.name);
          return okEnvelope(traceId, `"${wf.name}" v${wf.version}: ${wf.steps.length} step(s).`, { workflow: wf });
        }
        case 'workflow_delete': {
          workflows.remove(args.name);
          return okEnvelope(traceId, `Deleted "${args.name}". Its versions stay in the history and can be restored.`);
        }
        case 'workflow_history': {
          if (args.restoreVersion !== undefined) {
            const wf = archive.restore(args.name, args.restoreVersion);
            return okEnvelope(traceId, `Restored version ${args.restoreVersion} of "${args.name}" as v${wf.version}.`, { workflow: workflows.summaryOf(wf) });
          }
          const versions = archive.versions(args.name);
          if (versions.length === 0 && !workflows.exists(args.name)) {
            return errorEnvelope(traceId, 'WORKFLOW_NOT_FOUND', `No workflow or history named "${args.name}".`);
          }
          return okEnvelope(traceId, `${versions.length} saved version(s) of "${args.name}".`, { versions });
        }
        case 'workflow_reports': {
          if (args.id !== undefined) {
            const report = archive.report(args.id);
            if (!report) return errorEnvelope(traceId, 'INVALID_ARGUMENT', `No report "${args.id}".`, 'Call workflow_reports without id to list them.');
            return okEnvelope(traceId, report.summary ?? `Report ${args.id}.`, { report, path: archive.reportPath(args.id) });
          }
          const reports = archive.reports({ name: args.name, limit: args.limit ?? 20 });
          return okEnvelope(traceId, `${reports.length} run report(s).`, { reports });
        }
        case 'workflow_run': return await runTool(requestId, traceId, args, progress);
        case 'workflow_status': return statusOfRuns(traceId, args);
        default: return errorEnvelope(traceId, 'INVALID_ARGUMENT', `Unknown tool ${toolName}`);
      }
    } catch (err) {
      if (err instanceof RunError) return errorEnvelope(traceId, err.code, err.message, err.nextAction);
      return fromWorkflowError(traceId, err);
    }
  }

  function recordTool(traceId, args) {
    switch (args.action) {
      case 'start': {
        if (!args.name) return errorEnvelope(traceId, 'INVALID_ARGUMENT', 'arguments.name is required to start recording');
        if (recorder) {
          return errorEnvelope(traceId, 'INVALID_ARGUMENT', `Already recording "${recorder.name}".`,
            'Call workflow_record with action "stop" or "discard" first.');
        }
        if (workflows.exists(args.name) && args.overwrite !== true) {
          return errorEnvelope(traceId, 'INVALID_ARGUMENT', `A workflow named "${args.name}" already exists.`,
            'Pass overwrite: true to record a new version, or choose another name.');
        }
        recorder = new Recorder({
          name: args.name, description: args.description, overwrite: args.overwrite === true, retainValues: allowRecordedDefaults,
        });
        return okEnvelope(traceId,
          `Recording "${args.name}". Successful navigate, click, fill, select, key, scroll and wait calls are added until you stop.`,
          { recording: recorder.status() });
      }
      case 'status':
        return okEnvelope(traceId, recorder ? `Recording "${recorder.name}": ${recorder.steps.length} step(s).` : 'Not recording.',
          { recording: recorder ? recorder.status() : null });
      case 'discard': {
        const name = recorder?.name;
        recorder = null;
        return okEnvelope(traceId, name ? `Discarded the recording of "${name}".` : 'Nothing was being recorded.');
      }
      case 'stop': {
        if (!recorder) return errorEnvelope(traceId, 'INVALID_ARGUMENT', 'Nothing is being recorded.', 'Start with workflow_record action "start".');
        if (args.keepValues === true && !allowRecordedDefaults) {
          return errorEnvelope(traceId, 'INVALID_ARGUMENT',
            'Saving recorded values is disabled. The recording is still active.',
            'Stop without keepValues to save parameters, or discard the recording. Only the person should enable BROWSERZAP_ALLOW_RECORDED_DEFAULTS=1 in the MCP environment.');
        }
        const definition = recorder.definition({ keepValues: args.keepValues === true });
        const { wf } = saveWorkflow(traceId, definition, recorder.overwrite);
        recorder = null;
        const params = Object.keys(wf.params);
        return okEnvelope(traceId,
          `Saved "${wf.name}" v${wf.version}: ${wf.steps.length} step(s)` +
          `${params.length ? `, parameters: ${params.join(', ')}` : ''}.`,
          { workflow: workflows.summaryOf(wf) });
      }
      default:
        return errorEnvelope(traceId, 'INVALID_ARGUMENT', `Unknown recording action ${args.action}`);
    }
  }

  async function runTool(requestId, traceId, args, progress) {
    if (args.paramSets !== undefined || args.background === true || args.rerunFailed !== undefined) {
      if (args.paramSets !== undefined && args.params !== undefined) {
        return errorEnvelope(traceId, 'INVALID_ARGUMENT', 'Give either params or paramSets, not both.');
      }
    }
    const running = backgroundRuns.active();
    if (running) {
      return errorEnvelope(traceId, 'TAB_BUSY', `A background run of "${running.workflow}" (${running.runId}) is still going.`,
        `Call workflow_status with runId "${running.runId}" (cancel: true stops it).`);
    }
    if (args.rerunFailed !== undefined) return rerunFailedTool(traceId, args);
    const wf = args.version !== undefined ? archive.readVersion(args.name, args.version) : workflows.load(args.name);

    if (args.background === true) {
      if (args.startAt !== undefined || args.approvalId !== undefined) {
        return errorEnvelope(traceId, 'INVALID_ARGUMENT', 'A background run starts at step 1; continue a stopped set in the foreground.');
      }
      const paramSets = args.paramSets ?? [args.params ?? {}];
      // Refuse a bad set now, while the agent is still listening.
      paramSets.forEach((set, i) => {
        try {
          workflows.resolveParams(wf, set);
        } catch (err) {
          throw new WorkflowError(err.code, `Parameter set ${i + 1}: ${err.message}`, err.nextAction);
        }
      });
      const job = backgroundRuns.start({ wf, paramSets, labels: args.labels ?? [], onError: args.onError ?? 'continue' });
      return okEnvelope(traceId,
        `Started "${wf.name}" for ${paramSets.length} parameter set(s) in the background (${job.runId}). ` +
        'It runs unattended; you can end your turn.',
        { runId: job.runId },
        { paramSets: paramSets.length });
    }

    // One controller for the whole run; cancelling also cancels the step in flight.
    const controller = new AbortController();
    let current = null;
    inflightByRequest.set(requestId, { cancel: () => { controller.abort(); current?.cancel(); } });
    let currentStep = '';
    progress.heartbeat(() => `workflow_run "${wf.name}"${currentStep}`);
    try {
      const result = await runBatchOrOnce({
        wf,
        params: args.params ?? {},
        paramSets: args.paramSets,
        labels: args.labels ?? [],
        onError: args.onError ?? 'continue',
        startAt: args.startAt ?? 0,
        approvalId: args.approvalId,
        signal: controller.signal,
        onCall: (c) => { current = c; },
        // One run with someone there: a step that needs the person waits for them. A batch runs unattended and does not.
        waitWith: args.paramSets === undefined ? { cancelled: () => controller.signal.aborted, progress } : null,
        onStep: ({ index, tool, retry }) => {
          currentStep = `, step ${index + 1} of ${wf.steps.length} (${tool}${retry ? `, retry ${retry}` : ''})`;
          progress.send(`Step ${index + 1} of ${wf.steps.length}: ${tool}${retry ? ` (retry ${retry})` : ''}`);
        },
        onSet: ({ index, total, label }) => progress.send(`Parameter set ${index + 1} of ${total}${label ? ` (${label})` : ''}`),
      });
      if (args.paramSets !== undefined) notifyFinished(wf.name, result);
      return { traceId, ...result };
    } finally {
      inflightByRequest.delete(requestId);
    }
  }

  /**
   * One workflow run, or one per parameter set. Shared by foreground and
   * background runs: every step goes through executeTool, and a step that
   * finally fails leaves a screenshot of the page behind (local, the same
   * redaction as screenshot_capture).
   */
  async function runBatchOrOnce({
    wf, params, paramSets, labels, onError, startAt = 0, approvalId, signal, resume = [],
    onCall = () => {}, onStep = () => {}, onSet = () => {}, onSetDone = () => {}, waitWith = null,
  }) {
    const execute = async (tool, stepArgs, { allowedOrigins }) => {
      const invalid = checkStep(SESSION_ID, tool, stepArgs);
      if (invalid) return invalid;
      const stepStarted = Date.now();
      const execOptions = { allowedOrigins, onStart: onCall };
      const first = await executeTool(tool, stepArgs, execOptions);
      let { env } = first;
      if (waitWith) {
        const waited = await waitForPerson(first, { tool, args: stepArgs, execOptions, ...waitWith });
        // A field the person typed counts as done only when it holds something now; otherwise the run stops here as before.
        if (!waited.byPerson || (waited.env.ok && waited.env.evidence?.fieldFilled === true)) env = waited.env;
      }
      onCall(null);
      log('workflow_step', { workflow: wf.name, tool, ok: env.ok, code: env.error?.code, ms: Date.now() - stepStarted });
      sessionLog.write(stepLogEntry(wf, tool, stepArgs, env, Date.now() - stepStarted));
      return env;
    };
    const capture = async () => {
      const { env } = await executeTool('screenshot_capture', {}, { allowedOrigins: ALLOWED_ORIGINS });
      return env.ok ? env.screenshotPath ?? null : null;
    };
    const runOnce = async (setParams, first, setStartAt = 0) => {
      const startedAt = new Date().toISOString();
      const history = workflows.runHistory(wf);
      const result = await workflows.run(wf, {
        history,
        onStep,
        params: setParams,
        startAt: setStartAt || (first ? startAt : 0),
        approvalId: first ? approvalId : undefined,
        execute,
        capture,
        allowedOrigins: ALLOWED_ORIGINS,
        signal,
      });
      history.save();
      service.recordRun({ wf, result, params: setParams, startedAt });
      return result;
    };
    if (paramSets === undefined) return runOnce(params, true, startAt);
    let first = true;
    return archive.runBulk({
      wf,
      paramSets,
      labels,
      onError,
      signal,
      resume,
      // A resume at the failed step is probed first, as a real wait_for_state
      // through executeTool; the page has moved, so the set starts at the
      // navigation anchor instead (A6-09). With no anchor it fails without acting.
      resumeStart: ({ plan, params: setParams }) => probeResume({
        wf, plan, params: setParams, execute, allowedOrigins: ALLOWED_ORIGINS,
      }),
      onSet,
      onSetDone,
      // A re-run of the sets that failed resumes at the step that failed where
      // the page allows it (0.6.0), instead of starting every set at step 1.
      runOnce: (setParams, setStartAt) => {
        const r = runOnce(setParams, first, setStartAt ?? 0);
        first = false;
        return r;
      },
    });
  }

  /** Runs started with background: true. Their parameter values stay in memory only. */
  let pendingNotices = 0;
  const backgroundRuns = createRunRegistry({
    execute: (job) => runBatchOrOnce({
      wf: job.wf,
      paramSets: job.paramSets,
      labels: job.labels,
      onError: job.onError,
      resume: job.resume,
      signal: job.controller.signal,
      onCall: (c) => { job.call = c; },
      onStep: ({ index }) => backgroundRuns.progress(job, { stepIndex: index }),
      onSet: ({ index }) => backgroundRuns.progress(job, { setIndex: index }),
      onSetDone: ({ ok }) => backgroundRuns.progress(job, { setOk: ok }),
    }),
    onFinish: (job) => {
      log('background_run_finished', { runId: job.runId, workflow: job.workflow, done: job.done, failed: job.failed, state: job.state });
      sessionLog.write({ kind: 'workflow_run', workflow: job.workflow, version: job.version, background: true, ...describeResult(job.result) });
      // The action client waits for the session before sending. Keep it alive through
      // the bounded notify call, including when stdin closes during that wait.
      pendingNotices++;
      notifyFinished(job.workflow, job.result).finally(() => {
        pendingNotices--;
        if (stdinClosed() && !backgroundRuns.active() && !pendingNotices) shutdown();
      });
    },
  });

  /**
   * "5 of 5 done" / "3 of 5 done, 2 need attention" as a Chrome notification
   * when a batch finishes: counts only, never values or labels.
   */
  async function notifyFinished(workflow, result) {
    const ev = result?.evidence ?? {};
    if (!Number.isInteger(ev.paramSets)) return;
    const attention = ev.paramSets - (ev.completedRuns ?? 0);
    const message = `${ev.completedRuns ?? 0} of ${ev.paramSets} done${attention ? `, ${attention} need attention` : ''}.`;
    await startAction('notify', { title: `BrowserZap: "${workflow}" finished`, message }, STATUS_DEADLINE_MS).promise.catch(() => {});
  }

  function statusOfRuns(traceId, args) {
    if (args.runId === undefined) {
      const runs = backgroundRuns.list();
      return okEnvelope(traceId, runs.length ? runs.map((job) => backgroundRuns.line(job)).join(' ') : 'No background runs in this session.',
        { runs: runs.map((job) => ({ runId: job.runId, workflow: job.workflow, state: job.state })) });
    }
    const job = args.cancel === true ? backgroundRuns.cancel(args.runId) : backgroundRuns.get(args.runId);
    if (args.cancel === true && job.state === 'running') job.call?.cancel?.();
    const payload = { runId: job.runId, runState: job.state };
    if (job.result) {
      const compact = compactBatch(job.result);
      payload.result = compact;
      if (compact.report) payload.reportPath = archive.reportPath(compact.report);
    }
    const unfinished = job.total - job.done;
    const next = job.state === 'running'
      ? (args.cancel === true ? 'Cancelling: the step in flight stops. Call workflow_status again to see where it stopped.' : 'Still running; check again later.')
      : unfinished > 0
        ? `workflow_run with name "${job.workflow}" and rerunFailed: "${job.runId}" repeats the ${unfinished} set(s) that did not complete.`
        : null;
    return { ...okEnvelope(traceId, backgroundRuns.line(job), payload), nextAction: next };
  }

  function rerunFailedTool(traceId, args) {
    const { job: previous, paramSets, labels, resume } = backgroundRuns.failedSets(args.rerunFailed);
    if (previous.workflow !== args.name) {
      return errorEnvelope(traceId, 'INVALID_ARGUMENT', `${previous.runId} ran "${previous.workflow}", not "${args.name}".`);
    }
    if (paramSets.length === 0) return okEnvelope(traceId, `Every set of ${previous.runId} completed; nothing to run again.`);
    const job = backgroundRuns.start({ wf: workflows.load(previous.workflow), paramSets, labels, onError: 'continue', resume });
    const resumed = resume.filter((plan) => plan?.at > 0).length;
    return okEnvelope(traceId,
      `Running the ${paramSets.length} set(s) of ${previous.runId} that did not complete` +
      `${resumed ? `, ${resumed} from the step that failed` : ''}, in the background (${job.runId}).`,
      { runId: job.runId }, { paramSets: paramSets.length, rerunOf: previous.runId });
  }

  /** The recording, if any, hears every call the agent makes (and every step of a composite call). */
  function observe(toolName, args, env) {
    if (recorder) recorder.observe(toolName, args, env);
  }

  /** The person pressed Stop on the page (or took control in the side panel): a background batch stops with the step in flight. */
  function userHandoff() {
    const job = backgroundRuns.cancelActive();
    if (job) {
      job.call?.cancel?.();
      log('background_run_stopped_by_user', { runId: job.runId });
    }
  }

  return { workflowTool, backgroundRuns, hasPendingNotice: () => pendingNotices > 0, recording: () => recorder?.name ?? null, observe, userHandoff };
}

module.exports = { createWorkflowTools };
