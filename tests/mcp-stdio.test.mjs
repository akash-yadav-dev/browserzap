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

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'browsio-mcp-test-'));
process.env.BROWSIO_HOME = sandbox;

const { createBridgeServer } = require('../bridge-server/server.js');

const TEST_SECRET = 'c'.repeat(64);

/** Start the MCP server against a private bridge and wire up JSON-RPC plumbing. */
async function startMcpServer() {
  const bridge = createBridgeServer({ port: 0, secret: TEST_SECRET, log: () => {} });
  const { port } = await bridge.ready;

  const child = spawn(process.execPath, [path.join(root, 'bridge-server', 'index.js')], {
    env: {
      ...process.env,
      BROWSIO_HOME: sandbox,
      BROWSIO_BRIDGE_PORT: String(port),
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

  // Keep stderr drained so the child never blocks on a full pipe.
  child.stderr.on('data', () => {});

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

  return { child, request, bridge, port };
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

test('initialize reports the browsio server identity', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  const response = await server.request('initialize', {
    protocolVersion: '2024-11-05',
    clientInfo: { name: 'integration-test', version: '1.0.0' },
  });

  assert.ok(response.result, `expected a result, got ${JSON.stringify(response)}`);
  assert.equal(response.result.serverInfo.name, 'browsio');
  assert.ok(response.result.capabilities.tools);
});

test('tools/list exposes the tool surface and no arbitrary-code-execution tool', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  const response = await server.request('tools/list', {});
  const tools = response.result.tools;
  const names = tools.map((tool) => tool.name);

  assert.ok(names.includes('browser_get_page_info'), 'expected the page-info tool');
  assert.ok(names.includes('browser_click'), 'expected the click tool');
  assert.ok(names.includes('browser_request_user'), 'expected the human-handoff tool');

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

  // Wait for the MCP server to finish authenticating to the bridge.
  await new Promise((resolve) => setTimeout(resolve, 600));

  const response = await server.request('tools/call', {
    name: 'browser_get_page_info',
    arguments: {},
  });

  // No extension is connected, so the bridge buffers the request and eventually
  // answers with a disconnect error. Either an immediate error or a timeout
  // error is acceptable — what must never happen is a fabricated success.
  const text = JSON.stringify(response);
  assert.equal(text.includes('"ok":true'), false, 'must not report success without a browser');
  assert.ok(
    /Error|error/i.test(text),
    `expected an error result, got ${text.slice(0, 300)}`,
  );
});

test('malformed input does not take the server down', async (t) => {
  const server = await startMcpServer();
  t.after(() => stop(server));

  server.child.stdin.write('this is not json\n');
  server.child.stdin.write('{"jsonrpc":"2.0","id":\n');

  await new Promise((resolve) => setTimeout(resolve, 300));

  // Still responsive afterwards.
  const response = await server.request('ping', {});
  assert.ok(response.result !== undefined, 'server should still answer after malformed input');
  assert.equal(server.child.exitCode, null, 'the process must still be running');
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
