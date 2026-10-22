/**
 * Minimal MCP stdio client for any server (BrowserZap, Playwright MCP, Chrome DevTools MCP).
 * Used by the benchmark and the demo; measures each tools/call and the bytes it returned.
 */

import readline from 'node:readline';
import { spawn } from 'node:child_process';

export function startMcpServer(command, args, { env = {}, cwd } = {}) {
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    cwd,
    shell: process.platform === 'win32' && /\.cmd$|^npx$/.test(command),
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const pending = new Map();
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  function request(method, params, timeout = 90_000) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
      pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
    });
  }

  function notify(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async function initialize(name = 'browserzap-benchmark') {
    const res = await request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name, version: '1.0.0' },
    });
    notify('notifications/initialized', {});
    return res.result;
  }

  /** Call a tool. Returns { text, bytes, ms, isError, raw }. */
  async function call(name, args = {}) {
    const started = performance.now();
    const res = await request('tools/call', { name, arguments: args });
    const ms = performance.now() - started;
    if (res.error) return { text: res.error.message, bytes: 0, ms, isError: true, raw: res };
    const content = res.result?.content ?? [];
    const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const bytes = Buffer.byteLength(JSON.stringify(content));
    return { text, bytes, ms, isError: res.result?.isError === true, raw: res.result };
  }

  async function stop() {
    try { child.stdin.end(); } catch { /* gone */ }
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(); }, 4000);
    });
  }

  return { child, request, initialize, call, stop, stderr: () => stderr };
}
