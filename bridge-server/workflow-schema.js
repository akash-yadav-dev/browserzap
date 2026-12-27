/**
 * BrowserZap — what a saved workflow may contain (docs/WORKFLOWS.md, ADR-005).
 *
 * The one place that decides whether a workflow definition is acceptable, and
 * how its {{parameters}} are filled in for a run. Used by the store (every file
 * read from disk is re-validated like a new one), the recorder, the runner and
 * pro/. Security rules that live here, in one file:
 *
 *   - names are checked against NAME_PATTERN before they become a path
 *     (checkName)
 *   - refs and approval ids are refused in a saved step; a literal value next
 *     to a sensitive target is refused (SENSITIVE_SOURCE, one definition)
 *   - size and nesting limits: MAX_STEPS, MAX_PARAMS, MAX_PARAM_CHARS,
 *     MAX_ORIGINS, MAX_ARGS_DEPTH
 *   - only STEP_TOOLS may be called by a step, and each step's arguments go
 *     through the same validateArguments as a live call
 *
 * No state and no file access.
 */

'use strict';

const { MCP_TOOLS, validateArguments } = require('./tools');
const { LIMITS } = require('./limits');

const SCHEMA_VERSION = 1;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PARAM_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/g;
const MAX_STEPS = 100;
const MAX_PARAMS = 40;
const MAX_PARAM_CHARS = 10_000;

const MAX_ORIGINS = 10;

const DEFAULT_STEP_TIMEOUT_MS = LIMITS.DEFAULT_TARGET_WAIT_MS;
const MAX_STEP_TIMEOUT_MS = LIMITS.MAX_WAIT_MS;
/** A step's own pacing: the person's setting, bounded (ADR-007, "pacing set by the person"). */
const MAX_PACING_MS = LIMITS.MAX_STEP_PACING_MS;
/** Step-group recovery bounds (docs/WORKFLOWS.md §4.7). */
const MAX_RETRY_ATTEMPTS = 3;
const MAX_RETRY_BACKOFFS = 3;
const MAX_CLEANUP_STEPS = 5;

/**
 * Steps a workflow may mark `onFail: "skip"`: a "dismiss the banner" click, an
 * Escape, a scroll, a wait for a toast. Never a fill or a select (they change
 * data) and never a navigation (the rest of the run depends on it).
 */
const SKIPPABLE_TOOLS = new Set(['element_click', 'browser_press_key', 'browser_scroll', 'wait_for_state', 'element_hover', 'text_select']);

/** Tools a workflow step may call: the ones that change or wait on the page. */
const STEP_TOOLS = new Set([
  'browser_navigate', 'element_click', 'field_fill', 'select_option',
  'wait_for_state', 'browser_press_key', 'browser_scroll',
  // 0.9: a recorded task can move a card, select a phrase to format it, or open a hover menu.
  'element_drag', 'text_select', 'element_hover',
]);

/**
 * The words the page engine treats as sensitive (src/types/sensitive.ts; the
 * contract test keeps the two identical). A literal value next to one is
 * refused at save time.
 */
const SENSITIVE_SOURCE = String.raw`pass(word|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one[-\s]?time|2fa|\bmfa\b|security code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|card[\s_-]?(number|pin\b|holder|verification|cv[cv]|exp(\b|_|ir|[my]))|name on (the |your )?card|(credit|debit)[\s_-]?card|social security|\bssn\b|\biban\b|routing number|account number|\ba\/?c\.? ?(no|number)\b|sort[\s_-]?code|\bbsb\b|\bifsc\b|kartennummer|kreditkarte|karteninhaber|prüfnummer|numéro de (la )?carte|titulaire de la carte|cryptogramme|número de (la )?tarjeta|titular de la tarjeta|código de seguridad|numero (della )?carta|titolare della carta|número do cartão|titular do cartão|código de segurança|kaartnummer|numer karty|номер карты|kart numarası|卡号|卡號|信用卡|カード番号|카드 ?번호|कार्ड नंबर|tax id|national id|passport`;
const SENSITIVE_TARGET = new RegExp(SENSITIVE_SOURCE, 'i');

class WorkflowError extends Error {
  constructor(code, message, nextAction = null) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

function checkName(name) {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new WorkflowError('INVALID_ARGUMENT',
      'Workflow names use lowercase letters, digits, "-" and "_" (1–64 characters, starting with a letter or digit).');
  }
}

// ─── Validation ──────────────────────────────────────────────────────────────

/** Real step arguments nest a few levels (expect.target.within); this leaves room and stops a hostile value. */
const MAX_ARGS_DEPTH = 8;

/** How many levels of objects and arrays `value` has, counted without recursion and stopping once past the limit. */
function nestingDepth(value, limit = MAX_ARGS_DEPTH) {
  let deepest = 0;
  const stack = [[value, 1]];
  while (stack.length) {
    const [item, depth] = stack.pop();
    if (!item || typeof item !== 'object') continue;
    deepest = Math.max(deepest, depth);
    if (deepest > limit) return deepest;
    for (const child of Object.values(item)) stack.push([child, depth + 1]);
  }
  return deepest;
}

function hasRef(value) {
  if (!value || typeof value !== 'object') return false;
  if (Object.hasOwn(value, 'ref')) return true;
  return Object.values(value).some((v) => typeof v === 'object' && hasRef(v));
}

function placeholdersIn(value, out = new Set()) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(PLACEHOLDER)) out.add(m[1]);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) placeholdersIn(v, out);
  }
  return out;
}

function targetWords(target) {
  if (!target || typeof target !== 'object') return '';
  return [target.name, target.label, target.text, target.within].filter((s) => typeof s === 'string').join(' ');
}

function originOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** Fields a saved step may carry. `retry` is not allowed inside a cleanup step: no retries within retries. */
const STEP_FIELDS = ['tool', 'args', 'expectChange', 'note', 'waitBeforeMs', 'retry', 'onFail', 'patience', 'maxWaitMs', 'expect'];
const CLEANUP_STEP_FIELDS = ['tool', 'args', 'expectChange', 'note'];

/**
 * Check one step and return its canonical form, or throw a step-numbered
 * reason. Used for saved steps and for the cleanup steps of a group retry.
 */
function canonicalStep(step, at, allowed = STEP_FIELDS) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) throw new WorkflowError('INVALID_ARGUMENT', `${at} must be an object.`);
  for (const key of Object.keys(step)) {
    if (!allowed.includes(key)) throw new WorkflowError('INVALID_ARGUMENT', `${at}.${key} is not a known step field.`);
  }
  if (!STEP_TOOLS.has(step.tool)) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}: "${step.tool}" cannot be a workflow step (allowed: ${[...STEP_TOOLS].join(', ')}).`);
  }
  const args = step.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new WorkflowError('INVALID_ARGUMENT', `${at}.args must be an object.`);
  // The helpers below walk args recursively; a deeply nested value must not be able to exhaust the stack.
  if (nestingDepth(args) > MAX_ARGS_DEPTH) throw new WorkflowError('INVALID_ARGUMENT', `${at}.args is nested more than ${MAX_ARGS_DEPTH} levels deep.`);
  if (Object.hasOwn(args, 'approvalId')) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}: approvals are given per run, never stored in a workflow.`);
  }
  if (hasRef(args)) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}: refs only live as long as one page; use role + name, label, href or text.`);
  }
  const tool = MCP_TOOLS.find((t) => t.name === step.tool);
  const problem = validateArguments(tool, args);
  if (problem) throw new WorkflowError('INVALID_ARGUMENT', `${at} (${step.tool}): ${problem.replace(/^arguments/, 'args')}`);

  if (step.tool === 'field_fill' && placeholdersIn(args.value).size === 0 && SENSITIVE_TARGET.test(targetWords(args.target))) {
    throw new WorkflowError('INVALID_ARGUMENT',
      `${at}: "${targetWords(args.target)}" looks like a sensitive field; a workflow never stores a value for it.`,
      'Remove the step, or hand the field to the user with task_pause when the workflow stops before it.');
  }
  const out = { tool: step.tool, args };
  if (step.expectChange === true) out.expectChange = true;
  if (typeof step.note === 'string' && step.note) out.note = step.note.slice(0, 200);
  // How patient this step is with a blocker (0.6.0): a multiplier, never a hidden pause.
  if (step.patience !== undefined) {
    if (!['fast', 'normal', 'patient'].includes(step.patience)) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.patience must be "fast", "normal" or "patient".`);
    }
    out.patience = step.patience;
  }
  if (step.maxWaitMs !== undefined) {
    if (!Number.isInteger(step.maxWaitMs) || step.maxWaitMs < 100 || step.maxWaitMs > MAX_STEP_TIMEOUT_MS) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.maxWaitMs must be an integer from 100 to ${MAX_STEP_TIMEOUT_MS}.`);
    }
    out.maxWaitMs = step.maxWaitMs;
  }
  if (step.expect !== undefined) out.expect = canonicalExpect(step.expect, `${at}.expect`);
  return out;
}

/**
 * What a step produced when it was recorded (0.6.0): a dialog that appeared, a
 * request it started (method + path fragment, ids templated), and how long the
 * page took to settle. Replay waits for this before calling the step done.
 */
function canonicalExpect(expect, at) {
  if (!expect || typeof expect !== 'object' || Array.isArray(expect)) throw new WorkflowError('INVALID_ARGUMENT', `${at} must be an object.`);
  const allowed = ['appears', 'request', 'settleMs'];
  for (const key of Object.keys(expect)) {
    if (!allowed.includes(key)) throw new WorkflowError('INVALID_ARGUMENT', `${at}.${key} is not a known expectation field.`);
  }
  const out = {};
  if (expect.appears !== undefined) {
    if (!expect.appears || typeof expect.appears !== 'object' || Array.isArray(expect.appears)) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.appears must be a target object.`);
    }
    if (hasRef({ target: expect.appears })) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.appears: refs only live as long as one page; use role + name, label or text.`);
    }
    out.appears = expect.appears;
  }
  if (expect.request !== undefined) {
    const request = expect.request;
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.request must be an object.`);
    }
    const normalized = {};
    if (request.method !== undefined) {
      if (typeof request.method !== 'string' || !request.method || request.method.length > 16) {
        throw new WorkflowError('INVALID_ARGUMENT', `${at}.request.method must be a short HTTP method.`);
      }
      normalized.method = request.method.toUpperCase();
    }
    if (typeof request.pathContains !== 'string' || !request.pathContains || request.pathContains.length > 200) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.request.pathContains must be a path fragment (1–200 characters).`);
    }
    normalized.pathContains = request.pathContains;
    out.request = normalized;
  }
  if (expect.settleMs !== undefined) {
    if (!Number.isInteger(expect.settleMs) || expect.settleMs < 0 || expect.settleMs > MAX_PACING_MS) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.settleMs must be an integer from 0 to ${MAX_PACING_MS}.`);
    }
    out.settleMs = expect.settleMs;
  }
  if (Object.keys(out).length === 0) throw new WorkflowError('INVALID_ARGUMENT', `${at} needs appears, request or settleMs.`);
  return out;
}

/** A step's own pacing, bounded. */
function checkPacing(value, at) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_PACING_MS) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at} must be an integer from 0 to ${MAX_PACING_MS}.`);
  }
  return value;
}

/**
 * `retry` on a step: which earlier step to repeat, how often, after what
 * backoff, and optional cleanup steps. `from` can never point past the step it
 * is on (that would repeat nothing or the future).
 */
function canonicalRetry(retry, index, at) {
  if (!retry || typeof retry !== 'object' || Array.isArray(retry)) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}.retry must be an object.`);
  }
  for (const key of Object.keys(retry)) {
    if (!['from', 'attempts', 'backoffMs', 'before'].includes(key)) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}.retry.${key} is not a known retry field.`);
    }
  }
  if (!Number.isInteger(retry.from) || retry.from < 0 || retry.from > index) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}: retry.from must be a step index from 0 to ${index} (this step), not ${retry.from}.`);
  }
  if (!Number.isInteger(retry.attempts) || retry.attempts < 1 || retry.attempts > MAX_RETRY_ATTEMPTS) {
    throw new WorkflowError('INVALID_ARGUMENT', `${at}: retry.attempts must be an integer from 1 to ${MAX_RETRY_ATTEMPTS}.`);
  }
  const out = { from: retry.from, attempts: retry.attempts };
  if (retry.backoffMs !== undefined) {
    if (!Array.isArray(retry.backoffMs) || retry.backoffMs.length === 0 || retry.backoffMs.length > MAX_RETRY_BACKOFFS) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}: retry.backoffMs must list 1 to ${MAX_RETRY_BACKOFFS} waits in ms.`);
    }
    out.backoffMs = retry.backoffMs.map((ms) => {
      if (!Number.isInteger(ms) || ms < 0 || ms > MAX_PACING_MS) {
        throw new WorkflowError('INVALID_ARGUMENT', `${at}: retry.backoffMs entries must be integers from 0 to ${MAX_PACING_MS}.`);
      }
      return ms;
    });
  }
  if (retry.before !== undefined) {
    if (!Array.isArray(retry.before) || retry.before.length > MAX_CLEANUP_STEPS) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}: retry.before must be a list of at most ${MAX_CLEANUP_STEPS} cleanup steps.`);
    }
    out.before = retry.before.map((step, j) => canonicalStep(step, `${at}.retry.before[${j}]`, CLEANUP_STEP_FIELDS));
  }
  return out;
}

/**
 * Check a workflow definition and return its canonical form. Throws
 * WorkflowError(INVALID_ARGUMENT) with a precise, step-numbered message.
 */
function normalise(data, { name }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new WorkflowError('INVALID_ARGUMENT', 'A workflow must be an object.');
  if (data.schema !== undefined && data.schema !== SCHEMA_VERSION) {
    throw new WorkflowError('INVALID_ARGUMENT', `Unsupported workflow schema ${data.schema} (this BrowserZap reads ${SCHEMA_VERSION}).`);
  }
  checkName(name);
  if (data.name !== undefined && data.name !== name) throw new WorkflowError('INVALID_ARGUMENT', `The file says its name is "${data.name}", not "${name}".`);

  const description = typeof data.description === 'string' ? data.description.slice(0, 500) : '';
  const steps = data.steps;
  if (!Array.isArray(steps) || steps.length === 0) throw new WorkflowError('INVALID_ARGUMENT', 'A workflow needs at least one step.');
  if (steps.length > MAX_STEPS) throw new WorkflowError('INVALID_ARGUMENT', `A workflow can have at most ${MAX_STEPS} steps.`);

  const used = new Set();
  const origins = new Set();
  const outSteps = steps.map((step, i) => {
    const at = `step ${i + 1}`;
    const out = canonicalStep(step, at);
    if (step.tool === 'browser_navigate') {
      const origin = originOf(out.args.url);
      if (origin) origins.add(origin);
    }
    placeholdersIn(out.args, used);
    if (step.waitBeforeMs !== undefined) out.waitBeforeMs = checkPacing(step.waitBeforeMs, `${at}.waitBeforeMs`);
    if (step.onFail !== undefined) {
      if (step.onFail !== 'stop' && step.onFail !== 'skip') {
        throw new WorkflowError('INVALID_ARGUMENT', `${at}.onFail must be "stop" or "skip".`);
      }
      if (step.onFail === 'skip') {
        if (!SKIPPABLE_TOOLS.has(out.tool)) {
          throw new WorkflowError('INVALID_ARGUMENT',
            `${at}: a ${out.tool} step cannot be skipped (only ${[...SKIPPABLE_TOOLS].join(', ')} can be optional).`);
        }
        if (step.retry !== undefined) throw new WorkflowError('INVALID_ARGUMENT', `${at}: an optional step (onFail "skip") cannot also retry.`);
        out.onFail = 'skip';
      }
    }
    if (step.retry !== undefined) {
      out.retry = canonicalRetry(step.retry, i, at);
      // A parameter used only by a cleanup step is still a parameter.
      for (const cleanup of out.retry.before ?? []) placeholdersIn(cleanup.args, used);
    }
    return out;
  });

  for (const origin of Array.isArray(data.origins) ? data.origins : []) {
    const o = originOf(origin);
    if (!o) throw new WorkflowError('INVALID_ARGUMENT', `"${origin}" is not an http(s) origin.`);
    origins.add(o);
  }
  if (origins.size === 0) {
    throw new WorkflowError('INVALID_ARGUMENT', 'A workflow must be tied to at least one origin.',
      'Start it with a browser_navigate step, or pass origins (e.g. ["https://example.com"]).');
  }
  if (origins.size > MAX_ORIGINS) throw new WorkflowError('INVALID_ARGUMENT', `A workflow can use at most ${MAX_ORIGINS} origins.`);

  const declared = data.params && typeof data.params === 'object' && !Array.isArray(data.params) ? data.params : {};
  const params = {};
  for (const key of new Set([...Object.keys(declared), ...used])) {
    if (!PARAM_PATTERN.test(key)) throw new WorkflowError('INVALID_ARGUMENT', `Parameter "${key}" must match ${PARAM_PATTERN}.`);
    const spec = declared[key] && typeof declared[key] === 'object' ? declared[key] : {};
    const param = { description: typeof spec.description === 'string' ? spec.description.slice(0, 200) : '' };
    if (spec.default !== undefined) {
      if (typeof spec.default !== 'string' || spec.default.length > MAX_PARAM_CHARS) {
        throw new WorkflowError('INVALID_ARGUMENT', `The default for "${key}" must be a string of at most ${MAX_PARAM_CHARS} characters.`);
      }
      param.default = spec.default;
    }
    params[key] = param;
  }
  // A default is stored in the file, so a parameter that feeds a sensitive field must be asked for each run (SEC-M4).
  // A retry's cleanup steps fill fields too, so they count the same.
  for (const step of outSteps.flatMap((s) => [s, ...(s.retry?.before ?? [])])) {
    if (step.tool !== 'field_fill' || !SENSITIVE_TARGET.test(targetWords(step.args.target))) continue;
    for (const key of placeholdersIn(step.args.value)) {
      if (params[key]?.default) {
        throw new WorkflowError('INVALID_ARGUMENT',
          `Parameter "${key}" fills "${targetWords(step.args.target)}", a sensitive field, so it cannot have a default: the file would keep the value.`,
          'Remove the default; the value is then asked for on every run.');
      }
    }
  }
  if (Object.keys(params).length > MAX_PARAMS) throw new WorkflowError('INVALID_ARGUMENT', `A workflow can have at most ${MAX_PARAMS} parameters.`);

  const out = {
    schema: SCHEMA_VERSION,
    name,
    description,
    version: Number.isInteger(data.version) && data.version > 0 ? data.version : 1,
    origins: [...origins],
    params,
    steps: outSteps,
  };
  if (data.pace !== undefined) {
    const pace = data.pace;
    if (!pace || typeof pace !== 'object' || Array.isArray(pace)) throw new WorkflowError('INVALID_ARGUMENT', 'pace must be an object.');
    for (const key of Object.keys(pace)) {
      if (key !== 'waitBeforeMs') throw new WorkflowError('INVALID_ARGUMENT', `pace.${key} is not a known pace field.`);
    }
    if (pace.waitBeforeMs !== undefined) out.pace = { waitBeforeMs: checkPacing(pace.waitBeforeMs, 'pace.waitBeforeMs') };
  }
  if (typeof data.createdAt === 'string') out.createdAt = data.createdAt;
  if (typeof data.updatedAt === 'string') out.updatedAt = data.updatedAt;
  return out;
}

// ─── Parameters ──────────────────────────────────────────────────────────────

/** Resolve the values for one run: supplied values, then defaults; every parameter must end up set. */
function resolveParams(wf, supplied = {}) {
  if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) {
    throw new WorkflowError('INVALID_ARGUMENT', 'params must be an object of strings.');
  }
  for (const key of Object.keys(supplied)) {
    if (!Object.hasOwn(wf.params, key)) {
      throw new WorkflowError('INVALID_ARGUMENT', `"${key}" is not a parameter of "${wf.name}" (it has: ${Object.keys(wf.params).join(', ') || 'none'}).`);
    }
    if (typeof supplied[key] !== 'string' || supplied[key].length > MAX_PARAM_CHARS) {
      throw new WorkflowError('INVALID_ARGUMENT', `params.${key} must be a string of at most ${MAX_PARAM_CHARS} characters.`);
    }
  }
  const values = {};
  const missing = [];
  for (const [key, spec] of Object.entries(wf.params)) {
    if (Object.hasOwn(supplied, key)) values[key] = supplied[key];
    else if (spec.default !== undefined) values[key] = spec.default;
    else missing.push(key);
  }
  if (missing.length) {
    throw new WorkflowError('INVALID_ARGUMENT', `Missing parameter(s) for "${wf.name}": ${missing.join(', ')}.`,
      'Call workflow_get to see what each parameter is for.');
  }
  return values;
}

function substitute(value, values) {
  if (typeof value === 'string') return value.replace(PLACEHOLDER, (_, key) => values[key]);
  if (Array.isArray(value)) return value.map((v) => substitute(v, values));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substitute(v, values);
    return out;
  }
  return value;
}

module.exports = {
  SCHEMA_VERSION,
  NAME_PATTERN,
  PARAM_PATTERN,
  MAX_STEPS,
  DEFAULT_STEP_TIMEOUT_MS,
  MAX_STEP_TIMEOUT_MS,
  SKIPPABLE_TOOLS,
  STEP_TOOLS,
  SENSITIVE_SOURCE,
  SENSITIVE_TARGET,
  WorkflowError,
  checkName,
  targetWords,
  originOf,
  normalise,
  resolveParams,
  substitute,
};
