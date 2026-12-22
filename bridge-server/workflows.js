/**
 * BrowserZap — saved workflows (docs/WORKFLOWS.md, docs/ADR/ADR-005-workflow-persistence.md).
 *
 * A workflow is a named, versioned list of ordinary tool calls that worked
 * once, saved so an agent can repeat the task without rediscovering the page.
 * Replay is never blind:
 *
 *   - every step runs through the same tool path as a live call, so approvals,
 *     sensitive-field refusal, CAPTCHA/MFA gates and ambiguity checks apply to
 *     each step exactly as they would to the agent
 *   - targets are semantic (role + name + within, label, href, text) — never a
 *     short-lived ref — so a changed page fails TARGET_NOT_FOUND / AMBIGUOUS
 *     instead of hitting a different element
 *   - the run is confined to the workflow's recorded origins
 *   - a click that changed the page when it was recorded must change it again;
 *     navigating clicks carry the destination as a postcondition
 *   - the run stops at the first step that is not verified and says where
 *
 * What is stored: tool names, targets, URLs, option labels, keys, and fill
 * values only as {{parameters}} unless the user asked to keep literal values.
 * Never stored: refs, approval ids, page content, field values typed into
 * sensitive fields (the extension refuses those anyway), screenshots.
 *
 * Files: <config dir>/workflows/<name>.json, written atomically, 0600.
 *
 * This file is the one interface other code uses (mcp-server, the panel runner,
 * workflow-service, background-runs, tests, and pro/, which receives this
 * module as a parameter). The code lives in:
 *
 *   workflow-schema.js    what a workflow may contain, names, parameters
 *   workflow-store.js     the files under <config dir>/workflows
 *   workflow-runner.js    running one workflow (every step through `execute`)
 *   workflow-history.js   how long each step usually takes
 *   workflow-recorder.js  recording a workflow from live calls
 */

'use strict';

const schema = require('./workflow-schema');
const store = require('./workflow-store');
const { run, describeTarget } = require('./workflow-runner');
const { runHistory } = require('./workflow-history');
const { Recorder } = require('./workflow-recorder');

module.exports = {
  SCHEMA_VERSION: schema.SCHEMA_VERSION,
  SKIPPABLE_TOOLS: schema.SKIPPABLE_TOOLS,
  SENSITIVE_SOURCE: schema.SENSITIVE_SOURCE,
  STEP_TOOLS: schema.STEP_TOOLS,
  MAX_STEPS: schema.MAX_STEPS,
  WorkflowError: schema.WorkflowError,
  workflowsDir: store.workflowsDir,
  checkName: schema.checkName,
  normalise: schema.normalise,
  save: store.save,
  load: store.load,
  list: store.list,
  count: store.count,
  exists: store.exists,
  remove: store.remove,
  summaryOf: store.summaryOf,
  resolveParams: schema.resolveParams,
  substitute: schema.substitute,
  run,
  runHistory,
  describeTarget,
  Recorder,
};
