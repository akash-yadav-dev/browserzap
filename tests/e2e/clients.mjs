#!/usr/bin/env node
/**
 * Real MCP client compatibility check (plan Phase 6, milestone M14).
 *
 * Starts the E2E stack (Chromium + extension + bridge + fixtures), then asks
 * each installed agent CLI to drive BrowserZap through MCP and checks the result
 * against the page itself. Client configuration is passed per run
 * (--mcp-config / -c overrides): nothing is written to any client's config.
 *
 * Opt-in because it spends model calls on your own accounts:
 *   npm run test:clients                 every client found
 *   npm run test:clients -- claude-code  one client
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { startStack, ROOT } from './harness.mjs';

const ENTRY = path.join(ROOT, 'bridge-server', 'index.js');
const posix = (p) => p.split(path.sep).join('/');

function which(command) {
  try {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    return execFileSync(finder, [command], { encoding: 'utf8' }).split(/\r?\n/).find(Boolean) ?? null;
  } catch {
    return null;
  }
}

function codexScript() {
  const npmRoot = process.platform === 'win32'
    ? path.join(process.env.APPDATA ?? '', 'npm', 'node_modules')
    : (() => { try { return execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
  const script = path.join(npmRoot, '@openai', 'codex', 'bin', 'codex.js');
  return fs.existsSync(script) ? script : null;
}

const CLIENTS = {
  'claude-code': {
    find: () => which(process.platform === 'win32' ? 'claude.exe' : 'claude'),
    command(binary, stack, prompt) {
      const config = path.join(stack.home, 'mcp.json');
      fs.writeFileSync(config, JSON.stringify({
        mcpServers: {
          browserzap: {
            command: process.execPath,
            args: [ENTRY],
            env: { BROWSERZAP_HOME: stack.home, BROWSERZAP_BRIDGE_PORT: String(stack.bridgePort) },
          },
        },
      }));
      return [binary, [
        '-p', '--strict-mcp-config', '--mcp-config', config,
        // '=' form: --allowedTools is variadic and would otherwise swallow the prompt.
        '--allowedTools=mcp__browserzap__browser_navigate,mcp__browserzap__element_click',
        prompt,
      ]];
    },
  },
  codex: {
    find: codexScript,
    command(script, stack, prompt) {
      return [process.execPath, [
        script, 'exec', '--skip-git-repo-check',
        '-c', `mcp_servers.browserzap.command="${posix(process.execPath)}"`,
        '-c', `mcp_servers.browserzap.args=["${posix(ENTRY)}"]`,
        '-c', `mcp_servers.browserzap.env={BROWSERZAP_HOME="${posix(stack.home)}",BROWSERZAP_BRIDGE_PORT="${stack.bridgePort}"}`,
        '-c', 'mcp_servers.browserzap.default_tools_approval_mode="approve"',
        prompt,
      ]];
    },
  },
};

function run(command, args, timeoutMs = 240_000) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: os.tmpdir() });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

const wanted = process.argv[2];
const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}

let failures = 0;
try {
  for (const [name, client] of Object.entries(CLIENTS)) {
    if (wanted && wanted !== name) continue;
    const binary = client.find();
    if (!binary) {
      process.stdout.write(`SKIP  ${name}: not installed\n`);
      continue;
    }
    // Fresh page each time so the click log starts empty.
    const prompt =
      `Using only the browserzap MCP tools: call browser_navigate to ${stack.fixtures.base}/ambiguous.html, ` +
      'then call element_click with target {"name":"Continue"} and no scope, then call element_click with ' +
      'target {"name":"Continue","within":"Billing account"}. Reply with one line: ' +
      'RESULT ambiguous=<error code of the first click> scoped=<state of the second click>.';
    const [command, args] = client.command(binary, stack, prompt);
    const started = Date.now();
    const { code, output } = await run(command, args);
    const line = output.match(/RESULT ambiguous=(\S+) scoped=(\S+)/);
    const log = await stack.pageEval('ambiguous.html', `document.getElementById('click-log').textContent`).catch(() => null);
    const ok = code === 0 && line?.[1] === 'TARGET_AMBIGUOUS' && line?.[2] === 'completed' &&
      log === '1. clicked: Billing account -> Continue';
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${Math.round((Date.now() - started) / 1000)} s)  ` +
      `reported: ${line ? line[0] : 'no RESULT line'}  page: ${JSON.stringify(log)}\n`);
    if (!ok) {
      failures++;
      process.stdout.write(`${output.slice(-1500)}\n`);
    }
  }
} finally {
  await stack.stop();
}
process.exit(failures ? 1 : 0);
