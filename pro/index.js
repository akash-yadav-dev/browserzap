/**
 * @browserzap/pro — paid workflow features (docs/PRO.md).
 *
 * Proprietary. Not part of the MIT-licensed core and not shipped in the core
 * npm package (see package.json "files" at the repository root). Move this
 * folder to a private repository before the core repository is made public.
 *
 * The core MCP server loads this package only when it is installed, and calls
 * into it only when the licence grants the feature (bridge-server/entitlements.js).
 * Every feature works on local files; nothing here makes a network request.
 *
 *   workflow.history  every saved version under workflows/.history/<name>/v<N>.json
 *   workflow.bulk     one workflow over many parameter sets
 *   workflow.reports  a local report per run under runs/, without parameter values,
 *                     step summaries or any page content
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_REPORTS = 500;
const BULK_DEADLINE_MS = 300_000;

function createPro({ configDir, workflows }) {
  const historyRoot = () => path.join(workflows.workflowsDir(), '.history');
  const reportsDir = () => path.join(configDir(), 'runs');

  function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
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
   * Run once per parameter set, in order, stopping at the first run that does
   * not complete. `runOnce(params)` is the core runner.
   */
  async function runBulk({ wf, paramSets, runOnce, signal, now = Date.now }) {
    const started = now();
    const runs = [];
    for (let i = 0; i < paramSets.length; i++) {
      if (signal?.aborted) return finish(false, 'CANCELLED', `Cancelled before parameter set ${i + 1}.`, i);
      if (now() - started > BULK_DEADLINE_MS) {
        return finish(false, 'TIMEOUT', `Reached the ${BULK_DEADLINE_MS / 1000} s limit before parameter set ${i + 1}.`, i,
          `Call workflow_run again with the remaining ${paramSets.length - i} parameter set(s).`);
      }
      const result = await runOnce(paramSets[i]);
      runs.push({
        index: i,
        ok: result.ok,
        code: result.error?.code ?? null,
        completedSteps: result.evidence?.completedSteps ?? 0,
        stoppedAt: result.evidence?.stoppedAt ?? null,
        approvalId: result.evidence?.steps?.at(-1)?.approvalId,
      });
      if (!result.ok) {
        return finish(false, result.error?.code ?? 'INTERNAL',
          `Parameter set ${i + 1} of ${paramSets.length} stopped at step ${(result.evidence?.stoppedAt ?? 0) + 1}: ${result.summary}`, i,
          `${result.nextAction ?? 'Inspect the page.'} Sets before ${i + 1} are done; continue with the sets from index ${i}.`,
          result.state);
      }
    }
    return finish(true, null, `Ran "${wf.name}" ${runs.length} time(s); every run verified.`, null);

    function finish(ok, code, summary, nextIndex, nextAction = null, state) {
      return {
        ok,
        state: ok ? 'completed' : state || 'failed',
        summary,
        nextAction,
        error: ok ? null : { code, message: summary },
        evidence: {
          workflow: wf.name,
          version: wf.version,
          paramSets: paramSets.length,
          completedRuns: runs.filter((r) => r.ok).length,
          nextParamSetIndex: nextIndex,
          elapsedMs: now() - started,
          runs,
        },
      };
    }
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
      steps: (result.evidence?.steps ?? []).map(({ index, tool, ok, code, ms }) => ({ index, tool, ok, code, ms })),
    };
    writeAtomic(path.join(reportsDir(), `${report.id}.json`), report);
    prune();
    return report;
  }

  function prune() {
    let files = [];
    try {
      files = fs.readdirSync(reportsDir()).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return;
    }
    for (const file of files.slice(0, Math.max(0, files.length - MAX_REPORTS))) {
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

  return { recordVersion, versions, readVersion, restore, runBulk, recordRun, reports };
}

module.exports = { name: '@browserzap/pro', version: '0.1.0', createPro };
