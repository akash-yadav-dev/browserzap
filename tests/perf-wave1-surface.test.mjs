/**
 * Perf wave 1, independent tests (T1): the tool surface and the bridge.
 *
 * Attacks the claims in REPORT-B.md / DECISIONS-B.md:
 * - `$ref` in tool schemas resolves by own properties only (D-22), refuses chains, pointers outside the tool, and
 *   prototype keys; a nested `$ref` target validates exactly like the inline shape (B5, D-B11);
 * - the first-call approval hold: only a trusted decision approves, the agent cannot approve itself, an unanswered
 *   hold ends with `pending`, a cancelled call ends it (B7, D-B12);
 * - the fast relay of large extension results routes by the frame's own top-level `session`, never by text inside
 *   the payload, and falls back to the full parse for any other shape (B4, D-B9);
 * - form_fill stops at the first failing field, sends nothing after it, and never puts a value in a log (B6, D-B1).
 *
 * Tests marked `todo` pin a behaviour T1 found wrong (see artifacts/perf-wave1/TEST-1.md).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, register } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-perf-wave1-surface-'));
process.env.BROWSERZAP_HOME = sandbox;
test.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const { MCP_TOOLS, validateArguments, check, publishedTools } = require('../bridge-server/tools.js');
const { createBridgeServer, resultRoute, FAST_RELAY_MIN_BYTES, PROTOCOL_VERSION } = require('../bridge-server/server.js');
const { WebSocket } = require('ws');
const tool = (name) => MCP_TOOLS.find((t) => t.name === name);

// ─── $ref (B5) ───────────────────────────────────────────────────────────────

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

// ─── The first-call approval hold (B7) ───────────────────────────────────────

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;
const notifications = [];
globalThis.chrome = {
  notifications: { create: (id) => notifications.push(['create', id]), clear: async (id) => { notifications.push(['clear', id]); return true; } },
  storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: () => {} } },
};
const { createApprovals, FIRST_APPROVAL_HOLD_MS } = await import('../src/background/approvals.ts');

function approvalsUnderTest() {
  const log = [];
  const api = createApprovals({ addLog: (e) => { log.push(e); return e; }, broadcastState: () => {} });
  return { ...api, log };
}
const session = (id = 's1') => ({ id, name: 'Agent' });
const request = { fingerprint: 'button|send order', origin: 'http://shop.test', summary: 'Click button "Send order"', risk: 'consequential' };
const flush = () => new Promise((r) => setImmediate(r));

test('approval hold: without a watched panel nothing changes (pending at once)', async () => {
  const a = approvalsUnderTest();
  const started = Date.now();
  const out = await a.makeApprover(session(), new AbortController().signal)(request);
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 200);
});

test('approval hold: the person approves during the hold; the same call goes ahead, single use', async () => {
  const a = approvalsUnderTest();
  const approver = a.makeApprover(session(), new AbortController().signal, { watched: () => true });
  const result = approver(request);
  await flush();
  const [pending] = a.approvalsFor('s1');
  assert.ok(pending, 'the panel lists it during the hold');
  a.decideApproval('s1', pending.id, true);
  assert.deepEqual(await result, { status: 'approved', by: 'person' });
  assert.equal(a.approvalsFor('s1').length, 0, 'single use: gone after approving');
});

test('approval hold: the agent cannot approve itself during the hold', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = approvalsUnderTest();
  const controller = new AbortController();
  const approver = a.makeApprover(session(), controller.signal, { watched: () => true });
  const first = approver(request);
  await flush();
  const [pending] = a.approvalsFor('s1');
  // 1. A decision for another session, or a second agent session, is ignored.
  a.decideApproval('s2', pending.id, true);
  assert.equal(a.approvals.get(pending.id).status, 'pending');
  const other = a.makeApprover(session('s2'), controller.signal);
  const otherTry = other(request, pending.id);
  // 2. The same agent re-sending the call with the id it guessed does not approve it either: it waits too.
  const sameTry = approver(request, pending.id);
  await flush();
  assert.equal(a.approvals.get(pending.id).status, 'pending');
  // 3. A fresh request from the agent supersedes the held one and wakes it, as `pending`, never `approved`.
  const superseding = approver({ ...request, fingerprint: 'button|send it now' });
  await flush();
  t.mock.timers.tick(FIRST_APPROVAL_HOLD_MS + 20_000);
  await flush();
  const outcomes = await Promise.all([first, otherTry, sameTry, superseding]);
  assert.ok(outcomes.every((o) => o.status !== 'approved'), JSON.stringify(outcomes));
  assert.equal(outcomes[0].status, 'pending');
});

test('approval hold: an unanswered hold ends with pending after FIRST_APPROVAL_HOLD_MS and the approval stays open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = approvalsUnderTest();
  const result = a.makeApprover(session(), new AbortController().signal, { watched: () => true })(request);
  await flush();
  let settled = false;
  result.then(() => { settled = true; });
  t.mock.timers.tick(FIRST_APPROVAL_HOLD_MS - 10);
  await flush();
  assert.equal(settled, false, 'still holding just before the end');
  t.mock.timers.tick(20);
  const out = await result;
  assert.equal(out.status, 'pending');
  assert.ok(out.approvalId);
  assert.equal(a.approvalsFor('s1').length, 1, 'the person can still approve it on the page card');
  assert.equal(FIRST_APPROVAL_HOLD_MS, 8000);
});

test('approval hold: a cancelled call ends the hold at once', async () => {
  const a = approvalsUnderTest();
  const controller = new AbortController();
  const started = Date.now();
  const result = a.makeApprover(session(), controller.signal, { watched: () => true })(request);
  await flush();
  controller.abort();
  const out = await result;
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 500);
});

// Was a todo (T1 finding, D-B12); fixed by a051c49 (R1-16): the hold re-checks watched() every 250 ms.
test('approval hold: closing the side panel during the hold ends it', async () => {
  const a = approvalsUnderTest();
  let open = true;
  setTimeout(() => { open = false; }, 300);
  const started = Date.now();
  const out = await a.makeApprover(session(), new AbortController().signal, { watched: () => open })(request);
  assert.equal(out.status, 'pending');
  assert.ok(Date.now() - started < 1500, `held ${Date.now() - started} ms after the panel closed at 300 ms`);
});

// ─── The fast relay (B4) ─────────────────────────────────────────────────────

const SECRET = 'e'.repeat(64);
async function relayStack(t) {
  const server = createBridgeServer({ port: 0, secret: SECRET, log: () => {} });
  const { port } = await server.ready;
  t.after(() => server.close());
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${port}`); await new Promise((r) => ws.on('open', r)); return ws; };
  const ext = await open();
  const extIn = [];
  ext.on('message', (d) => extIn.push(JSON.parse(d.toString())));
  ext.send(JSON.stringify({ type: 'hello', role: 'extension', token: SECRET, protocolVersion: PROTOCOL_VERSION, browser: 'chrome', instanceId: 'relay-ext', label: 'Work' }));
  await until(() => extIn.some((m) => m.event === 'connected'));
  const agent = async (sessionId) => {
    const ws = await open();
    const raw = [];
    ws.on('message', (d) => raw.push(d.toString()));
    ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: SECRET, protocolVersion: PROTOCOL_VERSION, session: sessionId, name: sessionId }));
    await until(() => raw.some((m) => m.includes('"session_started"')));
    return { ws, raw, results: () => raw.filter((m) => m.includes('"type":"result"')) };
  };
  const victim = await agent('victim');
  const asker = await agent('asker');
  /** The asker sends an action; resolves with the id the extension received (the bridge prefixes the session). */
  const ask = async (id) => {
    asker.ws.send(JSON.stringify({ type: 'action', action: 'inspect', id, params: {} }));
    await until(() => extIn.some((m) => m.type === 'action' && m.id.endsWith(id)));
    return extIn.find((m) => m.type === 'action' && m.id.endsWith(id)).id;
  };
  t.after(() => { for (const ws of [ext, victim.ws, asker.ws]) ws.close(); });
  return { ext, victim, asker, ask, agent };
}
async function until(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('condition not met in time');
}
const pad = (n = FAST_RELAY_MIN_BYTES + 1000) => 'x'.repeat(n);
const settleBriefly = () => new Promise((r) => setTimeout(r, 150));

test('fast relay: resultRoute reads only the exact head and tail shape', () => {
  const frame = (s) => Buffer.from(s);
  assert.deepEqual(resultRoute(frame(`{"type":"result","id":"a-1","data":{"x":"${pad(100)}"},"session":"s_1"}`)), { id: 'a-1', session: 's_1' });
  assert.equal(resultRoute(frame(`{"id":"a-1","type":"result","session":"s_1"}`)), null, 'keys in another order');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a-1","session":"s_1","data":{}}`)), null, 'session not last');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a-1","note":"…,\\"session\\":\\"victim\\""}`)), null, 'escaped text that looks like a key');
  assert.equal(resultRoute(frame(`{"type":"result","id":"a\\"1","session":"s"}`)), null, 'quotes in the id');
  assert.equal(resultRoute(frame(` {"type":"result","id":"a","session":"s"}`)), null, 'leading space');
  assert.equal(resultRoute(frame(`{"type":"event","id":"a","session":"s"}`)), null);
});

test('fast relay: a large result in the extension\'s key order reaches its session byte for byte', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('fast-1');
  const frame = `{"type":"result","id":"${id}","success":true,"data":{"summary":"ok","shot":"${pad()}"},"session":"asker"}`;
  s.ext.send(frame);
  await until(() => s.asker.results().length === 1);
  assert.equal(s.asker.results()[0], frame);
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: a session named inside the payload text never routes a frame', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('spoof-1');
  // The page's text ends the frame and contains a look-alike tail; the real frame has no top-level session.
  const frame = JSON.stringify({ type: 'result', id, success: true, data: { text: pad() }, note: `,"session":"victim"}` });
  assert.ok(frame.length >= FAST_RELAY_MIN_BYTES);
  s.ext.send(frame);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0, 'the victim got nothing');
  // And a frame whose real session comes first, followed by look-alike text, goes to the real session only.
  const id2 = await s.ask('spoof-2');
  s.ext.send(JSON.stringify({ type: 'result', id: id2, session: 'asker', success: true, data: { text: `${pad()},"session":"victim"}` } }));
  await until(() => s.asker.results().length === 1);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: reordered keys take the full path and still reach the right session', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('order-1');
  s.ext.send(JSON.stringify({ session: 'asker', id, type: 'result', success: true, data: { shot: pad() } }));
  await until(() => s.asker.results().length === 1);
  assert.equal(JSON.parse(s.asker.results()[0]).id, id);
});

test('fast relay: an agent cannot use a result-shaped frame to reach another agent', async (t) => {
  const s = await relayStack(t);
  s.asker.ws.send(`{"type":"result","id":"x","data":{"t":"${pad(70_000)}"},"session":"victim"}`);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0);
});

// Was a todo asserting the bridge drops the frame (T1 finding). R1-10 (6265d08) chose another outcome: the fast path
// relays only a frame answering a call this bridge sent to that extension for that agent, and the MCP server fails
// that call at once when the frame is not JSON. The two tests below pin both halves.
test('fast relay: a malformed large frame reaches only the asking session (it answers that session\'s own call)', async (t) => {
  const s = await relayStack(t);
  const id = await s.ask('bad-1');
  const frame = `{"type":"result","id":"${id}","data":${pad()},"session":"asker"}`;
  s.ext.send(frame);
  await until(() => s.asker.results().length === 1);
  await settleBriefly();
  assert.equal(s.victim.results().length, 0, 'nothing reaches another session');
});

test('fast relay: a malformed frame for an id this bridge never sent is not relayed', async (t) => {
  const s = await relayStack(t);
  await s.ask('known-1');
  s.ext.send(`{"type":"result","id":"asker-never-sent","data":${pad()},"session":"asker"}`);
  await settleBriefly();
  assert.equal(s.asker.results().length, 0);
  assert.equal(s.victim.results().length, 0);
});

test('fast relay: the extension\'s reply() puts type and id first and session last, so a large result takes the fast path (R1-10)', async () => {
  const { completed, failed } = await import('../src/actions/results.ts');
  // The service worker's reply() is not exported; pin its composition, then run the same composition on real results.
  const sw = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'background', 'service-worker.ts'), 'utf8');
  assert.match(sw, /const \{ type, id, \.\.\.rest \} = result;\s*send\(\{ type, id, \.\.\.rest, session: sessionId \}/);
  const compose = (result, sessionId) => { const { type, id, ...rest } = result; return { type, id, ...rest, session: sessionId }; };
  const big = { payload: { shot: pad() }, evidence: { note: '"session":"victim"}' } };
  for (const r of [completed('asker-a1', 'ok', big, { url: 'http://x.test/', title: 't' }), failed('asker-a2', 'TIMEOUT', 'slow', big)]) {
    const frame = Buffer.from(JSON.stringify(compose(r, 'asker')));
    assert.ok(frame.length >= FAST_RELAY_MIN_BYTES);
    assert.deepEqual(resultRoute(frame), { id: r.id, session: 'asker' });
  }
});

// ─── form_fill through the real MCP server (B6) ──────────────────────────────

const { startStdioStack } = await import('./helpers/stdio-stack.mjs');
const SECRET_VALUE = 'hunter2-perf-wave1';

function formSite(msg, reply) {
  const p = msg.params || {};
  const pageState = { url: 'http://127.0.0.1:8788/form.html', title: 'Form' };
  if (msg.action === 'fill') {
    const label = p.target?.label;
    if (label === 'Password') {
      return reply({ success: false, code: 'USER_ACTION_REQUIRED', error: 'This is a password field: the person types it.',
        data: { state: 'needs_user', summary: 'This is a password field: the person types it.' }, pageState });
    }
    if (label === 'Plan') {
      return reply({ success: false, code: 'UNSUPPORTED_CONTROL', error: 'Plan is a <select>: use select_option.',
        data: { state: 'failed', summary: 'Plan is a <select>: use select_option.' }, pageState });
    }
    if (label === 'Missing') {
      return reply({ success: false, code: 'TARGET_NOT_FOUND', error: 'No textbox labelled "Missing".',
        data: { state: 'failed', summary: 'No textbox labelled "Missing".' }, pageState });
    }
    return reply({ success: true, data: { state: 'completed', summary: `Filled ${label}`, evidence: { verified: true, length: String(p.value).length } }, pageState });
  }
  if (msg.action === 'select_option' || msg.action === 'select') {
    return reply({ success: true, data: { state: 'completed', summary: 'Selected', evidence: { verified: true } }, pageState });
  }
  return reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} }, pageState });
}

test('form_fill: stops at the sensitive field, attempts nothing after it, and logs no value', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: formSite });
  t.after(() => s.stop());
  const { envelope } = await s.call('form_fill', { fields: [
    { target: { label: 'Email' }, value: 'pat@example.invalid' },
    { target: { label: 'Password' }, value: SECRET_VALUE },
    { target: { label: 'City' }, value: 'Lisbon' },
    { target: { label: 'Notes' }, value: 'later' },
  ] });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'USER_ACTION_REQUIRED');
  assert.equal(envelope.evidence.failedField, 2);
  assert.deepEqual(envelope.evidence.notAttempted, [3, 4]);
  const fills = s.received.filter((m) => m.type === 'action' && m.action === 'fill');
  assert.deepEqual(fills.map((m) => m.params.target.label), ['Email', 'Password'], 'nothing after the refused field reached the page');
  assert.ok(!JSON.stringify(envelope).includes(SECRET_VALUE), 'the value is not in the result');
  assert.ok(!s.stderr().includes(SECRET_VALUE), 'the value is not in the MCP log');
  const logDir = path.join(s.home, 'logs');
  if (fs.existsSync(logDir)) {
    for (const f of fs.readdirSync(logDir)) assert.ok(!fs.readFileSync(path.join(logDir, f), 'utf8').includes(SECRET_VALUE), `session log ${f}`);
  }
});

test('form_fill: a native <select> becomes select_option; a missing field stops the rest', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: formSite });
  t.after(() => s.stop());
  const { envelope } = await s.call('form_fill', { fields: [
    { target: { label: 'Plan' }, value: 'Team' },
    { target: { label: 'Missing' }, value: 'x' },
    { target: { label: 'City' }, value: 'Lisbon' },
  ] });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.evidence.fields[0].tool, 'select_option');
  assert.equal(envelope.evidence.failedField, 2);
  assert.deepEqual(envelope.evidence.notAttempted, [3]);
  assert.equal(s.received.filter((m) => m.type === 'action' && m.action === 'fill' && m.params.target.label === 'City').length, 0);
});

test('form_fill: more than 25 fields, or none, is refused before anything reaches the page', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: formSite });
  t.after(() => s.stop());
  const many = Array.from({ length: 26 }, (_, i) => ({ target: { label: `F${i}` }, value: 'v' }));
  for (const fields of [many, []]) {
    const { envelope } = await s.call('form_fill', { fields });
    assert.equal(envelope.ok, false);
    assert.equal(envelope.error.code, 'INVALID_ARGUMENT');
  }
  assert.equal(s.received.filter((m) => m.type === 'action').length, 0);
});

test('fast relay: a large result that is not JSON fails its MCP call at once with INTERNAL, not at the deadline (R1-10)', async (t) => {
  let ws;
  const s = await startStdioStack({ sandbox, extension: false, onAction: (msg) => {
    ws.send(`{"type":"result","id":"${msg.id}","data":${'x'.repeat(FAST_RELAY_MIN_BYTES + 1000)},"session":"${msg.session}"}`);
  } });
  t.after(() => s.stop());
  ws = await s.connectExtension();
  // The bridge registers the profile when it reads the hello; wait until the MCP server sees it.
  for (let i = 0; i < 40 && (await s.call('browser_list_profiles', {})).envelope.profiles?.length !== 1; i++) await new Promise((r) => setTimeout(r, 50));
  const started = Date.now();
  const { envelope } = await s.call('page_inspect', {});
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'INTERNAL');
  assert.match(envelope.error.message ?? envelope.summary ?? '', /could not be read/);
  assert.ok(Date.now() - started < 5000, `answered after ${Date.now() - started} ms`);
});
