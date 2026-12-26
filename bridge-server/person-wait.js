'use strict';

/**
 * BrowserZap — waiting for the person inside the call that needs them (D-0.10-6).
 *
 * A step that needs the person ("Approve once", "Your turn", "Start in bypass mode?") used to come back at once and
 * told the agent to ask, then call again. An agent that ended its turn there never saw the answer: the person pressed
 * the button and nothing happened. The call itself waits now. It repeats, as the agent would have, through the same
 * `executeTool`, in holds the extension already bounds (20 s), so nothing about who may approve what changes and an
 * older extension works too. When the person has still not answered at the end of the budget, the result says how to
 * go on waiting.
 */

const { LIMITS } = require('./limits');
const { RESUME_CHUNK_MS } = require('./tools');

/**
 * How long one call may take in total while it waits for the person. Under the 60 s after which many MCP clients give
 * up on a call. `BROWSERZAP_PERSON_WAIT_MS` changes it; 0 answers at once, as before 0.9.3.
 */
const PERSON_WAIT_MS = 58_000;
const PERSON_WAIT_MAX_MS = 5 * 60_000;

/** The longest single hold of the extension. A new one starts only when it fits in what is left. */
const HOLD_MS = Math.max(LIMITS.APPROVAL_HOLD_MS, RESUME_CHUNK_MS);

function personWaitMs(raw = process.env.BROWSERZAP_PERSON_WAIT_MS) {
  const asked = raw === undefined || String(raw).trim() === '' ? NaN : Number(raw);
  return Number.isFinite(asked) && asked >= 0 ? Math.min(asked, PERSON_WAIT_MAX_MS) : PERSON_WAIT_MS;
}

const STAY = 'Do not end your turn to ask: the person already sees the question in Chrome. After five waits without an answer, stop and tell them what you are waiting for.';

const stillAsked = (env) => env.ok === false && env.error?.code === 'USER_CONFIRMATION_REQUIRED';
const stillPaused = (env) => env.ok === true && env.state === 'needs_user';

/** What to do when the person has not answered yet. */
function goOnWaiting(tool, env) {
  if (tool === 'browser_set_mode') return `Not answered yet. Call browser_set_mode again now with the same mode: it waits for the person. ${STAY}`;
  if (stillAsked(env)) {
    return `Not answered yet. Make this exact call again now${env.approvalId ? ` with approvalId "${env.approvalId}"` : ''}: it waits, and goes ahead the moment the person presses Approve once or Always allow. ${STAY}`;
  }
  return `The person has not pressed Done yet. Call task_resume now: it waits for them. ${STAY}`;
}

/**
 * @param {object} options
 * @param {Function} options.executeTool the one path for live calls and workflow steps (mcp-server.js)
 * @param {number} [options.budgetMs]
 */
function createPersonWait({ executeTool, budgetMs = personWaitMs() }) {
  /**
   * Wait out what `first` (the result of `tool` with `args`) asks of the person. Returns the result to hand on, and
   * `byPerson` when they did the step themselves: such a call is never recorded, because its arguments are not what happened.
   *
   * @param {{ env: object, extra?: object[] }} first
   * @param {{ tool: string, args: object, execOptions?: object, cancelled?: () => boolean, progress?: { send: (text: string) => void }, startedAt?: number }} call
   */
  return async function waitForPerson(first, { tool, args, execOptions = {}, cancelled = () => false, progress, startedAt = Date.now() }) {
    let { env, extra } = first;
    if (budgetMs === 0) return { env, extra, byPerson: false };
    const deadline = startedAt + budgetMs;
    const waitedSince = Date.now();
    const canWait = () => !cancelled() && deadline - Date.now() >= HOLD_MS;
    const waited = (result) => {
      result.evidence = { ...(result.evidence ?? {}), waitedForPersonMs: Date.now() - waitedSince };
      return result;
    };

    if (stillAsked(env) && (env.approvalId || tool === 'browser_set_mode')) {
      let again = false;
      while (stillAsked(env) && canWait()) {
        again = true;
        progress?.send('Waiting for the person to answer in Chrome…');
        ({ env, extra } = await executeTool(tool, env.approvalId ? { ...args, approvalId: env.approvalId } : args, execOptions));
      }
      if (again) waited(env);
      if (stillAsked(env)) env.nextAction = goOnWaiting(tool, env);
    }

    // A hand-off: the page asks the person to type or to do something, and Done gives the tab back.
    if (typeof env.pauseId !== 'string' || env.state !== 'needs_user' || tool === 'task_resume') return { env, extra, byPerson: false };
    let answer = null;
    while (canWait() && (answer === null || stillPaused(answer))) {
      progress?.send('Waiting for the person to press Done…');
      ({ env: answer } = await executeTool('task_resume', { waitMs: RESUME_CHUNK_MS }, execOptions));
    }
    if (answer === null || stillPaused(answer)) {
      env.nextAction = goOnWaiting(tool, env);
      return { env: answer ? waited(env) : env, extra, byPerson: false };
    }
    return { env: waited({ ...answer, traceId: env.traceId ?? answer.traceId }), extra: [], byPerson: true };
  };
}

module.exports = { createPersonWait, personWaitMs, goOnWaiting, PERSON_WAIT_MS, HOLD_MS };
