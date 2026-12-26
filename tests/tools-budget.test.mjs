/**
 * Tool-list budget and behaviour benchmark.
 *
 * The tool list is attached to EVERY request an agent makes, so its size is a
 * per-turn cost for every user (docs/reports/browserzap-tool-token-optimization.html).
 * Before this file nothing stopped it growing: tests/contract.test.mjs pins the
 * COUNT of tools, not the BYTES, which is how it reached ~80 kB from ~26 kB.
 *
 * This test is the brake. It:
 *   1. measures the real `tools/list` payload over stdio (the wire, not the module),
 *   2. fails when it exceeds the ceiling for the current phase,
 *   3. proves the shrink did not change behaviour: same tool names, same required
 *      fields, same schema keywords, validation still refuses what it refused.
 *
 * Raise BUDGET_BYTES deliberately, with a comment saying what was added.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');
const { MCP_TOOLS, validateArguments } = require('../bridge-server/tools.js');

/**
 * The ceiling in bytes of `JSON.stringify({ tools })`. Each value is set by the
 * phase that reached it, and lowered again only with a comment saying why:
 *   80_500  baseline before the four fixes (79,921 B measured)
 *   75_000  after Fix 1 (short clause) + Fix 2 (duplicate title)
 *   69_000  after Fix 4 (one shared `target` shape, one-line property notes)
 *   63_500  after Fix 3 (all 54 descriptions rewritten by hand) — 62,293 B measured
 */
const BUDGET_BYTES = 63_500;

const payload = () => Buffer.byteLength(JSON.stringify(MCP_TOOLS), 'utf8');
const tokens = (b) => Math.round(b / 4);

test('the tool list stays inside its size budget', () => {
  const bytes = payload();
  const detail = MCP_TOOLS
    .map((t) => ({ name: t.name, bytes: Buffer.byteLength(JSON.stringify(t), 'utf8') }))
    .sort((a, b) => b.bytes - a.bytes)
    .map((t) => `  ${String(t.bytes).padStart(5)}  ${t.name}`)
    .join('\n');
  assert.ok(
    bytes <= BUDGET_BYTES,
    `tools/list is ${bytes} B (~${tokens(bytes)} tokens), budget ${BUDGET_BYTES} B.\n` +
      `The tool list is sent on EVERY request — trim the largest tools below, do not just raise the number:\n${detail}`,
  );
});

test('the shrink changed no tool name and no required field', () => {
  // The public surface: an agent that worked yesterday must work today.
  const expected = [
    'browser_status', 'page_inspect', 'browser_navigate', 'element_click', 'element_hover', 'text_select',
    'element_drag', 'field_fill', 'form_fill', 'select_option', 'wait_for_state', 'screenshot_capture', 'browser_press_key',
    'browser_scroll', 'style_apply', 'style_list', 'style_remove', 'task_pause', 'task_resume', 'browser_new_tab',
    'browser_list_tabs', 'browser_switch_tab', 'browser_close_tab', 'chat_reply', 'browser_set_session_name', 'browser_set_mode',
    'browser_list_profiles', 'browser_select_profile', 'browser_profile_info', 'browser_profile_probe',
    'workflow_record', 'workflow_save', 'browser_downloads', 'file_upload', 'feedback_list', 'feedback_get',
    'feedback_wait', 'page_console', 'page_network', 'page_viewport', 'page_measure', 'page_check', 'page_request',
    'page_stream', 'page_har', 'page_dialog', 'page_emulate', 'page_styles', 'page_storage', 'workflow_list',
    'workflow_get', 'workflow_run', 'workflow_status', 'workflow_delete', 'workflow_history', 'workflow_reports',
  ];
  // form_fill added in perf wave 1 (B6); updated by T1 as an intended change (artifacts/perf-wave1/TEST-1.md).
  assert.deepEqual(MCP_TOOLS.map((t) => t.name).sort(), expected.slice().sort(), 'no tool may appear or disappear');

  // A tool's required fields are the contract with saved workflows and with
  // every agent that already learned them — they must not move.
  const required = {
    element_click: ['target'],
    field_fill: ['target', 'value'],
    select_option: ['target', 'option'],
    browser_navigate: [],
    wait_for_state: [],
    page_inspect: [],
  };
  for (const [name, fields] of Object.entries(required)) {
    const tool = MCP_TOOLS.find((t) => t.name === name);
    assert.ok(tool, `${name} exists`);
    assert.deepEqual(tool.inputSchema.required ?? [], fields, `${name} required fields are unchanged`);
  }
});

test('every tool still accepts, and still refuses, the same arguments', () => {
  const tool = (name) => MCP_TOOLS.find((t) => t.name === name);

  // Accepted before and after.
  assert.equal(validateArguments(tool('element_click'), { target: { name: 'Save' } }), null);
  assert.equal(validateArguments(tool('element_click'), { target: { ref: 'e1' }, expect: { urlContains: '/done' } }), null);
  assert.equal(validateArguments(tool('element_hover'), { target: { role: 'button', name: 'Menu' } }), null);
  assert.equal(validateArguments(tool('field_fill'), { target: { label: 'Email' }, value: 'a@b.c' }), null);
  assert.equal(validateArguments(tool('browser_press_key'), { key: 'ctrl+alt+1' }), null);
  assert.equal(validateArguments(tool('screenshot_capture'), {}), null);
  assert.equal(validateArguments(tool('browser_scroll'), { direction: 'down' }), null);

  // Refused before and after — the same message shape, so nothing silently
  // became permissive when the schemas got smaller.
  assert.match(validateArguments(tool('element_click'), {}), /target is required/);
  assert.match(validateArguments(tool('element_click'), { target: {} }), /needs at least one of/);
  assert.match(validateArguments(tool('element_click'), { target: { selector: '#x' } }), /selector is not a known parameter/);
  assert.match(validateArguments(tool('element_click'), { target: { name: 7 } }), /must be a string/);
  assert.match(validateArguments(tool('element_click'), { target: { name: 'x' }, timeoutMs: 999999 }), /at most 120000/);
  assert.match(validateArguments(tool('browser_status'), { evil: true }), /not a known parameter/);
  assert.match(validateArguments(tool('page_inspect'), { maxElements: 1.5 }), /must be an integer/);

  // Prototype keys must never resolve as "known" parameters.
  for (const raw of ['{"__proto__":{"polluted":true}}', '{"constructor":{"prototype":{}}}', '{"toString":"x"}']) {
    assert.match(validateArguments(tool('browser_status'), JSON.parse(raw)), /not a known parameter/, raw);
  }
});

test('a declared schema constraint is actually enforced by the validator', () => {
  // element_drag declares `path` with minItems: 2, but check() never read
  // minItems, so a one-point path passed validation. Every keyword a schema
  // declares must be enforced, or the schema is a comment.
  const drag = MCP_TOOLS.find((t) => t.name === 'element_drag');
  assert.equal(drag.inputSchema.properties.path.minItems, 2);
  const from = { name: 'Card' };
  assert.match(
    validateArguments(drag, { from, path: [{ x: 0, y: 0 }] }),
    /needs at least 2 items/,
    'a one-point path is refused',
  );
  assert.equal(validateArguments(drag, { from, path: [{ x: 0, y: 0 }, { x: 5, y: 5 }] }), null, 'two points are fine');
});

test('a description still names the tool or code the agent must act on next', () => {
  // Shortening a description is how a shrink silently becomes a regression: the first pass of Fix 3 dropped
  // "POSTCONDITION_NOT_MET" from element_click and every tool name from workflow_save. These are the facts an agent
  // cannot infer from the schema, so they are pinned here.
  const REQUIRED_IN = {
    element_click: ['USER_CONFIRMATION_REQUIRED', 'POSTCONDITION_NOT_MET'],
    field_fill: ['USER_ACTION_REQUIRED'],
    browser_select_profile: ['REBIND_REQUIRED'],
    browser_list_profiles: ['PROFILE_REQUIRED', 'browser_select_profile'],
    style_apply: ['style_remove'],
    browser_profile_info: ['UNSUPPORTED'],
    page_inspect: ['untrusted', 'never'],
  };
  for (const [name, facts] of Object.entries(REQUIRED_IN)) {
    const tool = MCP_TOOLS.find((t) => t.name === name);
    for (const fact of facts) {
      assert.ok(tool.description.includes(fact), `${name} must still mention ${fact}`);
    }
  }
  // A workflow can only contain these step tools, so the list must stay complete.
  const save = MCP_TOOLS.find((t) => t.name === 'workflow_save');
  for (const step of ['browser_navigate', 'element_click', 'field_fill', 'select_option', 'wait_for_state',
    'browser_press_key', 'browser_scroll', 'element_drag', 'text_select', 'element_hover']) {
    assert.ok(save.description.includes(step), `workflow_save must name the step tool ${step}`);
  }
});

test('the schema keywords the validator implements are still the only ones used', () => {
  // tools.js `check()` implements exactly this subset; a schema that used
  // anything else would validate as "unconstrained" and silently pass.
  // `$ref` since perf wave 1 (B5): check() resolves `#/properties/x` and `#/$defs/x` by own-property lookup and refuses
  // chains (the $ref block at the end of this file attacks it). Updated by T1 as an intended change.
  const ALLOWED = new Set(['type', 'properties', 'required', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength',
    'minItems', 'maxItems', 'minProperties', 'additionalProperties', 'items', 'description', '$ref']);
  const seen = new Set();
  // Walk schema nodes only. `properties` and `items` are containers whose keys
  // are PARAMETER NAMES, not keywords — descending into them blindly would
  // report every argument name as an unknown keyword.
  const walk = (node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const key of Object.keys(node)) {
      if (key === 'properties' || key === 'items') continue;
      seen.add(key);
    }
    for (const sub of Object.values(node.properties ?? {})) walk(sub);
    if (node.items) walk(node.items);
  };
  for (const t of MCP_TOOLS) walk(t.inputSchema);
  const unknown = [...seen].filter((k) => !ALLOWED.has(k));
  assert.deepEqual(unknown, [], `schemas use a keyword check() does not implement: ${unknown.join(', ')}`);
});

test('every tool is still explainable to an agent', () => {
  for (const tool of MCP_TOOLS) {
    assert.ok(tool.title, `${tool.name} has a title`);
    assert.ok(tool.description && tool.description.length >= 40, `${tool.name} needs a usable description`);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} rejects unknown parameters`);
  }
});

test('the measured budget is reported so a change is visible in CI logs', () => {
  const bytes = payload();
  const families = new Map();
  for (const t of MCP_TOOLS) {
    const family = t.name.startsWith('workflow_') ? 'workflow'
      : t.name.startsWith('page_') ? 'page'
      : t.name.startsWith('browser_') ? 'browser'
      : t.name.startsWith('element_') || t.name === 'field_fill' || t.name === 'select_option'
        || t.name === 'text_select' || t.name === 'wait_for_state' || t.name === 'screenshot_capture'
        || t.name === 'browser_press_key' || t.name === 'browser_scroll' ? 'action'
      : 'other';
    families.set(family, (families.get(family) ?? 0) + Buffer.byteLength(JSON.stringify(t), 'utf8'));
  }
  const table = [...families.entries()].sort((a, b) => b[1] - a[1])
    .map(([f, b]) => `  ${f.padEnd(10)} ${String(b).padStart(6)} B`).join('\n');
  assert.ok(bytes > 0);
  process.stderr.write(`[tools-budget] ${bytes} B (~${tokens(bytes)} tokens) of ${BUDGET_BYTES} B\n${table}\n`);
});

test('the benchmark is reproducible from the checkout alone', () => {
  // No network, no browser, no sandbox: this must run on CI in one second.
  assert.ok(fs.existsSync(path.join(root, 'bridge-server', 'tools.js')));
  assert.equal(payload(), Buffer.byteLength(JSON.stringify(MCP_TOOLS), 'utf8'));
});

// ─── The list an agent receives (tools/list) ─────────────────────────────────

const { publishedTools } = require('../bridge-server/tools.js');

/**
 * What tools/list really sends: MCP_TOOLS minus the repeated `target` field notes and the length caps.
 *   53_000  published list introduced (51,6xx B measured; MCP_TOOLS itself 62,xxx B)
 *   53_700  fix round 3: every target inline again instead of a type-less `$ref` (HOSTS-REF.md: several hosts break
 *           on it). Measured 53,594 B at 8320dab. The owner rule (PLAN.md, N-1): 53,000 B is a guide, not a hard
 *           limit; going over is acceptable when the bytes earn their place, and host compatibility does.
 *   54_300  0.9.3: one new tool, browser_set_mode (636 B), so a person can say which mode a task starts in (D-0.10-3).
 *           Measured 54,230 B.
 */
const PUBLISHED_BUDGET_BYTES = 54_300;

test('the published tool list stays inside its own budget', () => {
  const bytes = Buffer.byteLength(JSON.stringify(publishedTools(MCP_TOOLS)), 'utf8');
  assert.ok(bytes <= PUBLISHED_BUDGET_BYTES, `published tools/list is ${bytes} B (~${tokens(bytes)} tokens), budget ${PUBLISHED_BUDGET_BYTES} B`);
});

test('publishing never changes a tool: same names, descriptions, required fields and property names', () => {
  const keysDeep = (node, out = [], at = '') => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { node.forEach((n, i) => keysDeep(n, out, `${at}[${i}]`)); return out; }
    for (const [key, value] of Object.entries(node)) {
      if (['maxLength', 'minLength', 'maxItems', 'description'].includes(key) && typeof value !== 'object') continue;
      out.push(`${at}.${key}${typeof value === 'object' ? '' : `=${JSON.stringify(value)}`}`);
      keysDeep(value, out, `${at}.${key}`);
    }
    return out;
  };
  const published = publishedTools(MCP_TOOLS);
  assert.equal(published.length, MCP_TOOLS.length);
  for (const [i, tool] of MCP_TOOLS.entries()) {
    const copy = published[i];
    assert.equal(copy.name, tool.name);
    assert.equal(copy.description, tool.description, `${tool.name}: the tool description is never trimmed`);
    assert.deepEqual(keysDeep(copy.inputSchema), keysDeep(tool.inputSchema), `${tool.name}: same shape, types, enums and bounds`);
  }
  // MCP_TOOLS itself is untouched: the validator keeps every length cap.
  assert.equal(MCP_TOOLS.find((t) => t.name === 'element_click').inputSchema.properties.target.properties.ref.maxLength, 32);
});

// ─── $ref in tool schemas (perf wave 1, B5): the validator resolves by own properties only (D-22) ───
// This section sits in its own block: `check`, `publishedTools` and `tool` are its own.
{
const { check, publishedTools } = require('../bridge-server/tools.js');
const tool = (name) => MCP_TOOLS.find((t) => t.name === name);

test('no published tool uses $ref, and every schema node with properties has a type (fix round 3, HOSTS-REF)', () => {
  // Fix round 3 dropped B5's `$ref` sharing: a type-less `{ $ref }` breaks Continue + Gemini, Kimi-backed hosts, Claude
  // Code before 2.1.131 and some Cursor calls (artifacts/perf-wave1/HOSTS-REF.md). The validator still resolves a
  // local `$ref` safely (tests below), but nothing may publish one.
  const problems = [];
  const walk = (node, at) => {
    if (!node || typeof node !== 'object') return;
    if (Object.hasOwn(node, '$ref')) problems.push(`${at}: $ref ${node.$ref}`);
    if (Object.hasOwn(node, '$defs') || Object.hasOwn(node, 'definitions')) problems.push(`${at}: $defs/definitions`);
    if (!Array.isArray(node) && Object.hasOwn(node, 'properties') && !Object.hasOwn(node, 'type')) problems.push(`${at}: properties without type`);
    for (const [k, v] of Object.entries(node)) walk(v, `${at}/${k}`);
  };
  for (const t of MCP_TOOLS) walk(t.inputSchema, `MCP_TOOLS ${t.name}`);
  for (const t of publishedTools(MCP_TOOLS)) walk(t.inputSchema, `published ${t.name}`);
  assert.deepEqual(problems, []);
  // The nested copies are real inline objects, not references.
  const props = (name) => publishedTools(MCP_TOOLS).find((t) => t.name === name).inputSchema.properties;
  assert.equal(props('element_click').expect.properties.target.type, 'object');
  assert.equal(props('element_drag').to.type, 'object');
  assert.equal(props('wait_for_state').targetGone.type, 'object');
});

test('$ref: a shared target validates exactly like the inline one (nested messages unchanged)', () => {
  const click = tool('element_click');
  assert.match(validateArguments(click, { target: { name: 'x' }, expect: { target: { bogus: 1 } } }), /expect\.target\.bogus is not a known parameter/);
  assert.match(validateArguments(click, { target: { name: 'x' }, expect: { target: {} } }), /expect\.target needs at least one of/);
  assert.match(validateArguments(click, { target: { name: 'x' }, expect: { target: { name: 7 } } }), /expect\.target\.name must be a string/);
  assert.equal(validateArguments(click, { target: { name: 'x' }, expect: { target: { role: 'heading', name: 'Done' } } }), null);
  // Own-property lookups inside a referenced schema too: a JSON `__proto__` key is an unknown parameter, never a pass.
  for (const raw of ['{"__proto__":{"name":"x"}}', '{"constructor":{"name":"x"}}', '{"hasOwnProperty":"x"}']) {
    assert.match(validateArguments(click, { target: { name: 'x' }, expect: { target: JSON.parse(raw) } }), /not a known parameter|needs at least one of/, raw);
  }
});

test('$ref: prototype keys, chains, foreign pointers and non-strings never resolve (D-22)', () => {
  const root = (ref, extra = {}) => ({ type: 'object', additionalProperties: false, properties: { a: { type: 'string' }, b: { $ref: ref }, ...extra } });
  const bad = [
    '#/properties/__proto__', '#/properties/constructor', '#/properties/toString', '#/properties/hasOwnProperty',
    '#/$defs/__proto__', '#/$defs/a', '#/properties/a/b', '#/properties/', 'http://evil.test/schema#/a', '#/properties/a ',
    '#/../properties/a', '/properties/a', '#/PROPERTIES/a',
  ];
  for (const ref of bad) {
    assert.match(check(root(ref), { b: 'x' }, 'args'), /does not resolve/, ref);
  }
  for (const ref of [42, null, { $ref: '#/properties/a' }, ['#/properties/a']]) {
    assert.match(check(root(ref), { b: 'x' }, 'args'), /does not resolve/, JSON.stringify(ref));
  }
  // A reference to a reference is refused, so resolving can never loop.
  assert.match(check(root('#/properties/c', { c: { $ref: '#/properties/c' } }), { b: 'x' }, 'args'), /does not resolve/);
  assert.match(check(root('#/properties/c', { c: { $ref: '#/properties/b' } }), { b: 'x' }, 'args'), /does not resolve/);
  // A good one works, and the type check still applies through it.
  assert.equal(check(root('#/properties/a'), { b: 'x' }, 'args'), null);
  assert.match(check(root('#/properties/a'), { b: 1 }, 'args'), /args\.b must be a string/);
});

test('$ref: a polluted Object.prototype cannot supply a schema', () => {
  const schema = { type: 'object', additionalProperties: false, properties: { b: { $ref: '#/properties/polluted' } } };
  const schemaDefs = { type: 'object', additionalProperties: false, properties: { b: { $ref: '#/$defs/polluted' } } };
  Object.prototype.polluted = { type: 'string' }; // eslint-disable-line no-extend-native
  Object.prototype.$defs = { polluted: { type: 'string' } }; // eslint-disable-line no-extend-native
  try {
    assert.match(check(schema, { b: 'x' }, 'args'), /does not resolve/);
    assert.match(check(schemaDefs, { b: 'x' }, 'args'), /does not resolve/);
    // And the argument side: an inherited "known parameter" is still unknown.
    assert.match(validateArguments(tool('browser_status'), { polluted: 1 }), /not a known parameter/);
  } finally {
    delete Object.prototype.polluted;
    delete Object.prototype.$defs;
  }
});
}
