/**
 * BrowserZap — one way to run a browser tool and describe its result.
 *
 * Shared by the MCP server (agent calls, agent-started workflow runs) and the
 * bridge's panel runner (workflows started from the side panel with no agent).
 * Both send the same action to the extension and get the same envelope back,
 * so a step behaves identically whoever started it: approvals, sensitive
 * fields, ambiguity and origin checks all live in the extension.
 */

'use strict';

const { TOOL_TO_ACTION, PAGE_TOOLS } = require('./tools');

const ENVELOPE_KEYS = new Set(['state', 'summary', 'evidence', 'nextAction']);

/**
 * The standard response envelope (docs/TOOL_CONTRACT.md §2):
 * { ok, traceId, state, summary, evidence, nextAction, error, ...payload }
 */
function envelope(traceId, result) {
  const data = result.data || {};
  const ok = result.success === true;
  const out = {
    ok,
    traceId,
    state: data.state || (ok ? 'completed' : 'failed'),
    summary: data.summary || (ok ? 'Done.' : result.error || 'Failed.'),
    evidence: data.evidence || {},
    nextAction: data.nextAction ?? null,
    error: ok ? null : { code: result.code || 'INTERNAL', message: result.error || 'Unknown error' },
  };
  for (const [key, value] of Object.entries(data)) {
    if (!ENVELOPE_KEYS.has(key)) out[key] = value;
  }
  if (result.pageState) out.page = { url: result.pageState.url, title: result.pageState.title };
  return out;
}

function errorEnvelope(traceId, code, message, nextAction = null, state = 'failed') {
  return { ok: false, traceId, state, summary: message, evidence: {}, nextAction, error: { code, message } };
}

/**
 * Run one browser tool through the extension.
 *
 *   startAction(action, params) → { id, promise, cancel }
 *
 * `allowedOrigins` narrows (never widens) what the page actions may touch.
 * Never throws: a lost bridge, a timeout or a cancel come back as envelopes.
 */
async function executeStep(startAction, toolName, args, { allowedOrigins = null, onStart } = {}) {
  const action = TOOL_TO_ACTION[toolName];
  const params = { ...args };
  if (allowedOrigins && PAGE_TOOLS.has(toolName)) params.allowedOrigins = allowedOrigins;

  const call = startAction(action, params);
  onStart?.(call);
  try {
    return envelope(call.id, await call.promise);
  } catch (err) {
    const code = err.code || 'INTERNAL';
    const next = code === 'BRIDGE_DISCONNECTED'
      ? 'Check that the BrowserZap extension is loaded and paired ("npm run health").'
      : code === 'TIMEOUT'
        ? 'Check the page with page_inspect before repeating anything.'
        : null;
    return errorEnvelope(call.id, code, err.message, next);
  }
}

module.exports = { envelope, errorEnvelope, executeStep };
