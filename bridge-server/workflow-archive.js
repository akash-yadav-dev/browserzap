/**
 * Every feature works on local files; nothing here makes a network request.
 *
 *   workflow.history  every saved version under workflows/.history/<name>/v<N>.json
 *   workflow.bulk     one workflow over many parameter sets, unattended: a failing
 *                     set is reported and the next one runs (batch report)
 *   workflow.reports  a local report per run under runs/: tool, outcome, timing and structured
 *                     diagnostics only. Live messages, targets and screenshot paths stay out.
 */

'use strict';

const fs = require('fs');
const { writeFileAtomic } = require('./fs-util');
const path = require('path');
const crypto = require('crypto');

const MAX_REPORTS = 500;
// Only the codes from src/actions/diagnosis.ts may reach a saved report.
const CAUSES = new Set(['server_slow', 'server_error', 'still_rendering', 'downloading',
  'page_busy', 'not_on_page', 'site_error', 'press_unconfirmed', 'unknown']);
/** A whole batch, unattended (each run has its own 10-minute active-time limit). */
const BULK_DEADLINE_MS = 60 * 60_000;

function createArchive({ configDir, workflows }) {
  const historyRoot = () => path.join(workflows.workflowsDir(), '.history');
  const reportsDir = () => path.join(configDir(), 'runs');

  function writeAtomic(file, data) {
    const body = JSON.stringify(data, null, 2) + '\n';
    writeFileAtomic(file, body, { dir: 0o700, unique: true });
  }

  function historyDir(name) {
    workflows.checkName(name);
    return path.join(historyRoot(), name);
  }

  // ─── workflow.history ────────────────────────────────────────────────────

  /** Called by the core after every save. */
  function recordVersion(wf) {
    writeAtomic(path.join(historyDir(wf.name), `v${wf.version}.json`), wf);
  }

  function versions(name) {
    let files = [];
    try {
      files = fs.readdirSync(historyDir(name));
    } catch {
      return [];
    }
    const out = [];
    for (const file of files) {
      const m = /^v(\d+)\.json$/.exec(file);
      if (!m) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(historyDir(name), file), 'utf8'));
        out.push({ version: Number(m[1]), steps: data.steps?.length ?? 0, params: Object.keys(data.params ?? {}), updatedAt: data.updatedAt ?? null });
      } catch {
        out.push({ version: Number(m[1]), broken: true });
      }
    }
    return out.sort((a, b) => a.version - b.version);
  }

  function readVersion(name, version) {
    const file = path.join(historyDir(name), `v${version}.json`);
    if (!fs.existsSync(file)) {
      throw new workflows.WorkflowError('WORKFLOW_NOT_FOUND', `"${name}" has no saved version ${version}.`, 'Call workflow_history to see the versions.');
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const wf = workflows.normalise(data, { name });
    wf.version = version;
    return wf;
  }

  /** Make an old version the newest one (a new version number; nothing is overwritten). */
  function restore(name, version) {
    const old = readVersion(name, version);
    const { version: _v, createdAt: _c, updatedAt: _u, ...definition } = old;
    const saved = workflows.save(definition, { overwrite: true });
    recordVersion(saved);
    return saved;
  }

  // ─── workflow.bulk ───────────────────────────────────────────────────────

  /**
   * Run once per parameter set, in order. `runOnce(params)` is the core runner.
   *
   * Unattended by default (`onError: "continue"`): a set that fails, or that
   * needs a person (an approval, a password, a CAPTCHA), is recorded and the
   * next set runs. The live result includes labels and retry instructions.
   * Saved reports identify sets by row number. onError "stop" ends the batch
   * at the first set that does not complete.
   */
  async function runBulk({
    wf, paramSets, runOnce, signal, now = Date.now, onError = 'continue', labels = [], resume = [],
    resumeStart = null, onSet = () => {}, onSetDone = () => {},
  }) {
    const started = now();
    const startedAt = new Date(started).toISOString();
    const runs = [];
    let stopCode = null;
    let stopSummary = null;
    let stopIndex = null;
    for (let i = 0; i < paramSets.length; i++) {
      if (signal?.aborted) {
        [stopCode, stopSummary, stopIndex] = ['CANCELLED', `Cancelled before parameter set ${i + 1}.`, i];
        break;
      }
      if (now() - started > BULK_DEADLINE_MS) {
        [stopCode, stopSummary, stopIndex] = ['TIMEOUT', `Reached the ${BULK_DEADLINE_MS / 60_000} min limit before parameter set ${i + 1}.`, i];
        break;
      }
      onSet({ index: i, total: paramSets.length, label: labels[i] ?? null });
      // "Re-run failed" starts a set at the step that failed only when the page
      // is still where that step expects it (0.6.0, A6-09): the check is a real
      // wait_for_state, and a page that has moved starts at the navigation
      // anchor instead. With no anchor the set fails without acting at all.
      let startAt = 0;
      let refused = null;
      const plan = resume?.[i];
      if (plan && plan.at > 0) {
        if (typeof resumeStart === 'function') {
          try {
            startAt = await resumeStart({ plan, params: paramSets[i], index: i });
          } catch (err) {
            refused = { code: err.code || 'INTERNAL', message: err.message };
          }
        } else {
          startAt = plan.at;
        }
      }
      if (signal?.aborted) {
        [stopCode, stopSummary, stopIndex] = ['CANCELLED', `Cancelled before parameter set ${i + 1}.`, i];
        break;
      }
      // A bad set (e.g. a missing parameter) is that set's failure, not the batch's.
      const result = refused
        ? { ok: false, state: 'failed', summary: refused.message, error: refused, evidence: { steps: [], stoppedAt: null, completedSteps: 0 } }
        : await Promise.resolve().then(() => runOnce(paramSets[i], startAt)).catch((err) => ({
          ok: false, state: 'failed', summary: err.message,
          error: { code: err.code || 'INTERNAL', message: err.message },
          evidence: { steps: [], stoppedAt: null, completedSteps: 0 },
        }));
      const run = setRecord(wf, i, labels[i], result);
      runs.push(run);
      onSetDone({ index: i, ok: run.ok });
      if (!result.ok && onError === 'stop') {
        [stopCode, stopSummary, stopIndex] = [run.code ?? 'INTERNAL', `Stopped at ${run.name}: ${run.problem}`, i + 1];
        break;
      }
    }
    const done = runs.filter((r) => r.ok).length;
    const attention = runs.filter((r) => !r.ok);
    const notRun = paramSets.length - runs.length;
    const ok = attention.length === 0 && notRun === 0;
    const parts = [`Ran "${wf.name}" for ${runs.length} of ${paramSets.length} parameter set(s): ${done} completed`];
    if (attention.length) parts.push(`${attention.length} need attention (${attention.map((r) => r.name).join(', ')})`);
    if (notRun) parts.push(`${notRun} not run (${stopSummary})`);
    const summary = `${parts.join('; ')}.`;
    const nextAction = ok ? null : [
      ...attention.map((r) => `${r.name}: ${r.problem} → ${r.retry}`),
      notRun ? `Then run the ${notRun} remaining set(s) from index ${stopIndex}.` : null,
    ].filter(Boolean).join(' ');
    const result = {
      ok,
      state: ok ? 'completed' : attention.some((r) => r.state === 'failed') || stopCode === 'TIMEOUT' ? 'failed' : 'needs_user',
      summary,
      nextAction,
      error: ok ? null : { code: attention[0]?.code ?? stopCode ?? 'INTERNAL', message: summary },
      evidence: {
        workflow: wf.name,
        version: wf.version,
        onError,
        paramSets: paramSets.length,
        completedRuns: done,
        needAttention: attention.length,
        notRun,
        nextParamSetIndex: notRun ? stopIndex : null,
        elapsedMs: now() - started,
        runs,
      },
    };
    result.evidence.report = recordBatch({ wf, result, startedAt });
    return result;
  }

  const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

  /** One parameter set's outcome, value-free: where it stopped, why, and how to run it again. */
  function setRecord(wf, index, label, result) {
    const steps = result.evidence?.steps ?? [];
    const stoppedAt = result.evidence?.stoppedAt ?? null;
    // A recovery may have repeated steps, so the last record for that index is
    // the attempt that stopped the run.
    const failed = stoppedAt === null ? null : [...steps].reverse().find((st) => st.index === stoppedAt) ?? null;
    const name = `#${index + 1}${label ? ` (${String(label).slice(0, 80)})` : ''}`;
    const record = {
      index,
      label: label ? String(label).slice(0, 80) : null,
      name,
      ok: result.ok,
      state: result.state,
      code: result.error?.code ?? null,
      completedSteps: result.evidence?.completedSteps ?? 0,
      totalSteps: wf.steps.length,
      stoppedAt,
      elapsedMs: result.evidence?.elapsedMs ?? null,
    };
    // A set that was resumed says where it started (0.6.0): a step number,
    // never a target or a value.
    if (result.evidence?.startAt > 0) record.startAt = result.evidence.startAt;
    const recoveries = result.evidence?.recoveries ?? [];
    if (recoveries.length) {
      // How the run recovered by repeating steps: numbers only, never values.
      record.recoveries = recoveries.map(({ at, code, from, attempt, cause }) => ({ at, ...(code ? { code } : {}), from, attempt, cause }));
    }
    const skipped = result.evidence?.skipped ?? [];
    // Optional steps the set went past: step numbers and codes.
    if (skipped.length) record.skipped = skipped.map(({ index: at, code }) => ({ step: at + 1, code }));
    // Steps a resolver cleared in place (0.6.0): a number, never a target.
    const resolvedSteps = steps.filter((st) => st.resolved).length;
    if (resolvedSteps) record.resolvedSteps = resolvedSteps;
    // The last verified step before the failure: where a re-run may resume
    // (0.6.0). -1 when the set failed before completing a step.
    if (!result.ok) {
      const checkpoint = steps
        .filter((st) => st.ok && st.expectationMet !== false && st.index < (stoppedAt ?? Infinity))
        .reduce((max, st) => Math.max(max, st.index), -1);
      if (checkpoint >= 0) record.checkpoint = checkpoint;
    }
    if (!result.ok) {
      // A replay that stopped earlier than the step that first failed: report
      // that step (what went wrong), and where the replay stopped as context.
      const firstAt = recoveries[0]?.at ?? null;
      const origin = failed && firstAt !== null && failed.index < firstAt
        ? [...steps].reverse().find((st) => st.index === firstAt && !st.ok) ?? null
        : null;
      const shown = origin ?? failed;
      record.failedStep = shown ? {
        number: shown.index + 1,
        tool: shown.tool,
        target: shown.target ?? null,
        code: shown.code,
        likelyCause: shown.likelyCause ?? shown.error?.likelyCause ?? null,
        message: shown.error?.message ?? null,
        ...(shown.siteErrorStatus ? { siteErrorStatus: shown.siteErrorStatus } : {}),
        ...(failed.screenshot ? { screenshot: failed.screenshot } : {}),
        ...(origin ? { replayStoppedAt: { number: failed.index + 1, tool: failed.tool, code: failed.code } } : {}),
      } : null;
      record.problem = !failed && result.summary
        ? clip(result.summary, 160)
        : shown
        ? `step ${shown.index + 1} (${shown.tool}${shown.target ? ` ${shown.target}` : ''}) ${shown.code}${record.failedStep.likelyCause ? `, likely ${record.failedStep.likelyCause}` : ''}` +
          `${origin ? `; the retry stopped at step ${failed.index + 1} (${failed.code})` : ''}`
        : (result.error?.code ?? 'failed');
      const approval = failed?.approvalId ? `, approvalId: "${failed.approvalId}"` : '';
      record.retry = stoppedAt === null
        ? `workflow_run with this set's params`
        : result.error?.code === 'USER_ACTION_REQUIRED'
          ? `do step ${stoppedAt + 1} yourself, then workflow_run with this set's params and startAt: ${stoppedAt + 1}`
          : `workflow_run with this set's params and startAt: ${stoppedAt}${approval}`;
      if (failed?.approvalId) record.approvalId = failed.approvalId;
    }
    return record;
  }

  /** The batch report: one file per bulk run under runs/, no parameter values. */
  function recordBatch({ wf, result, startedAt }) {
    const id = `${startedAt.replace(/[:.]/g, '-')}-batch-${crypto.randomUUID().slice(0, 8)}`;
    const report = {
      id,
      kind: 'batch',
      workflow: wf.name,
      version: wf.version,
      startedAt,
      finishedAt: new Date().toISOString(),
      ok: result.ok,
      summary: `${result.evidence.completedRuns} of ${result.evidence.paramSets} completed. ${result.evidence.needAttention} need attention. ${result.evidence.notRun} not run.`,
      paramSets: result.evidence.paramSets,
      completedRuns: result.evidence.completedRuns,
      needAttention: result.evidence.needAttention,
      notRun: result.evidence.notRun,
      elapsedMs: result.evidence.elapsedMs,
      // Live labels, target descriptions, approval ids and retry instructions
      // can identify a person. Keep only structural diagnostics on disk.
      runs: result.evidence.runs.map(run => ({
        index: run.index, name: `#${run.index + 1}`, label: null,
        ok: run.ok, state: run.state, code: run.code, completedSteps: run.completedSteps,
        totalSteps: run.totalSteps, stoppedAt: run.stoppedAt, elapsedMs: run.elapsedMs,
        startAt: run.startAt, checkpoint: run.checkpoint, recoveries: run.recoveries,
        skipped: run.skipped, resolvedSteps: run.resolvedSteps,
        failedStep: run.failedStep && {
          number: run.failedStep.number, tool: run.failedStep.tool, code: run.failedStep.code,
          likelyCause: CAUSES.has(run.failedStep.likelyCause) ? run.failedStep.likelyCause : null, siteErrorStatus: run.failedStep.siteErrorStatus,
          replayStoppedAt: run.failedStep.replayStoppedAt,
        },
      })),
    };
    try {
      writeAtomic(path.join(reportsDir(), `${id}.json`), report);
      prune();
    } catch { /* the result still carries everything */ }
    return id;
  }

  // ─── workflow.reports ────────────────────────────────────────────────────

  /** Called by the core after every run. Stores no values, summaries or page content. */
  function recordRun({ wf, result, params, startedAt }) {
    const report = {
      id: `${startedAt.replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`,
      workflow: wf.name,
      version: wf.version,
      startedAt,
      ok: result.ok,
      code: result.error?.code ?? null,
      startAt: result.evidence?.startAt ?? 0,
      stoppedAt: result.evidence?.stoppedAt ?? null,
      completedSteps: result.evidence?.completedSteps ?? 0,
      totalSteps: wf.steps.length,
      elapsedMs: result.evidence?.elapsedMs ?? null,
      paramNames: Object.keys(params ?? {}),
      kind: 'run',
      steps: (result.evidence?.steps ?? []).map(({ index, tool, ok, code, ms, retries, resolved, blocker, likelyCause, skipped, siteErrorStatus }) => ({
        index, tool, ok, code, ms,
        ...(retries ? { retries } : {}),
        ...(resolved ? { resolved: { by: resolved.by, attempt: resolved.attempt, waitedMs: resolved.waitedMs } } : {}),
        ...(blocker ? { blocker: { by: blocker.by, attempt: blocker.attempt } } : {}),
        ...(CAUSES.has(likelyCause) ? { likelyCause } : {}),
        ...(skipped ? { skipped } : {}),
        ...(siteErrorStatus ? { siteErrorStatus } : {}),
      })),
    };
    writeAtomic(path.join(reportsDir(), `${report.id}.json`), report);
    prune();
    return report;
  }

  function prune() {
    let files = [];
    try {
      files = fs.readdirSync(reportsDir()).filter((f) => f.endsWith('.json'));
      if (files.length <= MAX_REPORTS) return;
      files.sort();
    } catch {
      return;
    }
    for (const file of files.slice(0, files.length - MAX_REPORTS)) {
      try { fs.unlinkSync(path.join(reportsDir(), file)); } catch { /* ignore */ }
    }
  }

  function reports({ name, limit = 20 } = {}) {
    if (name) workflows.checkName(name);
    let files = [];
    try {
      files = fs.readdirSync(reportsDir()).filter((f) => f.endsWith('.json')).sort().reverse();
    } catch {
      return [];
    }
    const out = [];
    for (const file of files) {
      if (out.length >= limit) break;
      try {
        const report = JSON.parse(fs.readFileSync(path.join(reportsDir(), file), 'utf8'));
        if (!name || report.workflow === name) out.push(report);
      } catch { /* skip unreadable */ }
    }
    return out;
  }

  /** One report by id (a batch's `evidence.report`), or null. */
  function report(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(reportsDir(), `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  return { recordVersion, versions, readVersion, restore, runBulk, recordRun, reports, report, reportPath: (id) => path.join(reportsDir(), `${id}.json`) };
}

module.exports = { createArchive };
