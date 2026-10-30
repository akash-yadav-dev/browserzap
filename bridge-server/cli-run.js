/**
 * BrowserZap — `browserzap run <workflow> [--params <file.csv|file.json>]`
 * (docs/WORKFLOWS.md §4.9): run a saved workflow from a terminal, with no
 * agent. One row of the file is one run (BrowserZap Pro for more than one).
 *
 * It starts this package's MCP server as a child and calls workflow_run over
 * stdio, so a terminal run is exactly an agent's run: the same bridge, the same
 * authenticated session, every step through the extension's checks. Progress
 * goes to stderr; the summary (counts, step numbers, causes, screenshot paths,
 * the report id — never values) goes to stdout.
 *
 * Exit code: 0 when every run completed, 1 when any did not, 2 for bad input.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const { parseParamSets } = require('./param-sets');

const USAGE = 'Usage: browserzap run <workflow> [--params <file.csv|file.json>] [--stop-on-error]';

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i !== -1 ? argv[i + 1] : undefined;
}

/** A tiny MCP client over the child's stdio. */
function startServer({ env = process.env } = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, 'mcp-server.js')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let nextId = 1;
  const onProgress = new Set();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method === 'notifications/progress') {
      for (const fn of onProgress) fn(msg.params?.message);
      return;
    }
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  function request(method, params) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve, reject) => {
      pending.set(id, resolve);
      exited.then(() => reject(new Error('The BrowserZap MCP server stopped.')));
    });
  }
  async function call(name, args, progressToken) {
    const response = await request('tools/call', { name, arguments: args, ...(progressToken ? { _meta: { progressToken } } : {}) });
    if (response.error) throw new Error(response.error.message);
    return JSON.parse(response.result.content.at(-1).text);
  }
  function stop() {
    child.stdin.end();
    return exited;
  }
  return { request, call, stop, onProgress };
}

/** Lines a person reads at the end of a run. */
function describe(env) {
  const lines = [env.summary];
  const runs = env.evidence?.runs ?? [];
  for (const run of runs.filter((r) => !r.ok)) {
    const f = run.failedStep;
    lines.push(`  ${run.name}: ${f ? `step ${f.number} (${f.tool}${f.target ? ` ${f.target}` : ''})` : 'did not start'} — ${run.code ?? 'failed'}` +
      `${f?.likelyCause ? `, ${f.likelyCause}` : ''}${f?.screenshot ? `\n    screenshot: ${f.screenshot}` : ''}`);
  }
  if (env.evidence?.report) lines.push(`Report: ${env.evidence.report} (browserzap --runs)`);
  const resolved = runs.reduce((n, r) => n + (r.resolvedSteps ?? 0), 0);
  if (resolved) lines.push(`  ${resolved} step(s) resolved in place (a wait, then the same step again).`);
  if (!runs.length && !env.ok && env.nextAction) lines.push(env.nextAction);
  return lines.join('\n');
}

async function runCommand(argv, { env = process.env, out = process.stdout, err = process.stderr } = {}) {
  const name = argv[0] && !argv[0].startsWith('-') ? argv[0] : null;
  if (!name) {
    err.write(`${USAGE}\n`);
    return 2;
  }
  const file = argValue(argv, '--params');
  const server = startServer({ env });
  try {
    await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'browserzap-cli', version: '1' } });
    const got = await server.call('workflow_get', { name });
    if (!got.ok) {
      err.write(`${got.summary}\n`);
      return 2;
    }
    const args = { name };
    if (file) {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (e) {
        err.write(`Cannot read ${file}: ${e.message}\n`);
        return 2;
      }
      let sets;
      try {
        sets = parseParamSets(text, got.workflow);
      } catch (e) {
        err.write(`${file}: ${e.message}\n`);
        return 2;
      }
      if (sets.paramSets.length === 1) {
        // One row is an ordinary run, so the free plan can use a parameter file too.
        args.params = sets.paramSets[0];
      } else {
        args.paramSets = sets.paramSets;
        args.labels = sets.labels;
        args.onError = argv.includes('--stop-on-error') ? 'stop' : 'continue';
      }
      err.write(`Running "${name}" for ${sets.paramSets.length} row(s) from ${path.basename(file)}…\n`);
    } else {
      err.write(`Running "${name}"…\n`);
    }
    server.onProgress.add((message) => { if (message) err.write(`  ${message}\n`); });
    const result = await server.call('workflow_run', args, 'cli');
    out.write(`${describe(result)}\n`);
    return result.ok ? 0 : 1;
  } finally {
    await server.stop();
  }
}

module.exports = { runCommand, describe, USAGE };
