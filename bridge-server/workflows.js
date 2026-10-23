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
const { LIMITS, RUN_DEADLINE_MS } = require('./limits');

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

/**
 * Steps that are safe to repeat when they time out or the server is briefly
 * unavailable: going to a page, waiting, and writing a value that is simply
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

/** Tools a workflow step may call: the ones that change or wait on the page. */
const STEP_TOOLS = new Set([
  'browser_navigate', 'element_click', 'field_fill', 'select_option',
  'wait_for_state', 'browser_press_key', 'browser_scroll',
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
    if (!step || typeof step !== 'object' || Array.isArray(step)) throw new WorkflowError('INVALID_ARGUMENT', `${at} must be an object.`);
    for (const key of Object.keys(step)) {
      if (!['tool', 'args', 'expectChange', 'note'].includes(key)) throw new WorkflowError('INVALID_ARGUMENT', `${at}.${key} is not a known step field.`);
    }
    if (!STEP_TOOLS.has(step.tool)) {
      throw new WorkflowError('INVALID_ARGUMENT', `${at}: "${step.tool}" cannot be a workflow step (allowed: ${[...STEP_TOOLS].join(', ')}).`);
    }
    const args = step.args ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new WorkflowError('INVALID_ARGUMENT', `${at}.args must be an object.`);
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
    if (step.tool === 'browser_navigate') {
      const origin = originOf(args.url);
      if (origin) origins.add(origin);
    }
    placeholdersIn(args, used);
    const out = { tool: step.tool, args };
    if (step.expectChange === true) out.expectChange = true;
    if (typeof step.note === 'string' && step.note) out.note = step.note.slice(0, 200);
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

/**
 * Run one workflow once.
 *
 *   execute(tool, args, { allowedOrigins }) → envelope   (the live tool path)
 *
 * The deadline counts active time: a step that waited for a person reports it
 * as evidence.waitedForPersonMs, and that time is not counted (audit AU-05).
 * Returns { ok, state, summary, nextAction, error, evidence: { steps, ... } }.
 * Never throws for a failed step; throws WorkflowError only for bad input
 * before anything ran.
 */
async function run(wf, {
  params = {}, startAt = 0, approvalId, execute, allowedOrigins = null, signal, deadlineMs = RUN_DEADLINE_MS, now = Date.now,
  history = null, retryDelaysMs = RETRY_DELAYS_MS, onStep = () => {},
}) {
  const values = resolveParams(wf, params);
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
  const base = { workflow: wf.name, version: wf.version, startAt, totalSteps: wf.steps.length, origins };

  for (let i = startAt; i < wf.steps.length; i++) {
    if (signal?.aborted) return stopped('CANCELLED', `Cancelled before step ${i + 1}.`, i, null);
    if (activeMs() > deadlineMs) {
      return stopped('TIMEOUT', `The run reached its ${Math.round(deadlineMs / 1000)} s limit before step ${i + 1}.`, i,
        `Call workflow_run again with startAt: ${i} (and the same params) to continue.`);
    }
    const step = wf.steps[i];
    const args = substitute(step.args, values);
    if ((step.tool === 'element_click' || step.tool === 'browser_press_key') && i === startAt && approvalId) {
      args.approvalId = approvalId;
    }
    // A site that has been slow before gets the room it needed then (audit AU-09).
    const usualMs = history?.typicalMs(i) ?? null;
    if (usualMs && TIMEOUT_TOOLS.has(step.tool)) {
      const learned = Math.min(LIMITS.MAX_WAIT_MS, Math.round(usualMs * 3));
      if (learned > (args.timeoutMs ?? 0) && learned > DEFAULT_STEP_TIMEOUT_MS) args.timeoutMs = learned;
    }
    onStep({ index: i, tool: step.tool });
    const stepStarted = now();
    let env = await execute(step.tool, args, { allowedOrigins: origins, signal });
    personMs += Number(env.evidence?.waitedForPersonMs) || 0;
    let retries = 0;
    while (shouldRetry(step.tool, env) && retries < retryDelaysMs.length && !signal?.aborted
      && activeMs() + retryDelaysMs[retries] < deadlineMs) {
      await pause(retryDelaysMs[retries], signal);
      retries += 1;
      onStep({ index: i, tool: step.tool, retry: retries });
      env = await execute(step.tool, args, { allowedOrigins: origins, signal });
      personMs += Number(env.evidence?.waitedForPersonMs) || 0;
    }
    const record = {
      index: i,
      tool: step.tool,
      ok: env.ok,
      state: env.state,
      code: env.error?.code ?? null,
      summary: env.summary,
      ms: now() - stepStarted,
    };
    const target = describeTarget(step.tool, step.args);
    if (target) record.target = target;
    if (retries) record.retries = retries;
    if (env.evidence?.likelyCause) record.likelyCause = env.evidence.likelyCause;
    steps.push(record);
    if (env.ok) {
      const activeStepMs = record.ms - (Number(env.evidence?.waitedForPersonMs) || 0);
      history?.record(i, activeStepMs);
      if (usualMs && usualMs >= 500 && activeStepMs > usualMs * 3) {
        slowSteps.push({ index: i, tool: step.tool, ms: activeStepMs, usualMs, likelyCause: env.evidence?.likelyCause ?? null });
      }
    }

    if (!env.ok) {
      const code = env.error?.code ?? 'INTERNAL';
      record.error = { message: clipText(env.summary ?? env.error?.message ?? code, 240), likelyCause: env.evidence?.likelyCause ?? null };
      let next = env.nextAction ?? null;
      if (code === 'USER_CONFIRMATION_REQUIRED') {
        record.approvalId = env.approvalId;
        next = `Ask the user to approve "${env.summary}" in the BrowserZap side panel, then call workflow_run with ` +
          `startAt: ${i}, approvalId: "${env.approvalId}" and the same params.`;
      } else if (code === 'USER_ACTION_REQUIRED') {
        next = `Call task_pause so the user can finish this step, then workflow_run with startAt: ${i + 1} once page_inspect shows it is done.`;
      } else if (['TARGET_NOT_FOUND', 'TARGET_AMBIGUOUS', 'STALE_SNAPSHOT', 'TARGET_NOT_INTERACTABLE'].includes(code)) {
        next = 'The page no longer matches this workflow. Inspect it with page_inspect; if the site changed, record the workflow again.';
      } else if (code === 'POSTCONDITION_NOT_MET') {
        next = 'Do NOT run the workflow again from the start — the step may still be in progress. Check with page_inspect first.';
      }
      return stopped(code, `Step ${i + 1} of ${wf.steps.length} (${step.tool}) did not complete: ${env.summary}`, i, next,
        env.state, env.candidates ? { candidates: env.candidates } : {});
    }
    if (step.expectChange && env.evidence?.noObservableChange) {
      record.ok = false;
      record.code = 'POSTCONDITION_NOT_MET';
      return stopped('POSTCONDITION_NOT_MET',
        `Step ${i + 1} (${step.tool}) changed the page when it was recorded, but nothing changed now. Stopped.`, i,
        'Inspect the page with page_inspect. Do NOT rerun from the start if earlier steps submitted anything.');
    }
  }

  const slowNote = slowSteps.length
    ? ` Slower than usual: ${slowSteps.map((s) => `step ${s.index + 1} took ${Math.round(s.ms / 1000)} s (usually ${Math.round(s.usualMs / 1000)} s)`).join('; ')}.`
    : '';
  return {
    ok: true,
    state: 'completed',
    summary: `Ran "${wf.name}" v${wf.version}: ${steps.length} step(s), all verified.${slowNote}`,
    nextAction: null,
    error: null,
    evidence: { ...base, completedSteps: steps.length, stoppedAt: null, elapsedMs: now() - started, steps, ...(slowSteps.length ? { slowSteps } : {}) },
  };

  function stopped(code, summary, index, nextAction, state, extra = {}) {
    return {
      ok: false,
      state: state || (code === 'USER_CONFIRMATION_REQUIRED' || code === 'USER_ACTION_REQUIRED' ? 'needs_user' : 'failed'),
      summary,
      nextAction,
      error: { code, message: summary },
      evidence: {
        ...base,
        completedSteps: steps.filter((s) => s.ok).length,
        stoppedAt: index,
        elapsedMs: now() - started,
        steps,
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
    if (args.url.includes('{{')) return clipText(args.url.split(/[?#]/)[0], 120);
    try {
      const u = new URL(args.url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return null;
    }
  }
  if (tool === 'browser_press_key') return typeof args.key === 'string' ? `key ${args.key}` : null;
  const t = args.target ?? (tool === 'wait_for_state' ? args : null);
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
  return code === 'TIMEOUT' || (code === 'NAVIGATION_FAILED' && env.evidence?.retryable === true);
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
      const list = Array.isArray(data.steps[index]) ? data.steps[index].filter((n) => Number.isFinite(n)) : [];
      if (list.length < 3) return null;
      const sorted = [...list].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
    },
    record(index, ms) {
      const list = Array.isArray(data.steps[index]) ? data.steps[index] : [];
      list.push(Math.max(0, Math.round(ms)));
      data.steps[index] = list.slice(-HISTORY_RUNS);
    },
    save() {
      try {
        writeAtomic(historyFile(wf.name), data);
      } catch { /* best effort: history only tunes timeouts */ }
    },
  };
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
    if (tool === 'element_click' || tool === 'browser_press_key') {
      if (!env.evidence?.noObservableChange) step.expectChange = true;
      // A click that navigated within the site gets its destination as a postcondition.
      if (tool === 'element_click' && !stepArgs.expect && env.evidence?.navigated && env.page?.url) {
        try {
          const dest = new URL(env.page.url);
          if (dest.pathname && dest.pathname !== '/') stepArgs.expect = { urlContains: dest.pathname };
        } catch { /* keep without */ }
      }
    }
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
