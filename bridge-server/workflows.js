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
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { MCP_TOOLS, validateArguments } = require('./tools');
const { LIMITS, RUN_DEADLINE_MS, MAX_STEP_RESOLVE_MS, MAX_RESOLVER_ATTEMPTS, MAX_INPLACE_CLICK_RETRIES } = require('./limits');
const { classify, mayRetryInPlace, resolveBudget, resolverById, promotable, waitArgsFor, waitForRecordedExpectation, expectBudgetMs } = require('./resolvers');

const SCHEMA_VERSION = 1;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PARAM_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/g;
const MAX_STEPS = 100;
const MAX_PARAMS = 40;
const MAX_PARAM_CHARS = 10_000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_ORIGINS = 10;
/** A recorded step that waited this long marks the site as slow (see Recorder.observe). */
const SLOW_STEP_MS = 1000;
const DEFAULT_STEP_TIMEOUT_MS = LIMITS.DEFAULT_TARGET_WAIT_MS;
const MAX_STEP_TIMEOUT_MS = LIMITS.MAX_WAIT_MS;
/** A step's own pacing: the person's setting, bounded (ADR-007, "pacing set by the person"). */
const MAX_PACING_MS = LIMITS.MAX_STEP_PACING_MS;
/** Step-group recovery bounds (docs/WORKFLOWS.md §4.7). */
const MAX_RETRY_ATTEMPTS = 3;
const MAX_RETRY_BACKOFFS = 3;
const MAX_CLEANUP_STEPS = 5;
/** When nothing is configured: two group retries per run, after 2 s and then 5 s (a configured pace, not a wait for luck). */
const DEFAULT_GROUP_RETRY_DELAYS_MS = [2000, 5000];
/** Failures a group retry may recover from. */
const GROUP_RETRY_CODES = new Set(['SITE_ERROR', 'TARGET_NOT_FOUND', 'TIMEOUT']);
/** Steps whose success can change the page, so a later failure may be replayed from them. */
const PAGE_CHANGE_TOOLS = new Set(['element_click', 'browser_press_key', 'element_drag']);
/**
 * Steps a workflow may mark `onFail: "skip"`: a "dismiss the banner" click, an
 * Escape, a scroll, a wait for a toast. Never a fill or a select (they change
 * data) and never a navigation (the rest of the run depends on it).
 */
const SKIPPABLE_TOOLS = new Set(['element_click', 'browser_press_key', 'browser_scroll', 'wait_for_state', 'element_hover', 'text_select']);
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
/** Durations kept per step for learning how fast a site is (run history). */
const HISTORY_RUNS = 20;
/** Step-profile thresholds (0.6.0): learn after this many runs, promote a blocker seen this often, demote one never cleared. */
const PROFILE_MIN_RUNS = 3;
const PROFILE_PROMOTE_RATE = 0.6;
const PROFILE_DEMOTE_MISSES = 3;
/** How many runs the promotion rule looks at: a blocker that stops happening stops being promoted (A6-07). */
const PROFILE_WINDOW_RUNS = 10;

/** Steps that can ask for approval and are given the run's `approvalId` at `startAt` (a checkbox fill asks like a click). */
const APPROVAL_TOOLS = new Set(['element_click', 'browser_press_key', 'field_fill']);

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
const SENSITIVE_SOURCE = String.raw`pass(word|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one[-\s]?time|2fa|\bmfa\b|security code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|card ?number|credit ?card|social security|\bssn\b|\biban\b|routing number|account number|tax id|national id|passport`;
const SENSITIVE_TARGET = new RegExp(SENSITIVE_SOURCE, 'i');

class WorkflowError extends Error {
  constructor(code, message, nextAction = null) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

// ─── Store ───────────────────────────────────────────────────────────────────

function workflowsDir() {
  return path.join(configDir(), 'workflows');
}

function checkName(name) {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new WorkflowError('INVALID_ARGUMENT',
      'Workflow names use lowercase letters, digits, "-" and "_" (1–64 characters, starting with a letter or digit).');
  }
}

function fileFor(name) {
  checkName(name);
  return path.join(workflowsDir(), `${name}.json`);
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = `${JSON.stringify(data, null, 2)}\n`;
  if (Buffer.byteLength(body) > MAX_FILE_BYTES) {
    throw new WorkflowError('INVALID_ARGUMENT', `The workflow is larger than ${MAX_FILE_BYTES / 1024} KiB.`);
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_FILE_BYTES) throw new WorkflowError('INVALID_ARGUMENT', `${path.basename(file)} is too large to be a workflow.`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function exists(name) {
  return fs.existsSync(fileFor(name));
}

/** Load and re-validate a saved workflow; a hand-edited file gets the same checks as a new one. */
function load(name) {
  const file = fileFor(name);
  if (!fs.existsSync(file)) {
    throw new WorkflowError('WORKFLOW_NOT_FOUND', `No workflow named "${name}".`, 'Call workflow_list to see saved workflows.');
  }
  let data;
  try {
    data = readJson(file);
  } catch (err) {
    if (err instanceof WorkflowError) throw err;
    throw new WorkflowError('INVALID_ARGUMENT', `Workflow "${name}" is not valid JSON: ${err.message}`);
  }
  return normalise(data, { name });
}

/**
 * Parsed summaries by file, reused while the file's modification time and size
 * are unchanged; a hand-edited file is read again (audit AU-22).
 * @type {Map<string, { mtimeMs: number, size: number, summary: object }>}
 */
const listCache = new Map();

function list() {
  let entries = [];
  try {
    entries = fs.readdirSync(workflowsDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const name = entry.name.slice(0, -5);
    if (!NAME_PATTERN.test(name)) continue;
    const file = path.join(workflowsDir(), entry.name);
    seen.add(file);
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch { /* removed meanwhile */ }
    const cached = listCache.get(file);
    if (stat && cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      out.push(cached.summary);
      continue;
    }
    let summary;
    try {
      summary = summaryOf(load(name));
    } catch (err) {
      summary = { name, broken: err.message };
    }
    if (stat) listCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
    out.push(summary);
  }
  for (const file of listCache.keys()) if (!seen.has(file)) listCache.delete(file);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function count() {
  return list().length;
}

function summaryOf(wf) {
  return {
    name: wf.name,
    description: wf.description,
    version: wf.version,
    steps: wf.steps.length,
    params: Object.keys(wf.params),
    origins: wf.origins,
    ...(wf.pace ? { pace: wf.pace } : {}),
    updatedAt: wf.updatedAt,
  };
}

/**
 * Save a workflow definition. Increments the version when the name exists
 * (which requires `overwrite`). Returns the stored workflow.
 */
function save(definition, { overwrite = false } = {}) {
  const now = new Date().toISOString();
  const wf = normalise({ ...definition, schema: SCHEMA_VERSION }, { name: definition.name });
  let previous = null;
  if (exists(wf.name)) {
    if (!overwrite) {
      throw new WorkflowError('INVALID_ARGUMENT', `A workflow named "${wf.name}" already exists.`,
        'Pass overwrite: true to save a new version, or choose another name.');
    }
    try {
      previous = load(wf.name);
    } catch {
      previous = null;
    }
  }
  wf.version = (previous?.version ?? 0) + 1;
  wf.createdAt = previous?.createdAt ?? now;
  wf.updatedAt = now;
  writeAtomic(fileFor(wf.name), wf);
  listCache.delete(fileFor(wf.name));
  return wf;
}

function remove(name) {
  const file = fileFor(name);
  if (!fs.existsSync(file)) throw new WorkflowError('WORKFLOW_NOT_FOUND', `No workflow named "${name}".`);
  fs.unlinkSync(file);
  listCache.delete(file);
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
  params = {}, startAt = 0, approvalId, execute, allowedOrigins = null, signal, deadlineMs = RUN_DEADLINE_MS, now = Date.now,
  history = null, retryDelaysMs = RETRY_DELAYS_MS, groupRetryDelaysMs = DEFAULT_GROUP_RETRY_DELAYS_MS, onStep = () => {},
  capture = null,
}) {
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
    while (step.onFail !== 'skip' && shouldRetry(step.tool, env) && retries < retryDelaysMs.length && !signal?.aborted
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
    if (env.ok && step.expect) {
      const expected = waitForRecordedExpectation(step.expect);
      if (expected) {
        // `maxWaitMs` when the person set one, else the settle the recorder
        // measured for this step, else the default — the budget of a bounded
        // poll, never a pause (A6-10).
        const budget = expectBudgetMs(step.expect, step.maxWaitMs);
        const met = await execute('wait_for_state', { ...expected, timeoutMs: budget }, { allowedOrigins: origins, signal, index: i });
        personMs += Number(met.evidence?.waitedForPersonMs) || 0;
        if (met.ok) {
          env = { ...env, evidence: { ...env.evidence, expectationMet: true, ...(met.evidence?.elapsedMs ? { expectationWaitedMs: met.evidence.elapsedMs } : {}) } };
        } else {
          // The step's own summary describes a success; the failure has to say
          // what was missing, or the run report tells the person the step worked.
          const message = `The step ran, but what it produced did not appear: ${met.summary}`;
          env = {
            ...env,
            ok: false,
            state: 'failed',
            summary: message,
            error: { code: 'POSTCONDITION_NOT_MET', message },
            evidence: { ...env.evidence, expectationMet: false, ...(met.evidence?.notReady ? { notReady: met.evidence.notReady } : {}) },
          };
        }
      }
    }
    const resolver = { by: null, attempts: 0, waitedMs: 0, spentMs: 0 };
    if (step.onFail !== 'skip' && !unsafe.has(i)) {
      for (let attempt = 1; attempt <= MAX_RESOLVER_ATTEMPTS; attempt++) {
        if (signal?.aborted) break;
        const ineffective = step.tool === 'element_click' && env.ok && env.evidence?.noObservableChange === true;
        if (env.ok && !ineffective) break;
        const hit = classify(env, step, {
          learnedMs: usualMs,
          patience: step.patience,
          maxWaitMs: step.maxWaitMs,
          demoted: profile?.demoted ?? [],
        });
        if (!hit || hit.then !== 'retry_step' || !mayRetryInPlace(hit, env, step)) break;
        if (hit.id === 'click_no_effect' && resolver.attempts >= MAX_INPLACE_CLICK_RETRIES) break;
        const budget = Math.min(hit.budgetMs, MAX_STEP_RESOLVE_MS - resolver.spentMs);
        if (budget < 250 || activeMs() + budget >= deadlineMs) break;
        resolver.by = hit.id;
        resolver.attempts += 1;
        onStep({ index: i, tool: step.tool, retry: resolver.attempts, resolving: hit.id });
        const waited = await execute('wait_for_state', { ...hit.wait, timeoutMs: budget }, { allowedOrigins: origins, signal, index: i });
        personMs += Number(waited.evidence?.waitedForPersonMs) || 0;
        // `waitedMs` is the time the resolver waited (what a report shows);
        // `spentMs` also counts the retried step, so it bounds the resolve budget.
        const waitedMs = Number(waited.evidence?.elapsedMs) || 0;
        resolver.waitedMs += waitedMs;
        resolver.spentMs += waitedMs;
        // The blocker did not clear: keep the step's own failure, and say what it was waiting on.
        if (!waited.ok) break;
        const retryStarted = Date.now();
        env = await execute(step.tool, args, { allowedOrigins: origins, signal, index: i });
        personMs += Number(env.evidence?.waitedForPersonMs) || 0;
        resolver.spentMs += Date.now() - retryStarted;
        if (CONFIRMATION_RISKS.has(env.evidence?.risk)) unsafe.set(i, `step ${i + 1} (${step.tool}) needed the user's approval`);
      }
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
    if (env.ok) {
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
        next = `Ask the user to approve "${mask(String(env.summary))}" in the BrowserZap side panel, then call workflow_run with ` +
          `startAt: ${i}, approvalId: "${env.approvalId}" and the same params.`;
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
        // Cleanup (e.g. press Escape, close the dialog) is best effort: the retry itself decides.
        for (const cleanup of recovery.before) {
          try {
            await execute(cleanup.tool, substitute(cleanup.args, values), { allowedOrigins: origins, signal, index: recovery.from });
          } catch { /* cleanup must never fail the recovery */ }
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

// ─── Run history (how fast each step usually is) ─────────────────────────────

function historyFile(name) {
  checkName(name);
  return path.join(configDir(), 'workflow-history', `${name}.json`);
}

/**
 * How long each step of a workflow took in its last successful runs: numbers
 * only, never values or page content. Kept per workflow version; a new
 * version starts afresh. Used to give a slow site's steps more room and to
 * flag a step that got much slower (audit AU-09).
 */
function runHistory(wf) {
  let data = { version: wf.version, steps: {} };
  try {
    const stored = JSON.parse(fs.readFileSync(historyFile(wf.name), 'utf8'));
    if (stored?.version === wf.version && stored.steps && typeof stored.steps === 'object') data = stored;
  } catch { /* no history yet */ }
  return {
    /** The 95th-percentile duration of a step, once it has run at least three times. */
    typicalMs(index) {
      return p95(profileOf(data, index).ms);
    },
    record(index, ms) {
      const profile = profileOf(data, index);
      profile.ms.push(Math.max(0, Math.round(ms)));
      writeProfile(data, index, profile);
    },
    /**
     * What this step learned (0.6.0): a learned budget, a blocker frequent
     * enough to wait for before acting, and blockers that never cleared. Ids,
     * counts and milliseconds only.
     *
     * Promotion looks at the last PROFILE_WINDOW_RUNS runs (the blockerRuns
     * ring), never at lifetime counts: a blocker that stopped happening is no
     * longer waited for (A6-07).
     */
    profile(index) {
      const profile = profileOf(data, index);
      const runs = profile.ms.length;
      const window = profile.blockerRuns.slice(-PROFILE_WINDOW_RUNS);
      const recent = {};
      for (const id of window) if (id) recent[id] = (recent[id] ?? 0) + 1;
      const blockers = {};
      let promotedId = null;
      const demoted = [];
      for (const [id, raw] of Object.entries(profile.blockers)) {
        const seen = Number(raw?.seen) || 0;
        const cleared = Number(raw?.cleared) || 0;
        blockers[id] = { seen, cleared, recent: recent[id] ?? 0 };
        if (window.length >= PROFILE_MIN_RUNS && (recent[id] ?? 0) / window.length >= PROFILE_PROMOTE_RATE
          && cleared > 0 && promotable(id) && !promotedId) promotedId = id;
        if (seen >= PROFILE_DEMOTE_MISSES && cleared === 0) demoted.push(id);
      }
      return {
        runs, window: window.length, p95Ms: p95(profile.ms), settleP95Ms: p95(profile.settleMs),
        blockers, promotedId, demoted, outcomes: { ...profile.outcomes },
      };
    },
    /** One step's outcome. Milliseconds and blocker ids; no targets, text or values. */
    recordProfile(index, { settleMs, blocker, cleared, resolved, ok } = {}) {
      const profile = profileOf(data, index);
      if (Number.isFinite(settleMs) && settleMs >= 0) profile.settleMs.push(Math.round(settleMs));
      // One entry per run, even when nothing blocked it: the ring is the
      // denominator of the promotion rate.
      profile.blockerRuns.push(blocker ?? null);
      if (blocker) {
        const entry = profile.blockers[blocker] ?? { seen: 0, cleared: 0 };
        entry.seen += 1;
        if (cleared) entry.cleared += 1;
        profile.blockers[blocker] = { seen: entry.seen, cleared: entry.cleared };
      }
      if (resolved) profile.outcomes.ok_after_resolve += 1;
      else if (ok) profile.outcomes.ok += 1;
      else profile.outcomes.failed += 1;
      writeProfile(data, index, profile);
    },
    save() {
      try {
        writeAtomic(historyFile(wf.name), data);
      } catch { /* best effort: history only tunes timeouts */ }
    },
  };
}

/**
 * A step's stored profile, upgrading the old shapes: an array of durations
 * (0.5.x), or an object without the blockerRuns ring (0.6.0 before A6-07). An
 * old profile loads as empty history for the ring — the durations it holds are
 * still used — never as an error and never by rewriting the workflow.
 */
function profileOf(data, index) {
  const empty = () => ({ ms: [], settleMs: [], blockers: {}, blockerRuns: [], outcomes: { ok: 0, ok_after_resolve: 0, failed: 0 } });
  const raw = data.steps[index];
  if (Array.isArray(raw)) return { ...empty(), ms: raw.filter(Number.isFinite) };
  if (!raw || typeof raw !== 'object') return empty();
  return {
    ms: Array.isArray(raw.ms) ? raw.ms.filter(Number.isFinite) : [],
    settleMs: Array.isArray(raw.settleMs) ? raw.settleMs.filter(Number.isFinite) : [],
    blockers: raw.blockers && typeof raw.blockers === 'object' ? raw.blockers : {},
    blockerRuns: Array.isArray(raw.blockerRuns) ? raw.blockerRuns.filter((id) => id === null || typeof id === 'string') : [],
    outcomes: { ok: 0, ok_after_resolve: 0, failed: 0, ...(raw.outcomes && typeof raw.outcomes === 'object' ? raw.outcomes : {}) },
  };
}

function writeProfile(data, index, profile) {
  data.steps[index] = {
    ms: profile.ms.slice(-HISTORY_RUNS),
    settleMs: profile.settleMs.slice(-HISTORY_RUNS),
    blockers: profile.blockers,
    blockerRuns: profile.blockerRuns.slice(-PROFILE_WINDOW_RUNS),
    outcomes: profile.outcomes,
  };
}

function p95(list) {
  if (list.length < 3) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

// ─── Recorder ────────────────────────────────────────────────────────────────

function slug(text, fallback) {
  const s = String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return PARAM_PATTERN.test(s) ? s : fallback;
}

/**
 * Records the successful page-changing calls of one MCP session. Values typed
 * into fields stay in memory only, and only become literal workflow values if
 * the caller asks for that when stopping (`keepValues`).
 */
class Recorder {
  constructor({ name, description = '', overwrite = false }) {
    checkName(name);
    this.name = name;
    this.description = description;
    this.overwrite = overwrite;
    this.steps = [];
    this.origins = new Set();
    this.params = {};
    this.values = {};
    this.problems = [];
    this.refs = new Map();
    this.startedAt = new Date().toISOString();
  }

  /** Remember what each ref from the latest snapshot means, to translate ref-based calls. */
  noteSnapshot(env) {
    const elements = env?.snapshot?.elements;
    if (!Array.isArray(elements)) return;
    this.refs.clear();
    for (const e of elements) {
      if (e && typeof e.ref === 'string') this.refs.set(e.ref, { role: e.role, name: e.name, context: e.context });
    }
  }

  /** A semantic target for the element a call acted on, or null if none can be stated. */
  semanticTarget(target, env) {
    if (!target || !Object.hasOwn(target, 'ref')) return target;
    const known = env?.element || this.refs.get(target.ref);
    if (!known?.name) return null;
    const out = {};
    if (known.role) out.role = known.role;
    out.name = known.name;
    if (known.context) out.within = known.context;
    return out;
  }

  /** Called after every live tool call while recording. */
  observe(tool, args, env) {
    if (tool === 'page_inspect' && env?.ok) {
      this.noteSnapshot(env);
      return;
    }
    if (!STEP_TOOLS.has(tool) || !env?.ok) return;
    if (this.steps.length >= MAX_STEPS) {
      if (!this.problems.includes('limit')) this.problems.push('limit');
      return;
    }
    const pageOrigin = originOf(env.page?.url);
    if (pageOrigin) this.origins.add(pageOrigin);

    const stepArgs = { ...args };
    delete stepArgs.approvalId;
    // A drag names two elements: both refs become role + name (the drop target from the result's `to`).
    for (const key of ['from', 'to']) {
      if (!stepArgs[key]) continue;
      const semantic = this.semanticTarget(stepArgs[key], key === 'from' ? env : (env?.to ? { element: env.to } : null));
      if (!semantic) {
        this.problems.push(`step ${this.steps.length + 1} (${tool}) used ref "${args[key].ref}" for ${key}, which could not be turned into a role and name`);
        return;
      }
      stepArgs[key] = semantic;
    }
    for (const key of ['target', 'expect']) {
      if (!stepArgs[key]) continue;
      if (key === 'target') {
        const semantic = this.semanticTarget(stepArgs.target, env);
        if (!semantic) {
          this.problems.push(`step ${this.steps.length + 1} (${tool}) used ref "${args.target.ref}", which could not be turned into a role and name`);
          return;
        }
        stepArgs.target = semantic;
      } else {
        const expect = { ...stepArgs.expect };
        for (const k of ['target', 'targetGone']) {
          if (expect[k]) {
            const semantic = this.semanticTarget(expect[k], null);
            if (!semantic) {
              this.problems.push(`step ${this.steps.length + 1} (${tool}) expects ref "${expect[k].ref}"`);
              return;
            }
            expect[k] = semantic;
          }
        }
        stepArgs.expect = expect;
      }
    }

    const step = { tool, args: stepArgs };
    if (tool === 'browser_navigate') {
      const origin = originOf(args.url);
      if (origin) this.origins.add(origin);
    }
    if (tool === 'browser_press_key' && typeof args.text === 'string') {
      // Typed text is a value like a fill's: a parameter, the value kept in memory only, never in the file.
      let key = slug('typed text', `text_${this.steps.length + 1}`);
      for (let n = 2; Object.hasOwn(this.params, key); n++) key = `typed_text_${n}`;
      this.params[key] = { description: 'Text typed at the caret' };
      this.values[key] = args.text;
      stepArgs.text = `{{${key}}}`;
    }
    if (tool === 'field_fill' && typeof env.evidence?.length === 'number') {
      // A text value: store a parameter, keep the value in memory only. Name it
      // after the field itself, not its container ("full_name", not "full_name_account_details").
      const t = stepArgs.target || {};
      const label = [t.label, t.name, t.text].find((s) => typeof s === 'string' && s) || '';
      let key = slug(label, `value_${this.steps.length + 1}`);
      for (let n = 2; Object.hasOwn(this.params, key); n++) key = `${slug(label, 'value')}_${n}`;
      this.params[key] = { description: label ? `Value for "${label.slice(0, 150)}"` : '' };
      this.values[key] = String(args.value);
      stepArgs.value = `{{${key}}}`;
    }
    // A slow site while recording is a slow site on replay: give the step room
    // (3× what it took, at least the default, at most the 20 s cap). Polling
    // means a fast replay still returns at once.
    if (['browser_navigate', 'wait_for_state'].includes(tool) && stepArgs.timeoutMs === undefined) {
      const observed = Number(env.evidence?.elapsedMs) || 0;
      const floor = tool === 'browser_navigate' ? LIMITS.NAVIGATION_TIMEOUT_MS : LIMITS.DEFAULT_EXPECT_TIMEOUT_MS;
      if (observed >= SLOW_STEP_MS && observed * 3 > floor) stepArgs.timeoutMs = Math.min(MAX_STEP_TIMEOUT_MS, Math.round(observed * 3));
    }
    if (['element_click', 'field_fill', 'select_option'].includes(tool) && stepArgs.timeoutMs === undefined) {
      const observed = Math.max(Number(env.evidence?.waitedForTargetMs) || 0,
        tool === 'element_click' && !stepArgs.expect ? Number(env.evidence?.elapsedMs) || 0 : 0);
      if (observed >= SLOW_STEP_MS) stepArgs.timeoutMs = Math.min(MAX_STEP_TIMEOUT_MS, Math.max(DEFAULT_STEP_TIMEOUT_MS, Math.round(observed * 3)));
    }
    if (tool === 'element_click' || tool === 'browser_press_key' || tool === 'element_drag') {
      if (!env.evidence?.noObservableChange) step.expectChange = true;
      // A click that navigated within the site gets its destination as a postcondition.
      if (tool === 'element_click' && !stepArgs.expect && env.evidence?.navigated && env.page?.url) {
        try {
          const dest = new URL(env.page.url);
          if (dest.pathname && dest.pathname !== '/') stepArgs.expect = { urlContains: dest.pathname };
        } catch { /* keep without */ }
      }
    }
    // What this step produced, so replay waits for it before calling the step
    // done (0.6.0): a dialog that appeared, the request it started (method +
    // a path with ids templated), and how long the page took to settle. No
    // values, no query strings, no page text.
    const produced = {};
    if (env.evidence?.appeared?.name) {
      produced.appears = { role: env.evidence.appeared.role || 'dialog', name: env.evidence.appeared.name };
    }
    if (env.evidence?.requestStarted?.pathContains) {
      produced.request = {
        ...(env.evidence.requestStarted.method ? { method: env.evidence.requestStarted.method } : {}),
        pathContains: env.evidence.requestStarted.pathContains,
      };
    }
    if (Number.isFinite(env.evidence?.waitedForSettleMs) && env.evidence.waitedForSettleMs > 0) {
      produced.settleMs = Math.round(env.evidence.waitedForSettleMs);
    }
    if (Object.keys(produced).length) step.expect = produced;
    this.steps.push(step);
  }

  status() {
    return { name: this.name, steps: this.steps.length, params: Object.keys(this.params), origins: [...this.origins], startedAt: this.startedAt, problems: this.problems };
  }

  /** The workflow definition this recording produces. */
  definition({ keepValues = false } = {}) {
    if (this.problems.length) {
      throw new WorkflowError('INVALID_ARGUMENT',
        `The recording cannot be saved as it is: ${this.problems.map((p) => (p === 'limit' ? `more than ${MAX_STEPS} steps` : p)).join('; ')}.`,
        'Record again, targeting elements by role + name (or label) rather than refs.');
    }
    if (this.steps.length === 0) {
      throw new WorkflowError('INVALID_ARGUMENT', 'Nothing was recorded: no navigate, click, fill, select, key, scroll or wait succeeded.');
    }
    const params = {};
    for (const [key, spec] of Object.entries(this.params)) {
      params[key] = keepValues ? { ...spec, default: this.values[key] } : spec;
    }
    return { name: this.name, description: this.description, origins: [...this.origins], params, steps: this.steps };
  }
}

module.exports = {
  SCHEMA_VERSION,
  SKIPPABLE_TOOLS,
  SENSITIVE_SOURCE,
  STEP_TOOLS,
  MAX_STEPS,
  WorkflowError,
  workflowsDir,
  checkName,
  normalise,
  save,
  load,
  list,
  count,
  exists,
  remove,
  summaryOf,
  resolveParams,
  substitute,
  run,
  runHistory,
  describeTarget,
  Recorder,
};
