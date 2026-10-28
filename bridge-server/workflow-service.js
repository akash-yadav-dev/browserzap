/**
 * BrowserZap — workflow rules shared by every place that saves or runs one.
 *
 * The MCP server (agent tools) and the panel runner (side panel, no agent)
 * both go through here, so the free-plan limit, the Pro gate, version history
 * and run reports behave the same however a workflow is used.
 */

'use strict';

const path = require('path');

const { configDir } = require('./secret');
const { currentPlan, hasFeature, PRO_FEATURES } = require('./entitlements');
const workflows = require('./workflows');
const { errorEnvelope } = require('./executor');
const { MCP_TOOLS, validateArguments } = require('./tools');
const { describeArgs, describeResult } = require('./session-log');

/** @browserzap/pro when installed (its features still need a licence). */
function loadPro(log = () => {}) {
  for (const id of ['@browserzap/pro', path.join(__dirname, '..', 'pro')]) {
    try {
      const mod = require(id);
      if (typeof mod.createPro === 'function') return mod.createPro({ configDir, workflows });
    } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND') log('pro_load_failed', { message: err.message });
    }
  }
  return null;
}

function createWorkflowService({ log = () => {} } = {}) {
  const pro = loadPro(log);

  /** null when the feature may be used, otherwise the FEATURE_REQUIRES_PRO envelope. */
  function proGate(traceId, feature) {
    const plan = currentPlan();
    if (plan.features.includes(feature) && pro) return null;
    const what = PRO_FEATURES[feature];
    const message = plan.features.includes(feature)
      ? 'BrowserZap Pro is licensed, but the @browserzap/pro package is not installed, so this feature is unavailable.'
      : `This needs BrowserZap Pro, which ${what}. This install is on the ${plan.plan} plan` +
        `${plan.licenseStatus === 'expired' ? ' (the licence has expired)' : ''}. Pro is coming soon: https://browserzap.com.`;
    return {
      ...errorEnvelope(traceId, 'FEATURE_REQUIRES_PRO', message,
        plan.features.includes(feature)
          ? 'Ask the user to install @browserzap/pro next to BrowserZap (see docs/PRO.md).'
          : 'Tell the user this is a BrowserZap Pro feature. Nothing was done; the free features keep working.',
        'needs_user'),
      evidence: { feature, plan: plan.plan, licenseStatus: plan.licenseStatus },
    };
  }

  /** Save through the store, enforcing the free workflow limit and feeding Pro history. */
  function saveWorkflow(traceId, definition, overwrite) {
    if (!workflows.exists(definition.name)) {
      const limit = currentPlan().limits.workflows;
      if (limit !== undefined && workflows.count() >= limit) {
        const gate = proGate(traceId, 'workflow.unlimited');
        if (gate) {
          gate.summary = `The free plan keeps up to ${limit} workflows and ${limit} are saved. ${gate.summary}`;
          gate.error.message = gate.summary;
          gate.nextAction = 'Delete a workflow you no longer need, or upgrade to BrowserZap Pro.';
          return { gate };
        }
      }
    }
    const wf = workflows.save(definition, { overwrite });
    if (pro && hasFeature('workflow.history')) pro.recordVersion(wf);
    return { wf };
  }

  /** Keep a Pro run report when licensed. Never fails the run. */
  function recordRun({ wf, result, params, startedAt }) {
    if (!pro || !hasFeature('workflow.reports')) return;
    try {
      pro.recordRun({ wf, result, params, startedAt });
    } catch (err) {
      log('report_write_failed', { message: err.message });
    }
  }

  return { pro, proGate, saveWorkflow, recordRun };
}

/** A step's arguments after parameter substitution get the same checks as a live call. Null when valid. */
function checkStep(traceId, tool, stepArgs) {
  const problem = validateArguments(MCP_TOOLS.find((t) => t.name === tool), stepArgs);
  return problem ? errorEnvelope(traceId, 'INVALID_ARGUMENT', `${problem} (after filling in parameters)`) : null;
}

/** The session-log entry for one workflow step (docs/SESSION_LOG.md). */
function stepLogEntry(wf, tool, stepArgs, env, ms) {
  return { kind: 'workflow_step', workflow: wf.name, tool, traceId: env.traceId, args: describeArgs(stepArgs), ...describeResult(env), ms };
}

module.exports = { createWorkflowService, loadPro, checkStep, stepLogEntry };
