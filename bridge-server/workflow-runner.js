/**
 * BrowserZap — running one workflow once (docs/WORKFLOWS.md §4, ADR-005, ADR-007).
 *
 * Every step goes through the `execute` function the caller passes in (the MCP
 * server's executeTool, the same path as a live call), never anywhere else, so
 * approvals, sensitive-field refusal, CAPTCHA/MFA gates, ambiguity and origin
 * checks apply to each step. A consequential step, a step that needed approval
 * and a sensitive fill are never repeated (CONFIRMATION_RISKS, `unsafe`); see
 * also resolvers.js. No state and no file access: the run history comes in as an
 * argument.
 */

'use strict';

const { LIMITS, RUN_DEADLINE_MS, MAX_STEP_RESOLVE_MS, MAX_RESOLVER_ATTEMPTS, MAX_INPLACE_CLICK_RETRIES } = require('./limits');
const { ACTION_DID_NOT_RUN_CODES, classify, mayRetryInPlace, resolveBudget, resolverById, waitArgsFor } = require('./resolvers');
const { verifyOutcome } = require('./workflow-outcome');
const { DEFAULT_STEP_TIMEOUT_MS, SENSITIVE_TARGET, WorkflowError, targetWords, resolveParams, substitute } = require('./workflow-schema');

/** When nothing is configured: two group retries per run, after 2 s and then 5 s (a configured pace, not a wait for luck). */
const DEFAULT_GROUP_RETRY_DELAYS_MS = [2000, 5000];
// A debounced write can start after an initially quiet click. Keep observing
// before the resolver samples the network checkpoint, within its own budget.
const CLICK_RETRY_OBSERVATION_MS = 2000;
/** Failures a group retry may recover from. */
const GROUP_RETRY_CODES = new Set(['SITE_ERROR', 'TARGET_NOT_FOUND', 'TIMEOUT']);
/** Steps whose success can change the page, so a later failure may be replayed from them. */
const PAGE_CHANGE_TOOLS = new Set(['element_click', 'browser_press_key', 'element_drag']);

/**
 * The only failures a skippable step may be skipped for: the element was not
 * there, could not be used, or the page did not get there in time. Anything
 * that asks for a person (approval, password, CAPTCHA), a policy refusal, an
 * ambiguous target or a site error page always stops the set.
 */
const SKIPPABLE_CODES = new Set(['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE', 'TIMEOUT']);

/**
 * Steps that are safe to repeat when they time out, the server is briefly
 * unavailable or the bridge connection drops for a moment: going to a page, waiting, and writing a value that is simply
 * written again. Never a click or a key press, which may already have
 * submitted something (audit AU-08).
 */
const RETRY_TOOLS = new Set(['browser_navigate', 'wait_for_state', 'field_fill', 'select_option']);
/** Pauses before the first and second retry. */
const RETRY_DELAYS_MS = [2000, 5000];
/** Tools whose waiting can be given a timeoutMs. */
const TIMEOUT_TOOLS = new Set(['browser_navigate', 'element_click', 'field_fill', 'select_option', 'wait_for_state']);

/** Steps that can ask for approval and are given the run's `approvalId` at `startAt` (a checkbox fill asks like a click). */
const APPROVAL_TOOLS = new Set(['element_click', 'browser_press_key', 'field_fill']);

// ─── Runner ──────────────────────────────────────────────────────────────────

/** Risks a click must have had the user's approval for: never repeated by a recovery. */
const CONFIRMATION_RISKS = new Set(['external_side_effect', 'destructive', 'financial']);
/** Failures worth a screenshot of the page: the page was not what the step expected. */
const CAPTURE_CODES = new Set([
  'TARGET_NOT_FOUND', 'TARGET_AMBIGUOUS', 'TARGET_NOT_INTERACTABLE', 'STALE_SNAPSHOT', 'TIMEOUT',
  'SITE_ERROR', 'POSTCONDITION_NOT_MET', 'NAVIGATION_FAILED',
]);

/**
 * Run one workflow once.
 *
 *   execute(tool, args, { allowedOrigins, index }) → envelope   (the live tool path)
 *
 * The deadline counts active time: a step that waited for a person reports it
 * as evidence.waitedForPersonMs, and that time is not counted (audit AU-05).
 * A step's configured `waitBeforeMs` does count.
 *
 * A failing step may recover by repeating a group of steps from an earlier
 * anchor (docs/WORKFLOWS.md §4.7): a SITE_ERROR, or a TARGET_NOT_FOUND /
 * TIMEOUT right after a click that changed the page. Every repeated step goes
 * through `execute` again, so approvals, sensitive fields, ambiguity and origin
 * checks apply exactly as on the first pass; a range containing a step that
 * needed approval or is not reversible is never repeated.
 *
 * A step saved with `onFail: "skip"` that fails only because its element is
 * missing, unusable or late is recorded as skipped and the run goes on; any
 * other failure (an approval, a person's step, a policy refusal, ambiguity, a
 * site error) still stops it.
 *
 * `capture(index)` (optional) takes a screenshot through the live tool path
 * when a step finally fails, and returns its local path or null.
 *
 * Returns { ok, state, summary, nextAction, error, evidence: { steps, ... } }.
 * Never throws for a failed step; throws WorkflowError only for bad input
 * before anything ran.
 */
async function run(wf, {
  params = {}, startAt = 0, approvalId, execute: dispatch, allowedOrigins = null, signal, deadlineMs = RUN_DEADLINE_MS, now = Date.now,
  history = null, retryDelaysMs = RETRY_DELAYS_MS, groupRetryDelaysMs = DEFAULT_GROUP_RETRY_DELAYS_MS, onStep = () => {},
  capture = null,
}) {
  // Waits, retries and cleanup all pass through this last synchronous check.
  // An already dispatched action cannot be undone by cancelling its caller.
  function execute(tool, args, context) {
    if (!signal?.aborted) return dispatch(tool, args, context);
    const summary = 'Workflow cancelled before dispatch.';
    return { ok: false, state: 'failed', summary, error: { code: 'CANCELLED', message: summary }, evidence: {} };
  }

  const values = resolveParams(wf, params);
  // The page's error message repeats the substituted target ("No element
  // matches text=\"AA-10003\""); a step record keeps the placeholder instead.
  const masks = Object.entries(values)
    .filter(([, v]) => typeof v === 'string' && v !== '')
    .sort(([, a], [, b]) => b.length - a.length);
  const mask = (text) => masks.reduce((out, [key, v]) => out.split(v).join(`{{${key}}}`), text);
  if (!Number.isInteger(startAt) || startAt < 0 || startAt >= wf.steps.length) {
    throw new WorkflowError('INVALID_ARGUMENT', `startAt must be between 0 and ${wf.steps.length - 1}.`);
  }
  // Confine the run to the workflow's origins, and to the server's allowlist when one is set.
  const origins = allowedOrigins ? wf.origins.filter((o) => allowedOrigins.includes(o)) : wf.origins;
  if (origins.length === 0) {
    throw new WorkflowError('POLICY_BLOCKED',
      `"${wf.name}" works on ${wf.origins.join(', ')}, which BROWSERZAP_ALLOWED_ORIGINS does not allow.`);
  }

  const started = now();
  let personMs = 0;
  const activeMs = () => now() - started - personMs;
  const steps = [];
  const slowSteps = [];
  const recoveries = [];
  const skipped = [];
  const completed = new Set();
  /** Steps whose success changed the page: a later failure may be replayed from one. */
  const pageChanged = new Set();
  /** Steps a recovery must never repeat, and why. */
  const unsafe = new Map();
  for (const [index, step] of wf.steps.entries()) {
    if (step.tool === 'field_fill' && SENSITIVE_TARGET.test(targetWords(step.args?.target))) {
      unsafe.set(index, `step ${index + 1} fills a sensitive field`);
    }
  }
  const paceDefault = wf.pace?.waitBeforeMs ?? 0;
  let groupAttempts = 0;
  let pendingRecovery = null;
  /** Steps a resolver cleared in place (0.6.0). */
  let resolvedInPlace = 0;
  // What earlier runs learned about these steps: hints for the person, and a
  // blocker frequent enough to wait for before acting (never a hidden change).
  const hints = [];
  if (history?.profile) {
    for (let i = 0; i < wf.steps.length; i++) {
      const learned = history.profile(i);
      if (learned.promotedId) hints.push({ index: i, hint: `often blocked on ${learned.promotedId}; this run waits for it before acting` });
      for (const id of learned.demoted) hints.push({ index: i, hint: `${id} never cleared in ${learned.blockers[id].seen} runs; skipped for this step` });
    }
  }
  const base = {
    workflow: wf.name, version: wf.version, startAt, totalSteps: wf.steps.length, origins,
    ...(hints.length ? { hints } : {}),
  };

  for (let i = startAt; i < wf.steps.length; i++) {
    if (signal?.aborted) return stopped('CANCELLED', `Cancelled before step ${i + 1}.`, i, null);
    if (activeMs() > deadlineMs) {
      return stopped('TIMEOUT', `The run reached its ${Math.round(deadlineMs / 1000)} s limit before step ${i + 1}.`, i,
        `Call workflow_run again with startAt: ${i} (and the same params) to continue.`);
    }
    const step = wf.steps[i];
    // Pacing the person set on this step (or the workflow's default) is a
    // deliberate pause, the one exception to ADR-007's no-fixed-sleep rule.
    const waitBefore = step.waitBeforeMs ?? paceDefault;
    if (waitBefore > 0) {
      if (activeMs() + waitBefore > deadlineMs) {
        return stopped('TIMEOUT', `The run reached its ${Math.round(deadlineMs / 1000)} s limit before step ${i + 1}.`, i,
          `Call workflow_run again with startAt: ${i} (and the same params) to continue.`);
      }
      await pause(waitBefore, signal);
    }
    const args = substitute(step.args, values);
    if (APPROVAL_TOOLS.has(step.tool) && i === startAt && approvalId) {
      args.approvalId = approvalId;
    }
    // A site that has been slow before gets the room it needed then (audit AU-09).
    const usualMs = history?.typicalMs(i) ?? null;
    if (usualMs && TIMEOUT_TOOLS.has(step.tool)) {
      const learned = Math.min(LIMITS.MAX_WAIT_MS, Math.round(usualMs * 3));
      if (learned > (args.timeoutMs ?? 0) && learned > DEFAULT_STEP_TIMEOUT_MS) args.timeoutMs = learned;
    }
    const profile = history?.profile ? history.profile(i) : null;
    // A blocker this step hit often in earlier runs is waited for before
    // acting — the same condition, just earlier, so no failed attempt first.
    if (profile?.promotedId && step.onFail !== 'skip') {
      const preResolver = resolverById(profile.promotedId);
      const preArgs = waitArgsFor(profile.promotedId, step);
      const budget = preResolver
        ? resolveBudget(preResolver, { learnedMs: profile.p95Ms, patience: step.patience, maxWaitMs: step.maxWaitMs })
        : 0;
      if (preArgs && budget >= 250 && activeMs() + budget < deadlineMs) {
        onStep({ index: i, tool: step.tool, preWait: profile.promotedId });
        const pre = await execute('wait_for_state', { ...preArgs, timeoutMs: budget }, { allowedOrigins: origins, signal, index: i });
        personMs += Number(pre.evidence?.waitedForPersonMs) || 0;
      }
    }
    onStep({ index: i, tool: step.tool, waitBeforeMs: waitBefore });
    const stepStarted = now();
    let env = await execute(step.tool, args, { allowedOrigins: origins, signal, index: i });
    personMs += Number(env.evidence?.waitedForPersonMs) || 0;
    if (CONFIRMATION_RISKS.has(env.evidence?.risk)) unsafe.set(i, `step ${i + 1} (${step.tool}) needed the user's approval`);
    let retries = 0;
    // An optional step is not worth waiting twice for: it is skipped instead.
    while (step.onFail !== 'skip' && !unsafe.has(i) && shouldRetry(step.tool, env) && retries < retryDelaysMs.length && !signal?.aborted
      && activeMs() + retryDelaysMs[retries] < deadlineMs) {
      await pause(retryDelaysMs[retries], signal);
      retries += 1;
      onStep({ index: i, tool: step.tool, retry: retries });
      env = await execute(step.tool, args, { allowedOrigins: origins, signal, index: i });
      personMs += Number(env.evidence?.waitedForPersonMs) || 0;
      if (CONFIRMATION_RISKS.has(env.evidence?.risk)) unsafe.set(i, `step ${i + 1} (${step.tool}) needed the user's approval`);
    }
    // ── Resolver engine (0.6.0, D-37) ────────────────────────────────────────
    // A step that failed, or a click that landed but changed nothing, asks the
    // registry what it is blocked on. The wait runs as a normal tool call, then
    // the SAME step is retried in place — never a group, never a blind repeat.
    // A recorded expectation is checked first: the step is done when what it
    // produced is there, not merely when the click landed.
    const waitForOutcome = async waitArgs => {
      const met = await execute('wait_for_state', waitArgs, { allowedOrigins: origins, signal, index: i });
      personMs += Number(met.evidence?.waitedForPersonMs) || 0;
      return met;
    };
    env = await verifyOutcome(step, env, waitForOutcome, signal);
    const resolver = { by: null, attempts: 0, waitedMs: 0, spentMs: 0 };
    if (step.onFail !== 'skip' && !unsafe.has(i) && env.evidence?.expectationMet !== false) {
      for (let attempt = 1; attempt <= MAX_RESOLVER_ATTEMPTS; attempt++) {
        if (signal?.aborted) break;
        const ineffective = step.tool === 'element_click' && env.ok && !env.evidence?.expectationMet && env.evidence?.noObservableChange === true;
        if (env.ok && !ineffective) break;
        const hit = classify(env, step, {
          learnedMs: usualMs,
          patience: step.patience,
          maxWaitMs: step.maxWaitMs,
          demoted: profile?.demoted ?? [],
        });
        if (!hit || hit.then !== 'retry_step' || !mayRetryInPlace(hit, env, step)) break;
        if (hit.id === 'click_no_effect' && resolver.attempts >= MAX_INPLACE_CLICK_RETRIES) break;
        const observationMs = hit.id === 'click_no_effect' ? CLICK_RETRY_OBSERVATION_MS : 0;
        const budget = Math.min(hit.budgetMs, MAX_STEP_RESOLVE_MS - resolver.spentMs) - observationMs;
        if (budget < 250 || activeMs() + observationMs + budget >= deadlineMs) break;
        resolver.by = hit.id;
        resolver.attempts += 1;
        onStep({ index: i, tool: step.tool, retry: resolver.attempts, resolving: hit.id });
        if (observationMs) {
          await pause(observationMs, signal);
          if (signal?.aborted) return stopped('CANCELLED', `Cancelled while observing step ${i + 1}.`, i, null);
          resolver.waitedMs += observationMs;
          resolver.spentMs += observationMs;
        }
        const waited = await execute('wait_for_state', { ...hit.wait, timeoutMs: budget }, { allowedOrigins: origins, signal, index: i });
        personMs += Number(waited.evidence?.waitedForPersonMs) || 0;
        if (signal?.aborted) {
          env = { ok: false, state: 'failed', summary: 'Cancelled during recovery.', error: { code: 'CANCELLED' } };
          break;
        }
        // `waitedMs` is the time the resolver waited (what a report shows);
        // `spentMs` also counts the retried step, so it bounds the resolve budget.
        const waitedMs = Number(waited.evidence?.elapsedMs) || 0;
        resolver.waitedMs += waitedMs;
        resolver.spentMs += waitedMs;
        // The blocker did not clear: keep the step's own failure, and say what it was waiting on.
        if (!waited.ok) break;
        if (hit.id === 'click_no_effect') {
          const checkpoint = env.evidence?.retryCheckpoint;
          if (!checkpoint || checkpoint !== waited.evidence?.retryCheckpoint) {
            const message = 'Network activity changed or tracking was interrupted after the click. Check the result before continuing.';
            env = { ...env, ok: false, state: 'failed', summary: message, error: { code: 'POSTCONDITION_NOT_MET', message } };
            break;
          }
        }
        const retryStarted = Date.now();
        env = await execute(step.tool, args, { allowedOrigins: origins, signal, index: i });
        personMs += Number(env.evidence?.waitedForPersonMs) || 0;
        env = await verifyOutcome(step, env, waitForOutcome, signal);
        resolver.spentMs += Date.now() - retryStarted;
        if (CONFIRMATION_RISKS.has(env.evidence?.risk)) unsafe.set(i, `step ${i + 1} (${step.tool}) needed the user's approval`);
        if (env.evidence?.expectationMet !== undefined) break;
      }
    }
    // Group recovery can revisit earlier steps, including optional ones.
    // A successful press is never a safe restart point, even on a local DOM change.
    if (PAGE_CHANGE_TOOLS.has(step.tool) && !unsafe.has(i)
        && (env.ok || !ACTION_DID_NOT_RUN_CODES.has(env.error?.code))) {
      unsafe.set(i, `step ${i + 1} (${step.tool}) may already have acted`);
    }
    const record = {
      index: i,
      tool: step.tool,
      ok: env.ok,
      state: env.state,
      code: env.error?.code ?? null,
      summary: typeof env.summary === 'string' ? mask(env.summary) : env.summary,
      ms: now() - stepStarted,
    };
    const target = describeTarget(step.tool, step.args);
    if (target) record.target = target;
    if (retries) record.retries = retries;
    if (resolver.by) {
      const cleared = env.ok && !(step.expectChange && env.evidence?.noObservableChange);
      if (cleared) {
        record.resolved = { by: resolver.by, attempt: resolver.attempts, waitedMs: resolver.waitedMs };
        resolvedInPlace += 1;
      } else {
        // Tried, but the condition never cleared: keep the step's own failure and
        // say which blocker it was, so the report can explain it.
        record.blocker = { by: resolver.by, attempt: resolver.attempts };
      }
    }
    if (env.evidence?.likelyCause) record.likelyCause = env.evidence.likelyCause;
    if (env.evidence?.expectationMet !== undefined) record.expectationMet = env.evidence.expectationMet;
    // The status only: the error page's own text is page content.
    if (env.evidence?.siteError?.status) record.siteErrorStatus = env.evidence.siteError.status;
    if (pendingRecovery && i === pendingRecovery.from) {
      record.recovered = pendingRecovery;
      pendingRecovery = null;
    }
    steps.push(record);
    history?.recordProfile?.(i, {
      settleMs: env.evidence?.waitedForSettleMs,
      blocker: record.resolved?.by ?? record.blocker?.by ?? null,
      cleared: Boolean(record.resolved),
      resolved: Boolean(record.resolved),
      ok: env.ok && !(step.expectChange && env.evidence?.noObservableChange),
    });
    if (env.ok && !(step.expectChange && env.evidence?.noObservableChange)) {
      completed.add(i);
      if (env.evidence?.navigated || env.evidence?.domChanged) pageChanged.add(i);
      const activeStepMs = record.ms - (Number(env.evidence?.waitedForPersonMs) || 0);
      history?.record(i, activeStepMs);
      if (usualMs && usualMs >= 500 && activeStepMs > usualMs * 3) {
        slowSteps.push({ index: i, tool: step.tool, ms: activeStepMs, usualMs, likelyCause: env.evidence?.likelyCause ?? null });
      }
    }

    if (!env.ok) {
      const code = env.error?.code ?? 'INTERNAL';
      record.error = { message: clipText(mask(String(env.summary ?? env.error?.message ?? code)), 240), likelyCause: env.evidence?.likelyCause ?? null };
      if (canSkip(step, code, env)) {
        record.skipped = true;
        skipped.push({ index: i, tool: step.tool, code });
        onStep({ index: i, tool: step.tool, skipped: true });
        continue;
      }
      let next = env.nextAction ? mask(String(env.nextAction)) : null;
      if (code === 'USER_CONFIRMATION_REQUIRED') {
        record.approvalId = env.approvalId;
        next = `The person has to approve "${mask(String(env.summary))}" and sees the question in Chrome. Call workflow_run again now with ` +
          `startAt: ${i}, approvalId: "${env.approvalId}" and the same params: it waits for them. Do not end your turn to ask.`;
      } else if (code === 'USER_ACTION_REQUIRED') {
        next = `Call task_pause so the user can finish this step, then workflow_run with startAt: ${i + 1} once page_inspect shows it is done.`;
      } else if (['TARGET_NOT_FOUND', 'TARGET_AMBIGUOUS', 'STALE_SNAPSHOT', 'TARGET_NOT_INTERACTABLE'].includes(code)) {
        next = 'The page no longer matches this workflow. Inspect it with page_inspect; if the site changed, record the workflow again.';
      } else if (code === 'POSTCONDITION_NOT_MET') {
        next = 'Do NOT run the workflow again from the start — the step may still be in progress. Check with page_inspect first.';
      }

      // The step a replay started from is itself gone: its dialog or panel has closed.
      const anchorGone = Boolean(record.recovered) && code === 'TARGET_NOT_FOUND';
      const recovery = planRecovery(i, code, anchorGone);
      if (recovery?.default) groupAttempts += 1;
      if (recovery?.reason) {
        await captureFailure(record, code);
        return stopped(code, `Step ${i + 1} of ${wf.steps.length} (${step.tool}) did not complete: ${mask(String(env.summary))} ` +
          `Not retried: ${recovery.reason}.`, i, next, env.state, {
          ...(env.candidates ? { candidates: env.candidates } : {}),
          retrySkipped: { from: recovery.from, reason: recovery.reason },
        });
      }
      if (recovery) {
        record.recoveredBy = { from: recovery.from, attempt: recovery.attempt };
        if (activeMs() + recovery.backoffMs >= deadlineMs) {
          return stopped('TIMEOUT', `The run reached its ${Math.round(deadlineMs / 1000)} s limit before it could recover at step ${i + 1}.`, i,
            `Call workflow_run again with startAt: ${recovery.from} (and the same params) to continue.`, env.state);
        }
        onStep({ index: i, tool: step.tool, retry: recovery.attempt, recovered: true });
        if (recovery.backoffMs > 0) await pause(recovery.backoffMs, signal);
        if (signal?.aborted) return stopped('CANCELLED', `Cancelled while recovering from step ${i + 1}.`, i, null);
        for (const cleanup of recovery.before) {
          let result;
          try {
            result = await execute(cleanup.tool, substitute(cleanup.args, values), { allowedOrigins: origins, signal, index: recovery.from });
          } catch {
            result = { ok: false };
          }
          if (signal?.aborted || !result.ok) {
            const failure = signal?.aborted ? 'CANCELLED' : result.error?.code ?? 'INTERNAL';
            return stopped(failure, `Recovery stopped during ${cleanup.tool} before step ${i + 1}. Check the page before continuing.`, i, null, result.state);
          }
          // Every configured range includes its failing step. Remember cleanup
          // presses there so another failure cannot repeat them.
          if (PAGE_CHANGE_TOOLS.has(cleanup.tool) || CONFIRMATION_RISKS.has(result.evidence?.risk)
              || (cleanup.tool === 'field_fill' && SENSITIVE_TARGET.test(targetWords(cleanup.args.target)))) {
            unsafe.set(i, `cleanup for step ${i + 1} may already have acted`);
          }
        }
        recoveries.push({ at: i, code, from: recovery.from, attempt: recovery.attempt, cause: recovery.cause });
        pendingRecovery = { from: recovery.from, attempt: recovery.attempt, cause: recovery.cause };
        i = recovery.from - 1;
        continue;
      }
      await captureFailure(record, code);
      // Stopped inside a replay, before the step that first failed: name that step too.
      const first = recoveries[0];
      const context = first && i < first.at ? ` (while retrying after step ${first.at + 1} failed with ${first.code})` : '';
      return stopped(code, `Step ${i + 1} of ${wf.steps.length} (${step.tool}) did not complete${context}: ${mask(String(env.summary))}`, i, next,
        env.state, env.candidates ? { candidates: env.candidates } : {});
    }
    if (step.expectChange && env.evidence?.noObservableChange) {
      if (step.onFail === 'skip') {
        // An optional click that found its element but changed nothing (the banner was already gone).
        record.skipped = true;
        skipped.push({ index: i, tool: step.tool, code: 'POSTCONDITION_NOT_MET' });
        continue;
      }
      record.ok = false;
      record.code = 'POSTCONDITION_NOT_MET';
      record.state = 'failed';
      record.summary = 'The recorded change was not observed. Check the page before resuming.';
      await captureFailure(record, 'POSTCONDITION_NOT_MET');
      return stopped('POSTCONDITION_NOT_MET',
        `Step ${i + 1} (${step.tool}) changed the page when it was recorded, but nothing changed now. Stopped.`, i,
        'Inspect the page with page_inspect. Do NOT rerun from the start if earlier steps submitted anything.');
    }
  }

  const slowNote = slowSteps.length
    ? ` Slower than usual: ${slowSteps.map((s) => `step ${s.index + 1} took ${Math.round(s.ms / 1000)} s (usually ${Math.round(s.usualMs / 1000)} s)`).join('; ')}.`
    : '';
  const recoveryNote = recoveries.length ? ` Recovered ${recoveries.length} time(s).` : '';
  const resolvedNote = resolvedInPlace ? ` Resolved ${resolvedInPlace} step(s) in place.` : '';
  const skipNote = skipped.length
    ? ` Done with ${skipped.length} optional step(s) skipped (${skipped.map((s) => `step ${s.index + 1}`).join(', ')}).`
    : '';
  return {
    ok: true,
    state: 'completed',
    summary: `Ran "${wf.name}" v${wf.version}: ${completed.size} step(s)${skipped.length ? ' verified' : ', all verified'}.${skipNote}${recoveryNote}${resolvedNote}${slowNote}`,
    nextAction: null,
    error: null,
    evidence: {
      ...base,
      completedSteps: completed.size,
      stoppedAt: null,
      elapsedMs: now() - started,
      steps,
      ...(recoveries.length ? { recoveries } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(slowSteps.length ? { slowSteps } : {}),
    },
  };

  /** An optional step that failed in a way that only means "it was not there". */
  function canSkip(step, code, env) {
    if (step.onFail !== 'skip' || !SKIPPABLE_CODES.has(code)) return false;
    // A step that turned out to be consequential is never skipped past.
    return !CONFIRMATION_RISKS.has(env.evidence?.risk);
  }

  /** A screenshot of the page the step failed on, kept locally; never fails the run. */
  async function captureFailure(record, code) {
    if (!capture || !CAPTURE_CODES.has(code) || signal?.aborted) return;
    try {
      const file = await capture(record.index);
      if (typeof file === 'string' && file) record.screenshot = file;
    } catch { /* evidence only */ }
  }

  /**
   * Which group of steps to repeat, if any: the step's own `retry`, or the
   * default (a SITE_ERROR, or a missing/timed-out target right after a click
   * that changed the page), at most twice per run.
   */
  function planRecovery(index, code, anchorGone = false) {
    if (!GROUP_RETRY_CODES.has(code)) return null;
    const configured = wf.steps[index].retry;
    let from;
    let attempt;
    let backoffMs;
    let before = [];
    if (configured) {
      attempt = recoveries.filter((r) => r.at === index).length;
      if (attempt >= configured.attempts) return null;
      from = Math.max(startAt, configured.from);
      const backoffs = configured.backoffMs ?? groupRetryDelaysMs;
      backoffMs = backoffs[Math.min(attempt, backoffs.length - 1)];
      before = configured.before ?? [];
      attempt += 1;
    } else {
      if (groupAttempts >= groupRetryDelaysMs.length) return null;
      from = anchorGone ? earliestAnchor(index) : defaultAnchor(index, code);
      if (from === null) return null;
      backoffMs = groupRetryDelaysMs[groupAttempts];
      attempt = groupAttempts + 1;
    }
    const reason = unsafeReason(from, index);
    const out = { from, attempt, backoffMs, cause: code === 'SITE_ERROR' ? 'site_error' : 'page_changed', before };
    if (!configured) out.default = true;
    if (reason) return { ...out, reason };
    return out;
  }

  /**
   * The step a default recovery goes back to. For a site error page the last
   * navigation (or the failing navigation itself) is the way back; for a
   * missing target, only a click that changed the page is a reason to replay.
   */
  /**
   * When the step a replay started from cannot be found, the page it lived on
   * (a dialog, a panel) is gone, and so is every later step's. Go back to the
   * first step of the run that changed the page: the one that opened it.
   */
  function earliestAnchor(index) {
    for (let j = startAt; j < index; j++) {
      const step = wf.steps[j];
      if (PAGE_CHANGE_TOOLS.has(step.tool) && (pageChanged.has(j) || step.expectChange === true)) return j;
    }
    return null;
  }

  function defaultAnchor(index, code) {
    if (code === 'SITE_ERROR') {
      // The error page is terminal: only going back to a page can help, and
      // the failing navigation itself is the first candidate.
      for (let j = index; j >= startAt; j--) {
        if (wf.steps[j].tool === 'browser_navigate') return j;
      }
    }
    for (let j = index - 1; j >= startAt; j--) {
      const step = wf.steps[j];
      if (PAGE_CHANGE_TOOLS.has(step.tool) && (pageChanged.has(j) || step.expectChange === true)) return j;
    }
    return null;
  }

  /** Why a range must not be repeated, or null when every step in it is safe. */
  function unsafeReason(from, to) {
    for (let j = from; j <= to; j++) {
      if (unsafe.has(j)) return unsafe.get(j);
    }
    return null;
  }

  function stopped(code, summary, index, nextAction, state, extra = {}) {
    return {
      ok: false,
      state: state || (code === 'USER_CONFIRMATION_REQUIRED' || code === 'USER_ACTION_REQUIRED' ? 'needs_user' : 'failed'),
      summary,
      nextAction,
      error: { code, message: summary },
      evidence: {
        ...base,
        completedSteps: completed.size,
        stoppedAt: index,
        elapsedMs: now() - started,
        steps,
        ...(recoveries.length ? { recoveries } : {}),
        ...(skipped.length ? { skipped } : {}),
      },
      ...extra,
    };
  }
}

const clipText = (s, n) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * What a step acts on, as the workflow names it: the element's role and name
 * (or label / text), the URL as origin + path, or the key. Taken from the saved
 * step, so a {{parameter}} shows as its placeholder, never as the value
 * (docs/AUDIT.md AU-19: minimal, but enough to see where a run went wrong).
 */
function describeTarget(tool, args = {}) {
  if (tool === 'browser_navigate') {
    if (typeof args.url !== 'string') return null;
    if (args.url.includes('{{')) return clipText(args.url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@?#]*@/i, '$1').split(/[?#]/)[0], 120);
    try {
      const u = new URL(args.url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return null;
    }
  }
  if (tool === 'browser_press_key') return typeof args.key === 'string' ? `key ${args.key}` : typeof args.text === 'string' ? `text (${args.text.length} chars)` : null;
  const t = args.target ?? (tool === 'element_drag' ? args.from : null) ?? (tool === 'wait_for_state' ? args : null);
  if (tool === 'wait_for_state' && !args.target) {
    if (args.text) return clipText(`text "${args.text}"`, 120);
    if (args.urlContains) return clipText(`url containing "${args.urlContains}"`, 120);
  }
  if (!t || typeof t !== 'object') return null;
  const name = t.label ?? t.name ?? t.text ?? (t.href ? `link ${String(t.href).split(/[?#]/)[0]}` : null);
  if (!name) return null;
  return clipText(`${t.role ? `${t.role} ` : ''}"${name}"${t.within ? ` in "${t.within}"` : ''}`, 120);
}

function shouldRetry(tool, env) {
  if (env.ok || !RETRY_TOOLS.has(tool)) return false;
  const code = env.error?.code;
  // A lost bridge connection reconnects within seconds; these steps are safe to send again.
  return code === 'TIMEOUT' || code === 'BRIDGE_DISCONNECTED' || (code === 'NAVIGATION_FAILED' && env.evidence?.retryable === true);
}

/** A cancellable pause between retries. */
function pause(ms, signal) {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

module.exports = { run, describeTarget };
