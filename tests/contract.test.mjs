/**
 * Tool-contract tests (docs/TOOL_CONTRACT.md).
 *
 * The MCP server runs as a real child process over stdio against a real bridge.
 * A scripted fake extension answers on the extension side, so these tests pin
 * down everything the MCP layer owns without needing Chrome:
 *   - the three action allowlists agree (MCP tools, bridge, extension)
 *   - argument validation happens before anything reaches the browser
 *   - every result uses the standard envelope and error taxonomy
 *   - typed values never reach the stderr log
 *   - MCP cancellation reaches the extension and produces no response
 *   - BROWSERZAP_ALLOWED_ORIGINS is attached to page actions only
 *   - the extension's hello carries `extensionVersion`, a missing one is an
 *     older build and never a reason to refuse (WP5)
 *
 * Browser behaviour itself is covered by tests/e2e (npm run test:e2e).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startStdioStack, TEST_SECRET } from './helpers/stdio-stack.mjs';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-contract-test-'));
process.env.BROWSERZAP_HOME = sandbox;

const { VALID_AGENT_ACTIONS, PROTOCOL_VERSION } = require('../bridge-server/server.js');
const { MCP_TOOLS, TOOL_TO_ACTION, INTERNAL_ACTIONS, PAGE_TOOLS, LOCAL_TOOLS, validateArguments } = require('../bridge-server/tools.js');
// Top-level awaits must come before the first test.after: node:test may run that hook while evaluation waits.
const { setBounded } = await import('../src/utils/bounded-map.ts');


test.after(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

// ─── Cold start (perf 3a): the shared constants do not pull in the whole bridge ─────────────────────────────────────

test('modules that need only the port, the loopback host or the protocol number do not load server.js', async () => {
  const { spawnSync } = await import('node:child_process');
  const code = (file) =>
    `require(${JSON.stringify(path.join(root, 'bridge-server', file))});` +
    "console.log(JSON.stringify(Object.keys(require.cache).filter((f) => /bridge-server[\\\\/](server|panel)\\.js$/.test(f))))";
  for (const file of ['ensure-bridge.js', 'probe.js', 'native-host.js', 'setup.js', 'setup-write.js', 'host-install.js', 'mcp-clients.js', 'mcp-client-check.js', 'doctor.js', 'wsl.js', 'extension-install.js', 'profiles-command.js',
    'mcp-bridge-link.js', 'mcp-auto-launch.js', 'mcp-profile-tools.js', 'mcp-status.js', 'mcp-file-tools.js', 'mcp-feedback.js',
    'mcp-workflow-tools.js', 'mcp-composite-calls.js', 'mcp-transport.js']) {
    const run = spawnSync(process.execPath, ['-e', code(file)], { encoding: 'utf8', env: { ...process.env, BROWSERZAP_HOME: sandbox } });
    assert.equal(run.status, 0, `${file} loads: ${run.stderr}`);
    assert.deepEqual(JSON.parse(run.stdout), [], `${file} must not load server.js or panel.js just to read a constant`);
  }
  // index.js and mcp-server.js start things when loaded, so read their top-level requires instead.
  for (const file of ['index.js', 'mcp-server.js']) {
    const top = fs.readFileSync(path.join(root, 'bridge-server', file), 'utf8').split(/\r?\n/).filter((line) => /^\S/.test(line));
    assert.deepEqual(top.filter((line) => /require\('\.\/server(\.js)?'\)/.test(line)), [], `${file} takes its constants from ./constants`);
  }
  // server.js still exports the same values, so every other caller keeps working.
  const constants = require('../bridge-server/constants.js');
  const server = require('../bridge-server/server.js');
  for (const name of ['DEFAULT_PORT', 'BIND_HOST', 'PROTOCOL_VERSION', 'sanitizeSessionName', 'fileLogger']) {
    assert.equal(server[name], constants[name], `server.${name} is the constants.js export`);
  }
  assert.equal(constants.BIND_HOST, '127.0.0.1');
});

// ─── Static contract ─────────────────────────────────────────────────────────

test('local dispatch has a known owner and only workflow tools route to workflows', () => {
  const { localHandler, TOOL_FAMILIES } = require('../bridge-server/tools.js');
  const owners = new Set(['session', 'profiles', 'feedback', 'feedbackWait', 'downloads', 'workflow']);
  for (const tool of LOCAL_TOOLS) assert.ok(owners.has(localHandler(tool)), tool);
  assert.deepEqual([...LOCAL_TOOLS].filter(name => localHandler(name) === 'workflow').sort(), [...TOOL_FAMILIES.workflow].sort());
  assert.equal(localHandler('feedback_wait'), 'feedbackWait');
  assert.equal(localHandler('chat_reply'), undefined);
  assert.equal(localHandler('constructor'), undefined);
});

test('MCP tools, the bridge allowlist and the extension allowlist agree', () => {
  const protocolSource = fs.readFileSync(path.join(root, 'src', 'types', 'protocol.ts'), 'utf8');
  const block = protocolSource.match(/AGENT_ACTIONS = \[([\s\S]*?)\] as const/);
  assert.ok(block, 'AGENT_ACTIONS must be declared in src/types/protocol.ts');
  const extensionActions = new Set([...block[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));

  const mcpActions = new Set([...Object.values(TOOL_TO_ACTION), ...INTERNAL_ACTIONS]);
  assert.deepEqual([...mcpActions].sort(), [...VALID_AGENT_ACTIONS].sort(), 'MCP actions = bridge allowlist');
  assert.deepEqual([...extensionActions].sort(), [...VALID_AGENT_ACTIONS].sort(), 'extension allowlist = bridge allowlist');

  // form_fill (perf wave 1, B6) is built in the MCP server from ordinary calls through executeTool, so it has no
  // extension action of its own (no second policy path); every tool it is made of must map to one.
  // Updated by T1 (artifacts/perf-wave1/TEST-1.md): intended change, the plan's contract says "No new extension message".
  const COMPOSITE_TOOLS = { form_fill: ['field_fill', 'select_option', 'browser_press_key'] };
  for (const tool of MCP_TOOLS) {
    if (LOCAL_TOOLS.has(tool.name)) {
      assert.equal(TOOL_TO_ACTION[tool.name], undefined, `${tool.name} is handled in the MCP server, not the extension`);
      continue;
    }
    if (Object.hasOwn(COMPOSITE_TOOLS, tool.name)) {
      assert.equal(TOOL_TO_ACTION[tool.name], undefined, `${tool.name} has no extension action of its own`);
      for (const part of COMPOSITE_TOOLS[tool.name]) assert.ok(TOOL_TO_ACTION[part], `${tool.name} uses ${part}, which maps to an action`);
      continue;
    }
    assert.ok(TOOL_TO_ACTION[tool.name], `${tool.name} maps to an action`);
  }
  for (const name of PAGE_TOOLS) assert.ok(MCP_TOOLS.some((t) => t.name === name), `${name} is a real tool`);
});

test('the bridge and the extension agree on the protocol version', () => {
  const bridgeClient = fs.readFileSync(path.join(root, 'src', 'bridge', 'websocket-bridge.ts'), 'utf8');
  const match = bridgeClient.match(/const PROTOCOL_VERSION = (\d+);/);
  assert.equal(Number(match?.[1]), PROTOCOL_VERSION);
});

// The docs an agent reads are part of the contract: a stale count or a stale
// protocol number there is a real defect (it was "37 tools" and "protocol 3"
// while the code had 45 and 4). These assertions fail the build instead of
// leaving the drift for the next reader to notice.
test('the documented tool count and protocol version match the code', () => {
  const contract = fs.readFileSync(path.join(root, 'docs', 'TOOL_CONTRACT.md'), 'utf8');
  const documented = /(\d+) tools in all/.exec(contract);
  assert.ok(documented, 'TOOL_CONTRACT.md must state the tool count ("N tools in all")');
  assert.equal(Number(documented[1]), MCP_TOOLS.length, 'TOOL_CONTRACT.md tool count matches bridge-server/tools.js');

  const protocolClaim = /carry `protocolVersion: (\d+)`/.exec(contract);
  assert.ok(protocolClaim, 'TOOL_CONTRACT.md must state the wire protocol version');
  assert.equal(Number(protocolClaim[1]), PROTOCOL_VERSION, 'TOOL_CONTRACT.md wire protocol matches server.js');

  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const agentsCount = /docs\/TOOL_CONTRACT\.md` — (\d+) tools/.exec(agents);
  assert.ok(agentsCount, 'AGENTS.md must name the tool count next to TOOL_CONTRACT.md');
  assert.equal(Number(agentsCount[1]), MCP_TOOLS.length, 'AGENTS.md tool count matches bridge-server/tools.js');
});

test('every tool schema is closed and documented', () => {
  for (const tool of MCP_TOOLS) {
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must reject unknown parameters`);
    assert.ok(tool.description.length > 40, `${tool.name} needs a usable description`);
  }
});

test('argument validation rejects malformed input with a precise message', () => {
  const tool = (name) => MCP_TOOLS.find((t) => t.name === name);

  assert.equal(validateArguments(tool('element_click'), { target: { name: 'Save' } }), null);
  assert.equal(validateArguments(tool('element_click'), { target: { ref: 'e1' }, expect: { urlContains: '/done' } }), null);

  assert.match(validateArguments(tool('element_click'), {}), /target is required/);
  assert.match(validateArguments(tool('element_click'), { target: {} }), /needs at least one of/);
  assert.match(validateArguments(tool('element_click'), { target: { selector: '#x' } }), /selector is not a known parameter/);
  assert.match(validateArguments(tool('element_click'), { target: { name: 7 } }), /must be a string/);
  assert.match(validateArguments(tool('element_click'), { target: { name: 'x' }, timeoutMs: 999999 }), /at most 120000/);
  assert.match(validateArguments(tool('browser_navigate'), { url: 'x'.repeat(3000) }), /longer than 2048/);
  // The key grammar (named keys, one printable char, chords) is checked by the
  // extension before it touches the page; the schema only bounds the string.
  assert.equal(validateArguments(tool('browser_press_key'), { key: 'ctrl+alt+1' }), null);
  assert.match(validateArguments(tool('browser_press_key'), { key: '' }), /must not be empty/);
  assert.match(validateArguments(tool('browser_press_key'), { key: 'x'.repeat(33) }), /longer than 32/);
  assert.match(validateArguments(tool('field_fill'), { target: { name: 'x' } }), /value is required/);
  assert.match(validateArguments(tool('page_inspect'), { maxElements: 1.5 }), /must be an integer/);
  assert.match(validateArguments(tool('wait_for_state'), {}), /needs at least one of/);
  assert.match(validateArguments(tool('browser_status'), { evil: true }), /not a known parameter/);

  // Prototype keys must not resolve through Object.prototype and pass as known.
  for (const raw of ['{"__proto__":{"polluted":true}}', '{"constructor":{"prototype":{}}}', '{"toString":"x"}', '{"hasOwnProperty":1}']) {
    assert.match(validateArguments(tool('browser_status'), JSON.parse(raw)), /not a known parameter/, raw);
    assert.match(validateArguments(tool('element_click'), { target: JSON.parse(raw) }), /not a known parameter/, `target ${raw}`);
  }
});

// ─── Live MCP server against a scripted extension ────────────────────────────

const startStack = (options = {}) => startStdioStack({ sandbox, ...options });

test('invalid arguments never reach the browser', async (t) => {
  const stack = await startStack();
  t.after(() => stack.stop());

  const { envelope, result } = await stack.call('element_click', { target: { selector: '#buy' } });
  assert.equal(result.isError, true);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'INVALID_ARGUMENT');
  assert.equal(stack.received.filter((m) => m.type === 'action').length, 0, 'nothing was forwarded');
});

test('results use the standard envelope', async (t) => {
  const stack = await startStack({
    onAction: (msg, reply) => reply({
      success: false,
      code: 'TARGET_AMBIGUOUS',
      error: '2 elements match',
      data: {
        state: 'ambiguous',
        summary: '2 elements match name="Continue". Nothing was done.',
        evidence: {},
        nextAction: 'Call again with one of the candidate refs.',
        candidates: [{ ref: 'e1', role: 'button', name: 'Continue', context: 'Billing account' }],
      },
      pageState: { url: 'http://127.0.0.1/x', title: 'X', tabId: 1 },
    }),
  });
  t.after(() => stack.stop());

  const { envelope } = await stack.call('element_click', { target: { name: 'Continue' } });
  for (const key of ['ok', 'traceId', 'state', 'summary', 'evidence', 'nextAction', 'error']) {
    assert.ok(key in envelope, `envelope has ${key}`);
  }
  assert.equal(envelope.ok, false);
  assert.equal(envelope.state, 'ambiguous');
  assert.equal(envelope.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(envelope.candidates[0].context, 'Billing account');
  assert.deepEqual(envelope.page, { url: 'http://127.0.0.1/x', title: 'X' });
});

test('typed values and arguments never reach the log', async (t) => {
  const stack = await startStack();
  t.after(() => stack.stop());

  const secretValue = 'hunter2-correct-horse-battery';
  await stack.call('field_fill', { target: { label: 'Nickname' }, value: secretValue });
  await stack.call('browser_navigate', { url: 'http://127.0.0.1:8788/form.html?q=private-query-string' });

  const log = stack.stderr();
  assert.ok(log.includes('"event":"tool_call"'), 'tool calls are logged');
  assert.equal(log.includes(secretValue), false, 'the typed value must not be logged');
  assert.equal(log.includes('private-query-string'), false, 'URLs passed as arguments must not be logged');
  assert.equal(log.includes(TEST_SECRET), false, 'the pairing secret must not be logged');
  for (const line of log.trim().split('\n')) {
    assert.doesNotThrow(() => JSON.parse(line), `log lines are structured JSON: ${line.slice(0, 80)}`);
  }
});

test('MCP cancellation reaches the extension and the request gets no response', async (t) => {
  const stack = await startStack({ onAction: () => { /* never answer */ } });
  t.after(() => stack.stop());

  const id = stack.send('tools/call', { name: 'wait_for_state', arguments: { text: 'never' } });
  let responded = false;
  stack.pending.set(id, () => { responded = true; });
  // The call is in flight once the extension has been asked to run it; cancel then, not after a guessed pause.
  for (let i = 0; i < 200 && !stack.received.some((m) => m.type === 'action'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  stack.send('notifications/cancelled', { requestId: id, reason: 'test' }, undefined);
  // Keep the 500 ms window after the cancel: it is the proof that a cancelled request is never answered.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const action = stack.received.find((m) => m.type === 'action');
  const cancel = stack.received.find((m) => m.type === 'cancel');
  assert.ok(cancel, 'a cancel message was sent to the extension');
  assert.equal(cancel.id, action.id, 'it cancels the right action');
  assert.equal(responded, false, 'a cancelled request gets no response');
});

test('the origin allowlist is attached to page actions only', async (t) => {
  const stack = await startStack({ env: { BROWSERZAP_ALLOWED_ORIGINS: 'http://127.0.0.1:8788, not a url' } });
  t.after(() => stack.stop());

  await stack.call('page_inspect', {});
  await stack.call('browser_list_tabs', {});
  const [inspect, list] = stack.received.filter((m) => m.type === 'action');
  assert.deepEqual(inspect.params.allowedOrigins, ['http://127.0.0.1:8788']);
  assert.equal(list.params.allowedOrigins, undefined);
});

test('screenshots are returned as an image and saved, not inlined in the envelope', async (t) => {
  const tinyJpeg = Buffer.from('ffd8ffd9', 'hex').toString('base64');
  const stack = await startStack({
    onAction: (msg, reply) => reply({ success: true, data: { state: 'completed', summary: 'shot', screenshot: tinyJpeg, format: 'jpeg' } }),
  });
  t.after(() => stack.stop());

  const { envelope, result } = await stack.call('screenshot_capture', {});
  assert.equal(result.content[0].type, 'image');
  assert.equal(result.content[0].mimeType, 'image/jpeg');
  assert.equal(envelope.screenshot, undefined, 'base64 is not duplicated into the text envelope');
  assert.ok(fs.existsSync(envelope.screenshotPath));
});

// ─── The extension's version in hello (WP5, F4) ─────────────────────────────

test('the bridge knows which extension builds are older than it expects', () => {
  const { MIN_EXTENSION_VERSION, compareVersions, isOlderThan } = require('../bridge-server/extension-version.js');
  assert.equal(MIN_EXTENSION_VERSION, '0.7.0');
  assert.equal(compareVersions('0.6.1', '0.7.0'), -1);
  assert.equal(compareVersions('0.7.0', '0.7.0'), 0);
  assert.equal(compareVersions('0.7.1', '0.7.0'), 1);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1, 'compared as numbers, not as strings');
  assert.equal(isOlderThan('0.6.1', MIN_EXTENSION_VERSION), true);
  assert.equal(isOlderThan(MIN_EXTENSION_VERSION, MIN_EXTENSION_VERSION), false);
  assert.equal(isOlderThan(null, MIN_EXTENSION_VERSION), false, 'unknown is not the same as old');
});

test('a hello with extensionVersion is accepted and stored per profile', async (t) => {
  const stack = await startStack({ extension: false });
  t.after(() => stack.stop());
  await stack.connectExtension({ extensionVersion: '0.7.0', instanceId: 'fake-store' });

  const profiles = await stack.call('browser_list_profiles', {});
  assert.equal(profiles.envelope.ok, true);
  assert.equal(profiles.envelope.profiles.length, 1);
  assert.equal(profiles.envelope.profiles[0].extensionVersion, '0.7.0', 'stored under exactly this field name');

  const { envelope } = await stack.call('browser_status', {});
  assert.equal(envelope.ok, true);
  assert.equal(envelope.evidence.extensionVersion, '0.7.0');
  assert.equal(envelope.notice, undefined, 'a current build needs no notice');
});

test('a hello without extensionVersion is accepted as an older build, never refused', async (t) => {
  // The default fake extension is a pre-0.7.0 build: it sends no version.
  const stack = await startStack();
  t.after(() => stack.stop());

  const profiles = await stack.call('browser_list_profiles', {});
  assert.equal(profiles.envelope.ok, true, 'an older store build still connects');
  assert.equal(profiles.envelope.profiles[0].extensionVersion, null, 'unknown is reported as null, not invented');

  const { envelope } = await stack.call('browser_status', {});
  assert.equal(envelope.ok, true, 'browser_status still succeeds');
  assert.equal(envelope.evidence.extensionVersion, null);
  assert.match(envelope.notice, /older than/i, 'and says the store build is behind');
  assert.match(envelope.notice, /chrome:\/\/extensions/, 'with the one step that updates it');

  // A later connection from a 0.6.1 build is named in the notice as well.
  await stack.connectExtension({ extensionVersion: '0.6.1' });
  const older = await stack.call('browser_status', {});
  assert.equal(older.envelope.ok, true);
  assert.match(older.envelope.notice, /0\.6\.1/, 'the notice names the version it found');
  assert.match(older.envelope.notice, /0\.7\.0/, 'and the version it expects');
});

test('the hello field is named exactly extensionVersion', async (t) => {
  const stack = await startStack({ extension: false });
  t.after(() => stack.stop());
  // Near-misses are not read as the version: the name is part of the contract.
  await stack.connectExtension({ version: '0.7.0', extension_version: '0.7.0', buildVersion: '0.7.0' });

  const { envelope } = await stack.call('browser_list_profiles', {});
  assert.equal(envelope.profiles[0].extensionVersion, null, 'only "extensionVersion" carries the version');
});

test('production time limits are the same in the bridge and the extension', () => {
  const { LIMITS } = require('../bridge-server/limits.js');
  const source = fs.readFileSync(path.join(root, 'src', 'types', 'limits.ts'), 'utf8');
  const block = source.match(/PRODUCTION_LIMITS = \{([\s\S]*?)\} as const/);
  assert.ok(block, 'PRODUCTION_LIMITS must be declared in src/types/limits.ts');
  const extension = Object.fromEntries([...block[1].matchAll(/([A-Z_]+):\s*([\d_]+)/g)].map((m) => [m[1], Number(m[2].replace(/_/g, ''))]));
  assert.deepEqual(extension, { ...LIMITS });

  // Pinned so a test speed-up can never move a production behaviour. The E2E
  // build may only override the four timers below (webpack `--env e2e`).
  assert.equal(extension.DEFAULT_SETTLE_MS, 1500, 'the blind click settle is a safety behaviour, not a test knob');
  // Perf wave 1 tried 60 s (A11); the owner put it back to 300 s (N-3, D-35), so the pin is main's value again.
  assert.equal(extension.DEBUGGER_IDLE_MS, 300000);
  assert.equal(extension.TAB_TRIM_IDLE_MS, 120000);
  assert.equal(extension.SESSION_GRACE_MS, 30000);
});

test('the debugging limits the bridge puts in its schemas are the ones the extension enforces', () => {
  // bridge-server/limits.js names them "the same number the extension enforces"; nothing but this test says so.
  const bridge = require('../bridge-server/limits.js');
  const read = (file, name) => {
    const m = fs.readFileSync(path.join(root, file), 'utf8').match(new RegExp(`^const ${name} = ([\\d_]+);`, 'm'));
    assert.ok(m, `${name} must be declared in ${file}`);
    return Number(m[1].replace(/_/g, ''));
  };
  const detail = 'src/actions/network-detail.ts';
  const storage = 'src/actions/storage-view.ts';
  assert.equal(bridge.PAGE_REQUEST_LIST_LIMIT, read(detail, 'PAGE_LIST_LIMIT'), 'requests page_request can address');
  assert.equal(bridge.DEFAULT_STREAM_MESSAGES, read(detail, 'STREAM_LIMIT_DEFAULT'), 'page_stream default');
  assert.equal(bridge.MAX_STREAM_MESSAGES, read(detail, 'STREAM_LIMIT_MAX'), 'page_stream maximum');
  assert.equal(bridge.DEFAULT_STORAGE_ITEMS, read(storage, 'DEFAULT_LIMIT'), 'page_storage default');
  assert.equal(bridge.MAX_STORAGE_ITEMS, read(storage, 'MAX_LIMIT'), 'page_storage maximum');
  // The bridge's probe wait is the extension's own bound (its answer must arrive first: PROFILE_REPLY_MARGIN_MS on top).
  assert.equal(bridge.PROFILE_PROBE_TIMEOUT_MS, read('src/background/profile-probe.ts', 'PROBE_READY_MS'), 'profile probe bound');
  // A HAR the extension builds must always fit what `save: true` agrees to write: the bridge's cap is the larger one
  // (4 MiB against the extension's 4 000 000 bytes today, both counted as UTF-8), never the smaller.
  assert.ok(read(detail, 'HAR_MAX_BYTES') <= bridge.MAX_HAR_BYTES, 'the extension never builds a HAR the bridge refuses to save');
  assert.ok(bridge.DEFAULT_STREAM_MESSAGES <= bridge.MAX_STREAM_MESSAGES && bridge.DEFAULT_STORAGE_ITEMS <= bridge.MAX_STORAGE_ITEMS);
});

test('the compile-time E2E build shortens exactly four timers, and nothing else', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'types', 'limits.ts'), 'utf8');
  const block = source.match(/E2E_LIMITS = \{([\s\S]*?)\} as const/);
  assert.ok(block, 'E2E_LIMITS must be declared in src/types/limits.ts');
  assert.match(block[1], /\.\.\.PRODUCTION_LIMITS/, 'everything else comes from the production values');
  const overrides = Object.fromEntries([...block[1].matchAll(/([A-Z_]+):\s*([\d_]+)/g)].map((m) => [m[1], Number(m[2].replace(/_/g, ''))]));
  assert.deepEqual(overrides, { DEBUGGER_IDLE_MS: 2500, TAB_TRIM_IDLE_MS: 3000, SESSION_GRACE_MS: 8000, APPROVAL_HOLD_MS: 5000 });
  assert.match(source, /LIMITS = __BROWSERZAP_E2E__ \? E2E_LIMITS : PRODUCTION_LIMITS/, 'one compile-time choice, no runtime switch');

  const webpackConfig = fs.readFileSync(path.join(root, 'webpack.config.js'), 'utf8');
  assert.match(webpackConfig, /__BROWSERZAP_E2E__: JSON\.stringify\(e2e\)/, 'webpack defines the constant');
  assert.match(webpackConfig, /Boolean\(env && env\.e2e\)/, 'only --env e2e turns it on');
});

test('one sensitive-field word list: the engine and the workflow store agree (AU-16)', () => {
  const { SENSITIVE_SOURCE } = require('../bridge-server/workflow-schema.js');
  const source = fs.readFileSync(path.join(root, 'src', 'types', 'sensitive.ts'), 'utf8');
  const m = source.match(/SENSITIVE_SOURCE =\s*String\.raw`([^`]*)`/);
  assert.ok(m, 'SENSITIVE_SOURCE must be a String.raw literal in src/types/sensitive.ts');
  assert.equal(m[1], SENSITIVE_SOURCE);
  const re = new RegExp(SENSITIVE_SOURCE, 'i');
  for (const word of ['Password', 'pwd', 'One-time code', '2FA code', 'MFA', 'CVC', 'Card number', 'IBAN', 'Routing number', 'National ID', 'Passport']) {
    assert.ok(re.test(word), `${word} is sensitive`);
  }
  for (const word of ['Full name', 'City', 'Company', 'Spinach']) assert.equal(re.test(word), false, `${word} is not sensitive`);
});

// ─── Every trusted press yields first (AGENTS.md Known traps; SEC-C1) ───

test('only these files send a mouse press, and each of them asks the page to step Stop, the approval card and Done aside first', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const pressers = walk(path.join(root, 'src')).filter((f) => /\.tsx?$/.test(f) && fs.readFileSync(f, 'utf8').includes('mousePressed'))
    .map((f) => path.relative(root, f).replaceAll('\\', '/')).sort();
  // A new file here means a new way to press: it must call yieldAt() (or aimAndCheck) before the press, and be added to this list.
  assert.deepEqual(pressers, ['src/actions/input.ts']);
  const text = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  for (const f of ['src/pointer/actions.ts', 'src/selection/actions.ts']) {
    assert.match(text(f), /await beginMouseGesture\(/, `${f} starts presses through the guarded operation`);
  }
  const input = text('src/actions/input.ts');
  const body = (name) => input.slice(input.indexOf(name), input.indexOf('\n}\n', input.indexOf(name)));
  assert.match(body('export async function beginMouseGesture'), /await yieldAt\([\s\S]*await sendInput\([^;]*mouseMoved[\s\S]*await sendInput\([^;]*mousePressed/);
  assert.match(body('export async function trustedClickPoint'), /await yieldAt\(/);
  assert.match(body('export async function clickResolved'), /'aimAndCheck'/, 'a click is aimed (and yielded) before it is pressed');
  // The page side: both the aim and the dispatch-time check name their point to the overlays.
  assert.match(text('src/engine/snapshot.ts'), /yieldOverlays\(point\)/);
  assert.match(text('src/engine/cursor.ts'), /yieldOverlays\(draw\.point\)/);
});

test('SEC-M7: required keys are own properties, and a cleanup step of a retry takes no unknown field', () => {
  const { check } = require('../bridge-server/tools.js');
  const schema = { type: 'object', required: ['toString', 'name'], properties: { toString: { type: 'string' }, name: { type: 'string' } } };
  // `'toString' in {}` is true through the prototype: it must not count as given.
  assert.match(check(schema, { name: 'x' }, 'arguments'), /arguments\.toString is required/);
  assert.equal(check(schema, { toString: 'a', name: 'x' }, 'arguments'), null);

  const save = MCP_TOOLS.find((t) => t.name === 'workflow_save');
  const wf = (before) => ({ name: 'w', steps: [{ tool: 'element_click', args: { target: { name: 'x' } }, retry: { from: 0, attempts: 1, before } }] });
  assert.equal(validateArguments(save, wf([{ tool: 'browser_press_key', args: { key: 'Escape' }, note: 'close it' }])), null);
  assert.match(validateArguments(save, wf([{ tool: 'browser_press_key', args: { key: 'Escape' }, retry: { from: 0, attempts: 1 } }])),
    /not a known parameter/);
});

// ─── Audit phase 2b ───

test('SEC-H5: the origin allowlist is attached to browser_new_tab too, so the extension can refuse an address outside it', async (t) => {
  const stack = await startStack({ env: { BROWSERZAP_ALLOWED_ORIGINS: 'http://127.0.0.1:8788' } });
  t.after(() => stack.stop());
  await stack.call('browser_new_tab', { url: 'http://127.0.0.1:8788/a' });
  await stack.call('browser_list_tabs', {});
  const [open, list] = stack.received.filter((m) => m.type === 'action');
  assert.equal(open.action, 'new_tab');
  assert.deepEqual(open.params.allowedOrigins, ['http://127.0.0.1:8788']);
  assert.equal(list.params.allowedOrigins, undefined, 'tab listing is still not an origin-scoped action');
});

test('SEC-M12: the lint checks the Settings page for remote loads like the side panel', () => {
  assert.match(fs.readFileSync(path.join(root, 'scripts', 'lint.mjs'), 'utf8'), /'settings', 'settings\.html'/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'src', 'settings', 'settings.html'), 'utf8').replace(/127\.0\.0\.1|localhost/g, ''), /https?:\/\//i);
});

test('SEC-M10: every pill-* class the side panel uses has a style (a pill with no class rendered unstyled)', () => {
  const css = fs.readFileSync(path.join(root, 'src', 'sidepanel', 'sidepanel.css'), 'utf8');
  const defined = new Set([...css.matchAll(/\.pill-([a-z]+)\b/g)].map((m) => m[1]));
  const used = new Set();
  const dir = path.join(root, 'src', 'sidepanel');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.tsx'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/pill-([a-z]+)\b/g)) used.add(m[1]);
    // `pill-${x}`: every value x can take in a ternary next to it.
    for (const m of src.matchAll(/const pill = ([^;]+);/g)) for (const v of m[1].matchAll(/[?:]\s*'([a-z]+)'/g)) used.add(v[1]);
  }
  for (const name of used) assert.ok(defined.has(name), `pill-${name} is used but has no rule in sidepanel.css`);
});

test('SEC-M10: the side panel and Settings name the bridge port the worker reports, not a fixed 9334', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(read('src/sidepanel/App.tsx'), /state\?\.bridgePort \?\? 9334/);
  assert.match(read('src/settings/SettingsApp.tsx'), /state\?\.bridgePort \?\? 9334/);
  assert.match(read('src/background/service-worker.ts'), /bridgePort: bridge\.bridgePort/);
});

test('2b: the Stop pill is the one overlay part with a bounded "dead" time; the approval card and Done have none', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(read('src/engine/indicator.ts'), /pointerYield\(\{ deadMs: STOP_DEAD_MS, liveMs: STOP_LIVE_MS \}\)/);
  assert.doesNotMatch(read('src/engine/approval.ts'), /deadMs/);
  assert.doesNotMatch(read('src/engine/handoff.ts'), /deadMs/);
});

test('SEC-H10: a call still running when its session ended cannot write the control state back', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'background', 'session-store.ts'), 'utf8');
  const body = source.slice(source.indexOf('function saveControl('), source.indexOf('function forgetControl('));
  assert.match(body, /if \(sessions\.get\(session\.id\) !== session\) return;/, 'saveControl must skip a session that is no longer the live one');
});

test('perf 3b-2: Comment mode replaces its state object and never edits one in place (the panel broadcast compares it by identity)', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'background', 'comment-mode.ts'), 'utf8');
  assert.doesNotMatch(source, /\bstate\.(comments|activeTabId)\s*(=(?!=)|\.(push|splice|pop|shift|unshift|sort|reverse|fill|copyWithin)\()/, 'edit a copy and assign `state = { ... }`');
  assert.doesNotMatch(source, /\bstate\.comments\[[^\]]+\]\s*(\.\w+\s*)?=(?!=)/, 'a comment is replaced, not edited');
  assert.match(fs.readFileSync(path.join(root, 'src', 'background', 'state-delta.ts'), 'utf8'), /comments: \(comments\) => comments/);
});

test('perf 3b-2: the worker bounds what it remembers about challenges and workspaces', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'background', 'service-worker.ts'), 'utf8');
  const handoff = fs.readFileSync(path.join(root, 'src', 'background', 'handoff.ts'), 'utf8');
  assert.match(handoff, /setBounded\(clearedChallenges, pause\.docId, session\.id, MAX_CLEARED_CHALLENGES\)/);
  // The map lives in handoff.ts and is exported: no file of the worker may write it except through the cap.
  for (const file of fs.readdirSync(path.join(root, 'src', 'background')).filter((name) => name.endsWith('.ts'))) {
    const text = fs.readFileSync(path.join(root, 'src', 'background', file), 'utf8');
    assert.doesNotMatch(text, /clearedChallenges\.set\(/, `${file}: every cleared challenge goes through the cap`);
  }
  assert.match(source, /chrome\.tabGroups\?\.onRemoved\.addListener\(\(group\) => \{ workspaceTitles\.delete\(group\.id\); \}\)/);
});

test('perf 3b-2: setBounded keeps the newest entries, and setting a key again makes it the newest', () => {
  const map = new Map();
  for (let i = 0; i < 10; i++) setBounded(map, `doc${i}`, `s${i}`, 4);
  assert.deepEqual([...map.keys()], ['doc6', 'doc7', 'doc8', 'doc9'], 'the oldest went first');
  setBounded(map, 'doc6', 'again', 4);
  setBounded(map, 'doc10', 's10', 4);
  assert.deepEqual([...map.keys()], ['doc8', 'doc9', 'doc6', 'doc10'], 'a key set again is not the next to go');
  assert.equal(map.get('doc6'), 'again');
  for (let i = 0; i < 1000; i++) setBounded(map, `x${i}`, i, 4);
  assert.equal(map.size, 4);
});

// ─── browser_close_tab { all: true } through the real MCP server on an old build (perf wave 1, fix round 5) ───
// On an extension that does not list `finish_task`, the MCP server closes only the helper tabs that build can close
// itself (artifacts/perf-wave1/FIXES-5.md). The bridge's own gate for the same build is in tests/bridge.test.mjs.
{
const STORE_ID = 'bbnmhaonicbmljhbahimpgfafbjoijpe';

const TABS = [
  { id: 11, url: 'http://127.0.0.1:8788/a.html', title: 'A', active: true, role: 'main' },
  { id: 12, url: 'http://127.0.0.1:8788/b.html', title: 'B', active: false, role: 'helper' },
  { id: 13, url: 'http://127.0.0.1:8788/c.html', title: 'C', active: false, role: 'shared' },
  { id: 14, url: 'http://127.0.0.1:8788/d.html', title: 'D', active: false, role: 'workspace', workspace: 'Mine' },
  { id: 15, url: 'http://127.0.0.1:8788/e.html', title: 'E', active: false, role: 'shared-available' },
];

/** A fake 0.9.1 extension: answers list_tabs with TABS and close_tab with ok (or every action with `fail`). */
function oldBuild({ fail } = {}) {
  return (msg, reply) => {
    if (fail) return reply({ success: false, code: fail, error: 'The user currently has control of this session.', data: { state: 'needs_user', summary: 'The user currently has control of this session.', evidence: {} } });
    if (msg.action === 'list_tabs') return reply({ success: true, data: { state: 'completed', summary: `${TABS.length} tab(s)`, evidence: {}, tabs: TABS } });
    if (msg.action === 'close_tab') return reply({ success: true, data: { state: 'completed', summary: 'Closed the tab.', evidence: {} } });
    return reply({ success: true, data: { state: 'completed', summary: 'ok', evidence: {} } });
  };
}

test('close-all on a build without `actions`: one close_tab per helper only, UNSUPPORTED/needs_user, fast', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: oldBuild(), hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' } });
  t.after(() => s.stop());
  const t0 = Date.now();
  const { envelope } = await s.call('browser_close_tab', { all: true });
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `answered in ${ms} ms`);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'UNSUPPORTED');
  assert.equal(envelope.state, 'needs_user');
  assert.equal(envelope.evidence.finished, false);
  assert.equal(envelope.evidence.closed, 1);
  assert.deepEqual(envelope.evidence.closedTabIds, [12]);
  // Main, shared and workspace stay; a tab only offered to the session is not one of its tabs.
  assert.deepEqual(envelope.evidence.keptTabIds, [11, 13, 14]);
  assert.equal(envelope.evidence.kept, 3);
  assert.equal(envelope.evidence.unsupportedAction, 'finish_task');
  assert.equal(envelope.evidence.extensionVersion, '0.9.1');
  // C1 (perf wave 2): the release counts sit at the TOP LEVEL of the envelope, where a current extension's answer puts
  // them, and a copy stays in `evidence` for agents that read it there. The two are the same values.
  assert.equal(envelope.finished, false);
  assert.equal(envelope.closed, 1);
  assert.equal(envelope.kept, 3);
  assert.deepEqual(envelope.closedTabIds, [12]);
  assert.deepEqual(envelope.keptTabIds, [11, 13, 14]);
  for (const key of ['finished', 'closed', 'kept', 'closedTabIds', 'keptTabIds']) {
    assert.deepEqual(envelope[key], envelope.evidence[key], `top-level ${key} equals the copy in evidence`);
  }
  assert.match(envelope.summary, /^Closed 1 helper tab\(s\)\. The BrowserZap extension in Chrome \(0\.9\.1\) is too old to close the main tab/);
  assert.match(envelope.nextAction, /Do not repeat this call/);
  const actions = s.received.filter((m) => m.type === 'action');
  assert.equal(actions.filter((m) => m.action === 'finish_task').length, 0, 'finish_task never reached the old build');
  assert.deepEqual(actions.filter((m) => m.action === 'close_tab').map((m) => m.params?.tabId), [12]);
});

test('close-all on a build without `actions` while the person has control: refused, nothing closed', async (t) => {
  const s = await startStdioStack({ sandbox, onAction: oldBuild({ fail: 'USER_ACTION_REQUIRED' }), hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' } });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'USER_ACTION_REQUIRED');
  assert.equal(s.received.filter((m) => m.type === 'action' && m.action === 'close_tab').length, 0);
});

test('close-all on a build with no helper tab to close: closed 0, the main tab kept, counts at the top level and in evidence', async (t) => {
  const onlyMain = [{ id: 11, url: 'http://127.0.0.1:8788/a.html', title: 'A', active: true, role: 'main' }];
  const s = await startStdioStack({
    sandbox, hello: { extensionId: STORE_ID, extensionVersion: '0.9.1' },
    onAction: (msg, reply) => reply(msg.action === 'list_tabs'
      ? { success: true, data: { state: 'completed', summary: '1 tab(s)', evidence: {}, tabs: onlyMain } }
      : { success: true, data: { state: 'completed', summary: 'ok', evidence: {} } }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.error.code, 'UNSUPPORTED');
  assert.deepEqual([envelope.finished, envelope.closed, envelope.kept, envelope.closedTabIds, envelope.keptTabIds], [false, 0, 1, [], [11]]);
  assert.deepEqual([envelope.evidence.finished, envelope.evidence.closed, envelope.evidence.kept, envelope.evidence.closedTabIds, envelope.evidence.keptTabIds], [false, 0, 1, [], [11]]);
  assert.doesNotMatch(envelope.summary, /^Closed 0/);
});

test('close-all on a current extension: finished, closed, kept and the tab ids are at the top level of the envelope (docs/TOOL_CONTRACT.md)', async (t) => {
  // The shape the real service worker sends: the release counts are the answer's own fields, next to `state` and `summary`.
  const s = await startStdioStack({
    sandbox, hello: { extensionVersion: '0.9.3', actions: [...VALID_AGENT_ACTIONS] },
    onAction: (msg, reply) => reply({
      success: true,
      data: { state: 'completed', summary: 'Task finished: closed 2 tab(s), kept 1 for the person (ungrouped, with a note).', evidence: {}, finished: true, closed: 2, kept: 1, closedTabIds: [21, 22], keptTabIds: [23] },
    }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, true);
  assert.equal(envelope.finished, true);
  assert.equal(envelope.closed, 2);
  assert.equal(envelope.kept, 1);
  assert.deepEqual(envelope.closedTabIds, [21, 22]);
  assert.deepEqual(envelope.keptTabIds, [23]);
  // The old-extension answer has the same top-level shape, so an agent reads one place for both.
  assert.deepEqual(Object.keys(envelope).filter((k) => ['finished', 'closed', 'kept', 'closedTabIds', 'keptTabIds'].includes(k)).sort(), ['closed', 'closedTabIds', 'finished', 'kept', 'keptTabIds']);
});

test('close-all on a build that lists finish_task: finish_task is sent, no helper-only path', async (t) => {
  const s = await startStdioStack({
    sandbox, hello: { extensionVersion: '0.9.1', actions: [...VALID_AGENT_ACTIONS] },
    onAction: (msg, reply) => reply({ success: true, data: { state: 'completed', summary: 'Finished: closed 2 tab(s).', evidence: { finished: true, closed: 2, kept: 0 } } }),
  });
  t.after(() => s.stop());
  const { envelope } = await s.call('browser_close_tab', { all: true });
  assert.equal(envelope.ok, true);
  assert.equal(envelope.evidence.finished, true);
  assert.deepEqual(s.received.filter((m) => m.type === 'action').map((m) => m.action), ['finish_task']);
});
}

// ─── form_fill and a large non-JSON result through the real MCP server (perf wave 1, B6 and B4/R1-10) ───
// form_fill stops at the first failing field, sends nothing after it and never puts a value in a log; a large extension
// result that is not JSON fails its MCP call at once. This section sits in its own block: `formSite` and `SECRET_VALUE`
// are its own, and it uses this file's `sandbox` and `startStdioStack`.
{
const { FAST_RELAY_MIN_BYTES } = require('../bridge-server/server.js');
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

}
