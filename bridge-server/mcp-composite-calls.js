'use strict';

/**
 * BrowserZap — calls built from ordinary calls: form_fill and task_resume (perf wave 1, B6/B7).
 *
 * Each step of a composite call is made exactly as if the agent had made it: validated like a live call or a workflow
 * step, run through `executeTool` (policy, sensitive refusal, approvals, verification), logged on its own line of the
 * session log (marked `via`) and observed by the recorder. No new extension message, and no value in any result, log
 * line or evidence. It was the "Calls built from ordinary calls" section of mcp-server.js and moved here unchanged.
 * Nothing here has state of its own.
 */

const { errorEnvelope } = require('./executor');
const { MCP_TOOLS, validateArguments, TASK_RESUME_MAX_WAIT_MS, RESUME_CHUNK_MS } = require('./tools');
const { describeArgs, describeResult } = require('./session-log');

/**
 * @param {object} options
 * @param {Function} options.executeTool the one path for live calls and workflow steps (mcp-server.js)
 * @param {() => string} options.nextTraceId a trace id of this session's counter
 * @param {{ write: (entry: object) => void }} options.sessionLog
 * @param {(tool: string, args: object, env: object) => void} options.observeRecording
 * @param {() => string} options.downloadFolder
 * @param {{ before: () => object }} options.downloadWatch
 * @param {(env: object, before: object) => void} options.noteDownloads
 * @param {Function} options.waitForPerson a step that needs the person waits for them (person-wait.js)
 */
function createCompositeCalls({ executeTool, waitForPerson, nextTraceId, sessionLog, observeRecording, downloadFolder, downloadWatch, noteDownloads }) {
  /**
   * A cancel of the whole call reaches the step in flight. `onStart` goes to executeTool; a step that starts after a
   * cancel is cancelled at once.
   */
  function followCancel(call) {
    let current = null;
    call.cancel = () => {
      call.cancelled = true;
      current?.cancel?.();
    };
    return {
      onStart: (c) => {
        current = c;
        if (call.cancelled) c.cancel();
      },
    };
  }

  /**
   * One step of a composite call, exactly as if the agent had made it: the same validation as a live call or a workflow
   * step, executeTool (policy, sensitive refusal, approvals, verification), a session-log line of its own (marked
   * `via`), and the recorder, which turns a typed value into a parameter and never stores it.
   */
  async function compositeStep(via, tool, stepArgs, onStart, serverArgs = {}, whole = null) {
    const started = Date.now();
    const problem = validateArguments(MCP_TOOLS.find((t) => t.name === tool), stepArgs);
    // serverArgs are what callToolWith adds after validation (the download folder): never logged or recorded.
    const callArgs = { ...stepArgs, ...serverArgs };
    const { env, byPerson } = problem
      ? { env: errorEnvelope(nextTraceId(), 'INVALID_ARGUMENT', problem), byPerson: false }
      : await waitForPerson(await executeTool(tool, callArgs, { onStart }), {
        tool, args: callArgs, execOptions: { onStart }, cancelled: () => whole?.call.cancelled === true, progress: whole?.progress, startedAt: whole?.startedAt,
      });
    const ms = Date.now() - started;
    sessionLog.write({ kind: 'tool', tool, via, traceId: env.traceId, args: describeArgs(stepArgs), ...describeResult(env), ms });
    // What the person typed is not what these arguments say: such a step is never recorded.
    if (!byPerson) observeRecording(tool, stepArgs, env);
    return { env, ms, byPerson };
  }

  /** field_fill refused the control because it is a native <select> (src/engine/interact.ts fillPrepare). */
  const isSelectRefusal = (env) => env.ok === false && env.error?.code === 'UNSUPPORTED_CONTROL'
    && typeof env.error.message === 'string' && env.error.message.includes('<select>');
  /** select_option found the <select> but no option with that label (src/engine/interact.ts). */
  const isOptionMiss = (env) => env.ok === false && env.error?.code === 'TARGET_NOT_FOUND'
    && typeof env.error.message === 'string' && env.error.message.startsWith('No option matches');
  /** select_option's label and value are shorter than a fill value: a longer value cannot name an option. */
  const MAX_OPTION_CHARS = 200;

  /** "3", "3–5": a 1-based field range for a sentence. */
  const fieldRange = (from, to) => (from === to ? `${from}` : `${from}–${to}`);

  /**
   * form_fill (B6): the fields in order, each as the field_fill (or select_option) call the agent would otherwise make,
   * so sensitive fields are refused, approvals and verification apply, and a recording gets N ordinary steps. Stops at
   * the first field that fails; nothing after it is attempted. No new extension message, and no value in any result,
   * log line or evidence.
   */
  async function formFillTool(traceId, args, call, progress) {
    const fields = args.fields;
    const total = fields.length;
    const { onStart } = followCancel(call);
    const whole = { call, progress, startedAt: Date.now() };
    const results = [];
    let last = null;
    for (let i = 0; i < total; i++) {
      if (call.cancelled) return errorEnvelope(traceId, 'CANCELLED', 'Cancelled by the client.');
      progress.send(`form_fill: field ${i + 1} of ${total}`);
      const { target, value } = fields[i];
      let tool = 'field_fill';
      let step = await compositeStep('form_fill', tool, { target, value }, onStart, {}, whole);
      // A native <select>: the fill changed nothing (it only resolved the control), so choosing the option is safe.
      if (isSelectRefusal(step.env) && value.length <= MAX_OPTION_CHARS && !call.cancelled) {
        tool = 'select_option';
        step = await compositeStep('form_fill', tool, { target, option: { label: value } }, onStart, {}, whole);
        if (isOptionMiss(step.env) && !call.cancelled) {
          step = await compositeStep('form_fill', tool, { target, option: { value } }, onStart, {}, whole);
        }
      }
      const { env, ms, byPerson } = step;
      // The person typed this one (a password, card details). Go on only when the field really holds something now.
      if (byPerson && env.ok && env.evidence?.fieldFilled !== true) {
        env.ok = false;
        env.state = 'failed';
        env.error = { code: 'POSTCONDITION_NOT_MET', message: env.summary };
      }
      results.push({
        field: i + 1, tool, ok: env.ok, state: env.state, ...(env.error?.code ? { code: env.error.code } : {}),
        ...(env.evidence?.verified === false ? { verified: false } : {}), ...(byPerson ? { byPerson: true } : {}), summary: env.summary, ms,
      });
      if (!env.ok) return formFillFailure(traceId, env, results, i, total);
      last = { tool, env, byPerson };
    }

    const unverified = results.filter((r) => r.verified === false).map((r) => r.field);
    const evidence = { fields: results, filled: total, notAttempted: [] };
    let summary = `Filled ${total} field(s) and verified ${unverified.length ? `all but field ${unverified.join(', ')}` : 'each'}.`;
    let nextAction = null;
    let page = last.env.page;

    if (args.submit === true) {
      const ev = last.env.evidence ?? {};
      // Enter submits a form from a focused text field. A checkbox, a <select>, a date control (set without focus) or a
      // rich editor (Enter is a new line there) would not submit, so it is not pressed: say so instead.
      const plainText = !last.byPerson && last.tool === 'field_fill' && Number.isFinite(ev.length) && ev.fieldKind !== 'special'
        && ev.blockCount === undefined && ev.mode !== 'append';
      if (!plainText) {
        evidence.submitted = false;
        summary = `${summary} Not submitted: ${last.byPerson ? 'the person typed the last field' : 'the last field is not a plain text field, so Enter would not submit the form'}.`;
        nextAction = 'Click the form\'s submit button with element_click.';
      } else {
        if (call.cancelled) return errorEnvelope(traceId, 'CANCELLED', 'Cancelled by the client.');
        progress.send('form_fill: submitting with Enter');
        const before = downloadWatch.before();
        const { env } = await compositeStep('form_fill', 'browser_press_key', { key: 'Enter' }, onStart, { downloadDir: downloadFolder() }, whole);
        if (env.ok) noteDownloads(env, before);
        if (!env.ok) {
          const approval = env.error?.code === 'USER_CONFIRMATION_REQUIRED' && typeof env.approvalId === 'string';
          return {
            ...env,
            traceId,
            summary: `All ${total} field(s) are filled and verified. Submitting: ${env.summary}`,
            evidence: { ...(env.evidence ?? {}), fields: results, filled: total, notAttempted: [], submitted: false },
            nextAction: approval
              ? `Not answered yet. Call browser_press_key { key: "Enter", approvalId: "${env.approvalId}" } now: it waits for the person, who sees the question in Chrome. Do not end your turn to ask, and do not repeat form_fill: the fields are filled.`
              : `${env.nextAction ? `${env.nextAction} ` : ''}The fields stay filled; do not repeat form_fill.`,
          };
        }
        evidence.submitted = true;
        evidence.submit = env.evidence ?? {};
        summary = `${summary} Submitted with Enter: ${env.summary}`;
        nextAction = env.nextAction ?? null;
        page = env.page ?? page;
      }
    }
    return { ok: true, traceId, state: 'completed', summary, evidence, nextAction, error: null, ...(page ? { page } : {}) };
  }

  /** The failing field's own result, with what was filled before it and what was not attempted after it. */
  function formFillFailure(traceId, env, results, index, total) {
    const field = index + 1;
    const notAttempted = [];
    for (let n = field + 1; n <= total; n++) notAttempted.push(n);
    const before = index > 0 ? `Fields ${fieldRange(1, index)} are filled and verified. ` : '';
    const after = notAttempted.length ? ` Field(s) ${fieldRange(field + 1, total)} were not attempted.` : '';
    const sensitive = env.error?.code === 'USER_ACTION_REQUIRED';
    // A checkbox whose click would ask: the repeat is that field's own field_fill with the approvalId (form_fill takes none).
    if (env.error?.code === 'USER_CONFIRMATION_REQUIRED' && typeof env.approvalId === 'string') {
      const remaining = notAttempted.length ? ` Then call form_fill again with fields ${fieldRange(field + 1, total)} only.` : '';
      return {
        ...env,
        traceId,
        summary: `${before}Field ${field}: ${env.summary}${after}`,
        evidence: { ...(env.evidence ?? {}), fields: results, filled: index, failedField: field, notAttempted },
        nextAction: `Not answered yet. Call field_fill with field ${field}'s target and value and approvalId "${env.approvalId}" now: it waits for ` +
          `the person, who sees the question in Chrome. Do not end your turn to ask.${remaining}`,
      };
    }
    const rest = sensitive
      ? (notAttempted.length ? `When the person hands back, call form_fill again with fields ${fieldRange(field + 1, total)} only.` : '')
      : `Then call form_fill again with fields ${fieldRange(field, total)} only (the filled ones stay filled).`;
    return {
      ...env,
      traceId,
      summary: `${before}Field ${field}: ${env.summary}${after}`,
      evidence: { ...(env.evidence ?? {}), fields: results, filled: index, failedField: field, notAttempted },
      nextAction: [env.nextAction, rest].filter(Boolean).join(' ') || null,
    };
  }

  /**
   * task_resume (B7): one call waits up to TASK_RESUME_MAX_WAIT_MS for the person, as RESUME_CHUNK_MS waits the
   * extension already bounds (an older store build keeps working), with progress between them. A call that asks for no
   * more than one chunk is forwarded unchanged.
   */
  async function resumeTool(traceId, args, call, progress) {
    const { onStart } = followCancel(call);
    const asked = Number.isInteger(args.waitMs) ? args.waitMs : TASK_RESUME_MAX_WAIT_MS;
    if (asked <= RESUME_CHUNK_MS) return (await executeTool('task_resume', args, { onStart })).env;
    const deadline = Date.now() + Math.min(asked, TASK_RESUME_MAX_WAIT_MS);
    let env;
    for (;;) {
      const left = deadline - Date.now();
      ({ env } = await executeTool('task_resume', { waitMs: Math.min(RESUME_CHUNK_MS, Math.max(left, 1)) }, { onStart }));
      // Anything but "still waiting" is the answer: handed back, cancelled by Stop, no open pause, or an error.
      if (!(env.ok && env.state === 'needs_user') || call.cancelled || deadline - Date.now() < 250) break;
      progress.send('Still waiting for the person to press Done…');
    }
    return env;
  }

  return { formFillTool, resumeTool };
}

module.exports = { createCompositeCalls };
