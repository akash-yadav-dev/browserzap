/**
 * BrowserZap — recording a workflow from live calls (docs/WORKFLOWS.md §3).
 *
 * Turns the successful page-changing calls of one MCP session into a workflow
 * definition. What it never keeps: refs and approval ids (dropped), values typed
 * into fields (memory only, and stored only as a parameter default when the
 * caller asks with keepValues), page content. The definition it returns still
 * goes through the store's save(), so the schema checks apply again.
 */

'use strict';

const { LIMITS } = require('./limits');
const {
  PARAM_PATTERN, MAX_STEPS, DEFAULT_STEP_TIMEOUT_MS, MAX_STEP_TIMEOUT_MS, STEP_TOOLS, WorkflowError, checkName, originOf,
} = require('./workflow-schema');

/** A recorded step that waited this long marks the site as slow (see Recorder.observe). */
const SLOW_STEP_MS = 1000;

// ─── Recorder ────────────────────────────────────────────────────────────────

function slug(text, fallback) {
  const s = String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return PARAM_PATTERN.test(s) ? s : fallback;
}

/**
 * Records the successful page-changing calls of one MCP session. Values typed
 * into fields stay in memory only, and only become literal workflow values if
 * the caller asks for that when stopping (`keepValues`). A value that went into a
 * password or code field (bypass mode, D-0.10-5) never does, whatever is asked.
 */
class Recorder {
  constructor({ name, description = '', overwrite = false, retainValues = true }) {
    this.retainValues = retainValues;
    checkName(name);
    this.name = name;
    this.description = description;
    this.overwrite = overwrite;
    this.steps = [];
    this.origins = new Set();
    this.params = {};
    this.values = {};
    /** Parameters whose value went into a sensitive field: the extension says so in the result (`evidence.sensitive`). */
    this.secrets = new Set();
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
      if (env.evidence?.sensitive) this.secrets.add(key);
      else if (this.retainValues) this.values[key] = args.text;
      stepArgs.text = `{{${key}}}`;
    }
    // Only a verified toggle may keep a literal switch state. Missing text
    // readback metadata must never turn an ordinary fill into a literal.
    const evidence = env.evidence;
    // Earlier extensions identify toggles by change evidence alone.
    const legacyToggle = evidence?.fieldKind === undefined && typeof evidence?.changed === 'boolean'
      && evidence.length === undefined;
    const toggle = tool === 'field_fill' && evidence?.verified === true && !evidence.sensitive
      && (evidence.fieldKind === 'toggle' || legacyToggle)
      && /^(true|false|yes|no|on|off|checked|unchecked|1|0)$/i.test(String(args.value).trim());
    if (tool === 'field_fill' && !toggle) {
      // A text value: store a parameter, keep the value in memory only. Name it
      // after the field itself, not its container ("full_name", not "full_name_account_details").
      const t = stepArgs.target || {};
      const label = [t.label, t.name, t.text].find((s) => typeof s === 'string' && s) || '';
      let key = slug(label, `value_${this.steps.length + 1}`);
      for (let n = 2; Object.hasOwn(this.params, key); n++) key = `${slug(label, 'value')}_${n}`;
      this.params[key] = { description: label ? `Value for "${label.slice(0, 150)}"` : '' };
      if (env.evidence?.sensitive || typeof env.evidence?.length !== 'number') this.secrets.add(key);
      else if (this.retainValues) this.values[key] = String(args.value);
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
      params[key] = keepValues && !this.secrets.has(key) && Object.hasOwn(this.values, key)
        ? { ...spec, default: this.values[key] } : spec;
    }
    return { name: this.name, description: this.description, origins: [...this.origins], params, steps: this.steps };
  }
}

module.exports = { Recorder };
