/**
 * BrowserZap — workflow runs that carry on while the agent does something else
 * (docs/WORKFLOWS.md §4.9, NEXT_RELEASE_SCOPE P0-5).
 *
 * An agent starts a batch, gets a runId at once and ends its turn; the batch
 * keeps running in this process. `workflow_status` reads one line about it.
 * One run per session at a time: two runs would drive the same tab.
 *
 * Parameter values stay in memory, for "re-run failed", and are never written
 * or returned. What comes back is counts, step numbers, codes and the report id.
 */

'use strict';

const crypto = require('crypto');
const { LIMITS } = require('./limits');
const { resolveParams, substitute } = require('./workflows');

/** Finished runs kept for workflow_status and rerunFailed. */
const MAX_KEPT = 10;

class RunError extends Error {
  constructor(code, message, nextAction = null) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

/** Steps that only read the page: a resume may start at one without a probe. */
const RESUME_WITHOUT_PROBE = new Set(['wait_for_state', 'page_inspect', 'screenshot_capture', 'page_console', 'page_network']);

/** The nearest `browser_navigate` at or before `index`; -1 when there is none. */
function navigationAnchor(wf, index) {
  let found = -1;
  for (let i = 0; i <= index && Array.isArray(wf?.steps) && i < wf.steps.length; i++) {
    if (wf.steps[i].tool === 'browser_navigate') found = i;
  }
  return found;
}

/**
 * Where a set that did not complete may resume (0.6.0). It stays at the failed
 * step when the page has not navigated since the last verified step; otherwise
 * it starts at the nearest navigation anchor at or before the failure. Never
 * step 1 unless that is the anchor.
 */
function resumeAtFor(wf, run) {
  if (!wf || !run || !Number.isInteger(run.stoppedAt)) return 0;
  const checkpoint = Number.isInteger(run.checkpoint) ? run.checkpoint : -1;
  const lastNavigation = navigationAnchor(wf, run.stoppedAt);
  if (checkpoint >= 0 && checkpoint >= lastNavigation) return run.stoppedAt;
  if (lastNavigation >= 0) return lastNavigation;
  return 0;
}

/**
 * A resume: where to start (`at`), the navigation anchor to fall back to when
 * the page has moved (`anchor`, -1 when the workflow has none) and the failed
 * step's own target (`target`), which is what a resume at that step must find
 * actionable before it runs (A6-09). Values are not substituted here: the
 * caller resolves them per parameter set.
 */
function resumePlan(wf, run) {
  const at = resumeAtFor(wf, run);
  const anchor = Number.isInteger(run?.stoppedAt) ? navigationAnchor(wf, run.stoppedAt) : -1;
  const target = wf?.steps?.[at]?.args?.target;
  return { at, anchor, target: at > 0 && target && typeof target === 'object' ? target : null };
}

/**
 * Prove the page is still where a resume at the failed step expects it.
 *
 * A real `wait_for_state { actionable: <the step's target> }` through the
 * normal tool path, bounded by LIMITS.RESUME_PROBE_MS (a poll that ends as
 * soon as the target is ready, never a pause). When it does not hold, the set
 * starts at its navigation anchor instead. With no anchor there is nothing
 * safe to start from, so it throws RESUME_UNVERIFIED: a set is never resumed
 * with a real click on a page nobody checked.
 *
 * Returns the step to start at.
 */
async function probeResume({ wf, plan, params = {}, execute, allowedOrigins = null, timeoutMs = LIMITS.RESUME_PROBE_MS }) {
  const at = plan?.at ?? 0;
  if (!(at > 0) || !execute) return at;
  const tool = wf?.steps?.[at]?.tool;
  let reason;
  if (plan?.target) {
    const target = substitute(plan.target, resolveParams(wf, params));
    const env = await execute('wait_for_state', { actionable: target, timeoutMs }, { allowedOrigins, index: at });
    if (env.ok) return at;
    reason = env.error?.code ?? 'the probe did not hold';
  } else if (tool === 'browser_navigate' || RESUME_WITHOUT_PROBE.has(tool)) {
    return at;
  } else {
    // A key press with no target (Enter, say) acts on whatever has focus:
    // there is nothing to probe, so it is never the first thing a resume does.
    reason = 'the step has no target to check';
  }
  if (plan.anchor >= 0) return plan.anchor;
  throw new RunError(
    'RESUME_UNVERIFIED',
    `The page is not where step ${at + 1} of "${wf.name}" expects it (${reason}), ` +
    'and the workflow has no earlier page load to go back to, so nothing was run.',
    'Open the page the workflow starts on, or save it with a browser_navigate first, then run it from the start.',
  );
}

/** The sets of a batch that did not complete: those with no ok run, including the ones that never ran. */
function unfinishedIndexes(total, runs) {
  const finished = new Map(runs.map((r) => [r.index, r]));
  const indexes = [];
  for (let i = 0; i < total; i++) if (finished.get(i)?.ok !== true) indexes.push(i);
  return indexes;
}

/**
 * What "Re-run failed" needs from a finished batch, or null when every set completed: then nothing of the parameter
 * values is needed again, so the caller keeps none of them (they were only ever held for a re-run).
 */
function keepForRerun({ wf, paramSets, labels, runs }) {
  const unfinished = unfinishedIndexes(paramSets.length, runs);
  if (unfinished.length === 0) return null;
  return {
    workflow: wf.name,
    paramSets,
    labels,
    unfinished,
    // Where each set may resume when the person presses "Re-run failed" (0.6.0): the plan a probe proves before it is used (A6-09).
    resumeByIndex: Object.fromEntries(runs.filter((r) => !r.ok).map((r) => [r.index, resumePlan(wf, r)])),
  };
}

/**
 * @param {object} deps
 * @param {(job: object) => Promise<object>} deps.execute   runs the batch for a job; resolves with the bulk result
 * @param {(job: object) => void} [deps.onFinish]           called once with the finished job (notification, log)
 */
function createRunRegistry({ execute, onFinish = () => {}, now = Date.now }) {
  /** @type {Map<string, object>} */
  const jobs = new Map();

  function active() {
    for (const job of jobs.values()) if (job.state === 'running') return job;
    return null;
  }

  /**
   * Start a batch. `paramSets` and `labels` are kept in memory only.
   * Throws RunError(TAB_BUSY) while another run is going.
   */
  function start({ wf, paramSets, labels = [], onError = 'continue', resume = [] }) {
    const running = active();
    if (running) {
      throw new RunError('TAB_BUSY', `"${running.workflow}" is still running in the background (${running.runId}).`,
        `Call workflow_status with runId "${running.runId}" (cancel: true stops it).`);
    }
    const job = {
      runId: `run_${crypto.randomUUID().slice(0, 8)}`,
      workflow: wf.name,
      version: wf.version,
      totalSteps: wf.steps.length,
      total: paramSets.length,
      paramSets,
      labels,
      resume,
      wf,
      onError,
      state: 'running',
      setIndex: 0,
      stepIndex: null,
      done: 0,
      failed: 0,
      startedAt: now(),
      finishedAt: null,
      result: null,
      controller: new AbortController(),
    };
    jobs.set(job.runId, job);
    prune();
    job.promise = Promise.resolve()
      .then(() => execute(job))
      .catch((err) => ({
        ok: false, state: 'failed', summary: `The run failed: ${err.message}`,
        error: { code: err.code || 'INTERNAL', message: err.message }, evidence: { runs: [] },
      }))
      .then((result) => {
        job.result = result;
        job.finishedAt = now();
        job.state = job.controller.signal.aborted ? 'cancelled' : result.ok ? 'completed' : 'finished_with_failures';
        const runs = result.evidence?.runs ?? [];
        job.done = runs.filter((r) => r.ok).length;
        job.failed = runs.length - job.done;
        // Every set completed: no re-run will need the values, so do not keep them for the rest of the session.
        if (unfinishedIndexes(job.total, runs).length === 0) {
          job.paramSets = [];
          job.labels = [];
          job.resume = [];
        }
        try { onFinish(job); } catch { /* a notification never fails a run */ }
        return job;
      });
    return job;
  }

  /** Progress from the runner: which set, which step. */
  function progress(job, { setIndex, stepIndex, setOk }) {
    if (Number.isInteger(setIndex)) {
      job.setIndex = setIndex;
      job.stepIndex = null;
    }
    if (Number.isInteger(stepIndex)) job.stepIndex = stepIndex;
    if (setOk === true) job.done += 1;
    if (setOk === false) job.failed += 1;
  }

  function get(runId) {
    const job = jobs.get(runId);
    if (!job) {
      throw new RunError('INVALID_ARGUMENT', `No run "${runId}" in this session.`,
        'Call workflow_status without runId to list this session\'s runs. Runs live as long as the MCP session.');
    }
    return job;
  }

  function cancel(runId) {
    const job = get(runId);
    if (job.state === 'running') job.controller.abort();
    return job;
  }

  /** Stop whatever is running (the person pressed Stop on the page). */
  function cancelActive() {
    const job = active();
    if (job) job.controller.abort();
    return job;
  }

  /** The sets of a finished run that did not complete, as a new batch's input. */
  function failedSets(runId) {
    const job = get(runId);
    if (job.state === 'running') {
      throw new RunError('TAB_BUSY', `"${job.workflow}" (${runId}) is still running.`, 'Wait for it to finish, or cancel it.');
    }
    const runs = job.result?.evidence?.runs ?? [];
    const finished = new Map(runs.map((r) => [r.index, r]));
    const indexes = unfinishedIndexes(job.total, runs);
    return {
      job,
      indexes,
      paramSets: indexes.map((i) => job.paramSets[i]),
      // A set keeps its name from the first run ("#3" stays "#3").
      labels: indexes.map((i) => job.labels[i] ?? `#${i + 1}`),
      // Where each set may resume (0.6.0): the failed step, or the nearest
      // navigation anchor when the page has moved since the last verified step.
      // A resume at the failed step is probed first (probeResume, A6-09).
      resume: indexes.map((i) => resumePlan(job.wf, finished.get(i))),
    };
  }

  /** One line about a run. */
  function line(job) {
    const elapsed = Math.round(((job.finishedAt ?? now()) - job.startedAt) / 1000);
    if (job.state === 'running') {
      const finished = job.done + job.failed;
      const step = job.stepIndex === null ? '' : `, step ${job.stepIndex + 1}/${job.totalSteps}`;
      return `"${job.workflow}" ${job.runId}: ${finished}/${job.total} finished (${job.done} done, ${job.failed} need attention), ` +
        `running set ${job.setIndex + 1}${step}; ${elapsed} s so far.`;
    }
    const verb = job.state === 'cancelled' ? 'cancelled' : 'finished';
    return `"${job.workflow}" ${job.runId} ${verb}: ${job.done} of ${job.total} done` +
      `${job.failed ? `, ${job.failed} need attention` : ''}${job.total - job.done - job.failed > 0 ? `, ${job.total - job.done - job.failed} not run` : ''}; ${elapsed} s.`;
  }

  function list() {
    return [...jobs.values()];
  }

  function prune() {
    const finished = [...jobs.values()].filter((j) => j.state !== 'running');
    for (const job of finished.slice(0, Math.max(0, finished.length - MAX_KEPT))) jobs.delete(job.runId);
  }

  return { start, progress, get, cancel, cancelActive, active, failedSets, line, list };
}

/**
 * The part of a finished batch an agent needs: counts and, per set that did not
 * complete, where and why. Everything else is in the report. Kept well under
 * 700 bytes per set (docs/archive/NEXT_RELEASE_SCOPE.md P0-5).
 */
function compactBatch(result) {
  const ev = result?.evidence ?? {};
  const attention = (ev.runs ?? []).filter((r) => !r.ok).map((r) => {
    const out = { set: r.index + 1 };
    if (r.label) out.label = r.label;
    out.code = r.code ?? null;
    if (r.failedStep) {
      out.step = r.failedStep.number;
      out.tool = r.failedStep.tool;
      if (r.failedStep.target) out.target = r.failedStep.target;
      if (r.failedStep.likelyCause) out.cause = r.failedStep.likelyCause;
      if (r.failedStep.screenshot) out.screenshot = r.failedStep.screenshot;
    }
    return out;
  });
  return {
    paramSets: ev.paramSets ?? null,
    completed: ev.completedRuns ?? 0,
    needAttention: ev.needAttention ?? attention.length,
    notRun: ev.notRun ?? 0,
    skippedSteps: (ev.runs ?? []).reduce((n, r) => n + (r.skipped?.length ?? 0), 0),
    resolvedSteps: (ev.runs ?? []).reduce((n, r) => n + (r.resolvedSteps ?? 0), 0),
    recovered: (ev.runs ?? []).filter((r) => r.recoveries?.length).length,
    elapsedMs: ev.elapsedMs ?? null,
    report: ev.report ?? null,
    attention,
  };
}

module.exports = { createRunRegistry, compactBatch, unfinishedIndexes, keepForRerun, resumeAtFor, resumePlan, navigationAnchor, probeResume, RunError };
