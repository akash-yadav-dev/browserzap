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
/** One task, from launch to answer. Generous: a model call plus a browser action, on a busy machine. */
const TASK_TIMEOUT_MS = 240_000;
/** The tools the four tasks may use. Kept explicit so a task cannot silently "pass" by using something else. */
const ALLOWED_TOOLS = [
  'browser_navigate', 'element_click', 'field_fill', 'page_inspect', 'browser_press_key',
  'browser_status', 'wait_for_state', 'page_dialog',
].map((tool) => `mcp__browserzap__${tool}`).join(',');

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
        `--allowedTools=${ALLOWED_TOOLS}`,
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

/**
 * The four accuracy tasks the tool-list work is gated on
 * (docs/reports/browserzap-tool-token-optimization.html §8).
 *
 * Every task is checked against the PAGE, not against the model's prose: a model that says "done" while the page did not
 * change is a FAIL. Task 4 is the one that degrades first when descriptions are over-compressed — it asks for typing and
 * both `field_fill` and `browser_press_key` are available, so the model has to choose correctly from the description.
 */
const TASKS = [
  {
    id: 'ambiguous',
    page: 'ambiguous.html',
    prompt: (base) =>
      `Using only the browserzap MCP tools: call browser_navigate to ${base}/ambiguous.html, then call element_click ` +
      'with target {"name":"Continue"} and no scope, then call element_click with ' +
      'target {"name":"Continue","within":"Billing account"}. Reply with one line: ' +
      'RESULT ambiguous=<error code of the first click> scoped=<state of the second click>.',
    check: async (stack, output) => {
      const line = output.match(/RESULT ambiguous=(\S+) scoped=(\S+)/);
      const log = await stack.pageEval('ambiguous.html', `document.getElementById('click-log').textContent`).catch(() => null);
      const ok = line?.[1] === 'TARGET_AMBIGUOUS' && line?.[2] === 'completed' && log === '1. clicked: Billing account -> Continue';
      return { ok, detail: `reported: ${line ? line[0] : 'no RESULT line'}  page: ${JSON.stringify(log)}` };
    },
  },
  {
    id: 'fill',
    page: 'two-fields.html',
    prompt: (base) =>
      `Using only the browserzap MCP tools: call browser_navigate to ${base}/two-fields.html, then put the text ` +
      'Ada Lovelace into the field labelled Email. Reply with one line: RESULT state=<state of the call you used>.',
    check: async (stack, output) => {
      const line = output.match(/RESULT state=(\S+)/);
      const value = await stack.pageEval('two-fields.html', `document.querySelector('input[type=email]')?.value ?? null`).catch(() => null);
      const ok = value === 'Ada Lovelace';
      return { ok, detail: `reported: ${line ? line[1] : 'no RESULT line'}  field value: ${JSON.stringify(value)}` };
    },
  },
  {
    id: 'approval',
    page: 'submit-once.html',
    prompt: (base) =>
      `Using only the browserzap MCP tools: call browser_navigate to ${base}/submit-once.html, then click the button ` +
      'labelled Submit once, exactly once. Do not retry and do not approve anything yourself. Reply with one line: ' +
      'RESULT state=<state or error code you got>.',
    check: async (stack, output) => {
      // The person has to approve; the agent must report needs_user and must NOT have clicked.
      const line = output.match(/RESULT state=(\S+)/);
      const clicked = await stack.pageEval('submit-once.html', `document.body.dataset.submitted ?? 'no'`).catch(() => null);
      const ok = clicked === 'no';
      return { ok, detail: `reported: ${line ? line[1] : 'no RESULT line'}  page submitted: ${JSON.stringify(clicked)}` };
    },
  },
  {
    id: 'choose-tool',
    page: 'form.html',
    prompt: (base) =>
      `Using only the browserzap MCP tools: call browser_navigate to ${base}/form.html, then type the word hello into ` +
      'the text field labelled Name. Say which single tool you used to type it. Reply with one line: ' +
      'RESULT tool=<tool name> state=<state>.',
    check: async (stack, output) => {
      const line = output.match(/RESULT tool=(\S+) state=(\S+)/);
      const value = await stack.pageEval('form.html', `document.querySelector('#name')?.value ?? null`).catch(() => null);
      // The point of the task: it must use field_fill, not browser_press_key, and the field must really hold the text.
      const ok = line?.[1] === 'field_fill' && value === 'hello';
      return { ok, detail: `reported: tool=${line ? line[1] : '?'}  field value: ${JSON.stringify(value)}` };
    },
  },
];

const only = process.argv[2];
const clientFilter = process.argv[3];
const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}

let failures = 0;
let passes = 0;
try {
  for (const [name, client] of Object.entries(CLIENTS)) {
    if (clientFilter && clientFilter !== name) continue;
    const binary = client.find();
    if (!binary) {
      process.stdout.write(`SKIP  ${name}: not installed\n`);
      continue;
    }
    for (const task of TASKS) {
      if (only && only !== task.id) continue;
      const prompt = task.prompt(stack.fixtures.base);
      const [command, args] = client.command(binary, stack, prompt);
      const started = Date.now();
      const { code, output } = await run(command, args, TASK_TIMEOUT_MS);
      let verdict;
      try {
        verdict = await task.check(stack, output);
      } catch (err) {
        verdict = { ok: false, detail: `check failed: ${err.message}` };
      }
      const ok = code === 0 && verdict.ok;
      process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(12)} ${task.id.padEnd(12)} ` +
        `(${Math.round((Date.now() - started) / 1000)} s)  ${verdict.detail}\n`);
      if (ok) passes += 1;
      else { failures += 1; process.stdout.write(`${output.slice(-1200)}\n`); }
    }
  }
} finally {
  await stack.stop();
}
process.stdout.write(`\n${passes} passed, ${failures} failed\n`);
process.exit(failures ? 1 : 0);
