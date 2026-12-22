/**
 * MCP stdio integration test.
 *
 * Speaks JSON-RPC to the real MCP server process over stdin/stdout — the same
 * way an actual MCP client does. This is the layer that a user's agent talks to,
 * so it is tested end-to-end rather than unit-tested in isolation.
 *
 * The test starts its own loopback bridge first so the MCP server connects as a
 * client instead of spawning a detached bridge child that would outlive the run.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-mcp-test-'));
process.env.BROWSERZAP_HOME = sandbox;

const { createBridgeServer } = require('../bridge-server/server.js');

const TEST_SECRET = 'c'.repeat(64);
// The MCP child reads its token from BROWSERZAP_HOME; give it the bridge's secret so
// these tests exercise an authenticated session, not a rejected one.
fs.writeFileSync(path.join(sandbox, 'bridge-secret'), TEST_SECRET, { mode: 0o600 });

/** Start the MCP server against a private bridge and wire up JSON-RPC plumbing. */
async function startMcpServer() {
  const bridge = createBridgeServer({ port: 0, secret: TEST_SECRET, log: () => {} });
  const { port } = await bridge.ready;

  const child = spawn(process.execPath, [path.join(root, 'bridge-server', 'index.js')], {
    env: {
      ...process.env,
      // This stack has no extension on purpose; never open the user's real Chrome (docs/AUTO_LAUNCH.md).
      BROWSERZAP_AUTO_LAUNCH: '0',
      BROWSERZAP_HOME: sandbox,
      BROWSERZAP_BRIDGE_PORT: String(port),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }
    const resolver = pending.get(message.id);
    if (resolver) {
      pending.delete(message.id);
      resolver(message);
    }
  });

  // Keep stderr drained so the child never blocks on a full pipe (and keep it, to see when the session is registered).
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`no response to ${method} within 10s`));
      }, 10000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  return { child, request, bridge, port, stderr: () => stderr };
}

function stop({ child, bridge }) {
  return new Promise((resolve) => {
    child.stdin.end();
    child.once('exit', async () => {
      await bridge.close();
      resolve();
    });
    setTimeout(async () => {
      try { child.kill(); } catch { /* already gone */ }
      await bridge.close();
      resolve();
    }, 4000);
  });
}

test.after(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('initialize reports the browserzap server identity', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  const response = await server.request('initialize', {
    protocolVersion: '2024-11-05',
    clientInfo: { name: 'integration-test', version: '1.0.0' },
  });

  assert.ok(response.result, `expected a result, got ${JSON.stringify(response)}`);
  assert.equal(response.result.serverInfo.name, 'browserzap');
  assert.ok(response.result.capabilities.tools);
});

test('protocol version is negotiated: a supported version is echoed, anything else gets the newest', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));
  for (const [asked, answered] of [
    ['2024-11-05', '2024-11-05'],
    ['2025-03-26', '2025-03-26'],
    ['2025-06-18', '2025-06-18'],
    ['2099-01-01', '2025-06-18'],
    [undefined, '2025-06-18'],
  ]) {
    const response = await server.request('initialize', { protocolVersion: asked, clientInfo: { name: 'negotiation-test', version: '1' } });
    assert.equal(response.result.protocolVersion, answered, `client asked ${asked}`);
  }
});

test('optional MCP methods some clients call anyway get valid empty answers', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));
  assert.deepEqual((await server.request('resources/list', {})).result, { resources: [] });
  assert.deepEqual((await server.request('resources/templates/list', {})).result, { resourceTemplates: [] });
  assert.deepEqual((await server.request('prompts/list', {})).result, { prompts: [] });
  assert.deepEqual((await server.request('logging/setLevel', { level: 'info' })).result, {});
});

test('every tool carries a title and MCP annotations that match what it does', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));
  const { tools } = (await server.request('tools/list', {})).result;
  for (const tool of tools) {
    // `title` is the MCP-spec field and is what a client displays. It used to be
    // repeated inside `annotations` byte for byte (~1.4 kB of an 80 kB payload
    // sent on every request), so `annotations.title` is now optional and only
    // written when it differs (tools.js; tests/tools-budget.test.mjs).
    assert.ok(tool.title, `${tool.name} has a title`);
    if (tool.annotations?.title !== undefined) assert.equal(tool.annotations.title, tool.title, `${tool.name} annotations.title does not contradict title`);
    for (const hint of ['readOnlyHint', 'openWorldHint']) assert.equal(typeof tool.annotations[hint], 'boolean', `${tool.name}.${hint}`);
  }
  const byName = Object.fromEntries(tools.map((t2) => [t2.name, t2.annotations]));
  for (const name of ['page_inspect', 'browser_status', 'wait_for_state', 'screenshot_capture', 'workflow_list', 'workflow_get']) {
    assert.equal(byName[name].readOnlyHint, true, `${name} is read-only`);
  }
  for (const name of ['element_click', 'browser_press_key', 'workflow_run', 'workflow_delete']) {
    assert.equal(byName[name].destructiveHint, true, `${name} may be destructive`);
  }
});

test('tools/list exposes the tool surface and no arbitrary-code-execution tool', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  const response = await server.request('tools/list', {});
  const tools = response.result.tools;
  const names = tools.map((tool) => tool.name);

  for (const expected of [
    'browser_status', 'page_inspect', 'browser_navigate', 'element_click', 'field_fill',
    'select_option', 'wait_for_state', 'screenshot_capture', 'task_pause', 'task_resume',
  ]) {
    assert.ok(names.includes(expected), `expected the ${expected} tool (plan section 6)`);
  }
  for (const removed of ['browser_click', 'browser_type', 'browser_get_dom', 'browser_hover']) {
    assert.equal(names.includes(removed), false, `${removed} bypassed the safe path and must stay removed`);
  }

  assert.equal(
    names.includes('browser_execute_js'),
    false,
    'browser_execute_js must not be exposed (finding SEC-02)',
  );
  assert.equal(
    names.some((name) => /exec|eval/i.test(name)),
    false,
    'no tool name may imply code execution',
  );

  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0, `${tool.name} needs a description`);
    assert.equal(tool.inputSchema?.type, 'object', `${tool.name} needs an object input schema`);
  }
});

test('an unknown method returns a JSON-RPC method-not-found error', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  const response = await server.request('definitely/not/a/method', {});
  assert.ok(response.error, 'expected an error object');
  assert.equal(response.error.code, -32601);
});

test('a tool call fails closed when no browser extension is attached', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  // Wait for the MCP server to finish authenticating to the bridge (it says so on stderr).
  for (let i = 0; i < 200 && !server.stderr().includes('session_registered'); i++) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(server.stderr().includes('session_registered'), 'the MCP server registered its session with the bridge');

  const response = await server.request('tools/call', {
    name: 'browser_status',
    arguments: {},
  });

  // The bridge is up but no extension is attached: the status tool must say so
  // plainly. What must never happen is a fabricated success.
  const envelope = JSON.parse(response.result.content.at(-1).text);
  assert.equal(response.result.isError, true);
  assert.equal(envelope.ok, false, 'must not report success without a browser');
  assert.equal(envelope.error.code, 'BRIDGE_DISCONNECTED');
  assert.equal(envelope.evidence.extension, 'not_connected');
  assert.ok(envelope.nextAction, 'a recovery hint is provided');
});

test('malformed input does not take the server down', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  server.child.stdin.write('this is not json\n');
  server.child.stdin.write('{"jsonrpc":"2.0","id":\n');

  // Still responsive afterwards: the lines are read in order, so the answer to this ping comes after both bad ones.
  const response = await server.request('ping', {});
  assert.ok(response.result !== undefined, 'server should still answer after malformed input');
  assert.equal(server.child.exitCode, null, 'the process must still be running');
  // Both bad lines were read and refused (stderr is a separate pipe, so it may trail the ping's answer).
  const parseErrors = () => server.stderr().split('\n').filter((l) => l.includes('"parse_error"')).length;
  for (let i = 0; i < 200 && parseErrors() < 2; i++) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(parseErrors(), 2, 'each malformed line is logged as a parse error');
});

test('closing stdin shuts the server down cleanly', async (t) => {
  const server = await startMcpServer();

  const exited = new Promise((resolve) => server.child.once('exit', resolve));
  server.child.stdin.end();

  const code = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000)),
  ]);

  assert.notEqual(code, 'timeout', 'the MCP server should exit when stdin closes');
  await server.bridge.close();
});
