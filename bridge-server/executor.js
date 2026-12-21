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
const { callDeadlineMs } = require('./limits');
const { trace } = require('./trace');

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

function okEnvelope(traceId, summary, payload = {}, evidence = {}) {
  return { ok: true, traceId, state: 'completed', summary, evidence, nextAction: null, error: null, ...payload };
}

/**
 * Run one browser tool through the extension.
 *
 *   startAction(action, params, deadlineMs) → { id, promise, cancel }
 *
 * The deadline covers every wait the call itself may do (limits.js callDeadlineMs).
 * `allowedOrigins` narrows (never widens) what the page actions may touch.
 * Never throws: a lost bridge, a timeout or a cancel come back as envelopes.
 */
async function executeStep(startAction, toolName, args, { allowedOrigins = null, onStart } = {}) {
  // browser_close_tab { all: true } ends the task: the extension's finish_task, the release core it shares with
  // session end (perf wave 1, B11). The main tab without `all` is the same release, decided by the extension.
  const finishing = toolName === 'browser_close_tab' && args?.all === true;
  const action = finishing ? 'finish_task' : TOOL_TO_ACTION[toolName];
  const params = finishing ? {} : { ...args };
  if (allowedOrigins && PAGE_TOOLS.has(toolName)) params.allowedOrigins = allowedOrigins;

  const call = startAction(action, params, callDeadlineMs(toolName, args));
  onStart?.(call);
  try {
    return envelope(call.id, await call.promise);
  } catch (err) {
    const code = err.code || 'INTERNAL';
    const next = code === 'BRIDGE_DISCONNECTED'
      ? 'Check that the BrowserZap extension is loaded and paired ("browserzap doctor").'
      : code === 'TIMEOUT'
        ? 'Check the page with page_inspect before repeating anything.'
        : null;
    return errorEnvelope(call.id, code, err.message, next);
  }
}

/**
 * Send actions to the extension and match their results, for one session.
 * Used by the MCP server (an agent) and the panel runner (the side panel), so
 * both time out, cancel and fail on a lost connection the same way.
 *
 *   send(msg)          → false when the message could not be sent
 *   ready()            → resolves when sending is possible (default: at once)
 *   cancelMessage      → the error text for a caller-side cancel
 *
 * start(action, params, deadlineMs) returns { id, promise, cancel }: the
 * promise resolves with the extension's result message, or rejects with an
 * error whose `code` is TIMEOUT, CANCELLED or BRIDGE_DISCONNECTED.
 */
function createActionClient({ session, send, ready = () => Promise.resolve(), deadlineMs, cancelMessage = 'Cancelled.' }) {
  const pending = new Map();
  let nextId = 0;

  const failure = (code, message) => Object.assign(new Error(message), { code });

  function start(action, params, callDeadlineMs = deadlineMs) {
    const id = `${session}-${++nextId}`;
    trace('exec.start', id, { action });
    // A cancel can arrive before the call is sent (while waiting for the bridge
    // session); it must stop the call from being sent at all (audit AU-14).
    let cancelledEarly = false;
    let cancel = () => { cancelledEarly = true; };
    const promise = ready().then(() => new Promise((resolve, reject) => {
      if (cancelledEarly) {
        reject(failure('CANCELLED', cancelMessage));
        return;
      }
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        send({ type: 'cancel', id, session });
        reject(failure('TIMEOUT', `No result from the browser within ${Math.round(callDeadlineMs / 1000)} s.`));
      }, callDeadlineMs);
      pending.set(id, {
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      cancel = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        send({ type: 'cancel', id, session });
        reject(failure('CANCELLED', cancelMessage));
      };
      trace('exec.send', id);
      if (!send({ type: 'action', action, id, session, params })) {
        pending.delete(id);
        clearTimeout(timer);
        reject(failure('BRIDGE_DISCONNECTED', 'The BrowserZap extension is not connected to the bridge.'));
      }
    }));
    return { id, promise, cancel: () => cancel() };
  }

  /** Hand a result message to its waiting call. False when no call waits for it. */
  function deliver(msg) {
    const entry = msg?.type === 'result' ? pending.get(msg.id) : undefined;
    if (!entry) return false;
    pending.delete(msg.id);
    trace('exec.result', msg.id, { sw: msg.data?.evidence?.timings?.receivedAt ?? msg.evidence?.timings?.receivedAt });
    entry.resolve(msg);
    return true;
  }

  /** Fail every waiting call (the connection is gone). */
  function failAll(code, message, detail) {
    for (const [id, { reject }] of pending) {
      pending.delete(id);
      reject(Object.assign(failure(code, message), detail ? { detail } : {}));
    }
  }

  return { start, deliver, failAll };
}

module.exports = { envelope, errorEnvelope, okEnvelope, executeStep, createActionClient };
