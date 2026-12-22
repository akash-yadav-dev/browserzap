/**
 * BrowserZap — workflow rules shared by every place that saves or runs one.
 *
 * The MCP server and side panel share this implementation.
 */

'use strict';


const { configDir } = require('./secret');
const workflows = require('./workflows');
const { errorEnvelope } = require('./executor');
const { MCP_TOOLS, validateArguments } = require('./tools');
const { describeArgs, describeResult } = require('./session-log');

function createWorkflowService({ log = () => {} } = {}) {
  const archive = require('./workflow-archive').createArchive({ configDir, workflows });
  function saveWorkflow(traceId, definition, overwrite) {
    const wf = workflows.save(definition, { overwrite });
    archive.recordVersion(wf);
    return { wf };
  }

  /** Keep a local run report. Never fails the run. */
  function recordRun({ wf, result, params, startedAt }) {
    try {
      archive.recordRun({ wf, result, params, startedAt });
    } catch (err) {
      log('report_write_failed', { message: err.message });
    }
  }

  return { archive, saveWorkflow, recordRun };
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

module.exports = { createWorkflowService, checkStep, stepLogEntry };
