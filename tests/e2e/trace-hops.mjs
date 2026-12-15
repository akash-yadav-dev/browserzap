#!/usr/bin/env node
/**
 * Where does a call lose time before the extension starts it? (perf wave 2, B1 / backlog N2, F6)
 *
 *   npm run build && node tests/e2e/trace-hops.mjs            (writes artifacts/perf-wave2/data/trace-hops.json)
 *   TRACE_RUNS=20 TRACE_IDLE_S=40 TRACE_THINK_MS=3000 TRACE_OUT=path.json node tests/e2e/trace-hops.mjs
 *
 * Runs the scenarios where wave 1 saw time outside the action (S12 ambiguous click, S14 moving target, and a call after
 * a long idle) with BROWSERZAP_TRACE on, then joins the hop stamps of every timed call (bridge-server/trace.js) with
 * the call's own clock and the timings the extension reported:
 *
 *   pre     client call start -> exec.start   (the MCP server's work before it starts the action: profile checks)
 *   ready   exec.start -> exec.send           (waiting for the bridge session)
 *   toBr    exec.send -> bridge.in            (MCP server -> bridge socket)
 *   brProc  bridge.in -> bridge.to_ext        (routing in the bridge)
 *   toSw    bridge.to_ext -> sw.received      (bridge -> the extension's service worker: the suspect)
 *   sw      timings.extension                 (inside the extension)
 *   fromSw  sw end -> bridge.from_ext         (the reply back to the bridge)
 *   brOut   bridge.from_ext -> bridge.to_agent
 *   toMcp   bridge.to_agent -> exec.result
 *   post    exec.result -> client call end    (the MCP server after the result)
 *
 * It measures; it changes nothing about how a call runs. Headless throwaway Chromium, the production build.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, startMcp, until, ROOT } from './harness.mjs';

const RUNS = Number(process.env.TRACE_RUNS || 20);
const IDLE_S = Number(process.env.TRACE_IDLE_S || 40);
const IDLE_RUNS = Number(process.env.TRACE_IDLE_RUNS || 3);
const BUSY_RUNS = Number(process.env.TRACE_BUSY_RUNS || 10);
const ONLY = process.env.TRACE_ONLY ? new Set(process.env.TRACE_ONLY.split(',')) : null;
const want = (name) => ONLY === null || ONLY.has(name);
const THINK_MS = Number(process.env.TRACE_THINK_MS || 3000);
const OUT = process.env.TRACE_OUT || path.join(ROOT, 'artifacts', 'perf-wave2', 'data', 'trace-hops.json');
const TRACE_FILE = path.join(os.tmpdir(), `browserzap-trace-${process.pid}.jsonl`);
fs.rmSync(TRACE_FILE, { force: true });
process.env.BROWSERZAP_TRACE = TRACE_FILE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.round(a + Math.random() * (b - a));

const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const base = stack.fixtures.base;
const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
await until(() => mcp.stderr().includes('session_registered'), { what: 'BrowserZap MCP session' });

const samples = [];
async function timed(scenario, run, tool, args) {
  const t0 = Date.now();
  const env = await mcp.call(tool, args, { timeoutMs: 90_000 });
  const t1 = Date.now();
  const timings = env.evidence?.timings ?? env.error?.timings ?? null;
  samples.push({ scenario, run, tool, t0, t1, ms: t1 - t0, ok: env.ok === true, code: env.error?.code ?? null, timings });
  return env;
}
async function plain(tool, args) {
  return mcp.call(tool, args, { timeoutMs: 90_000 });
}

try {
  await plain('browser_status', { includeTab: true });

  if (want('s12')) for (let run = 1; run <= RUNS; run++) {
    await plain('browser_navigate', { url: `${base}/ambiguous.html` });
    await sleep(THINK_MS);
    await timed('S12 ambiguous click', run, 'element_click', { target: { name: 'Continue' } });
  }

  if (want('s14')) for (let run = 1; run <= Math.min(RUNS, 10); run++) {
    await plain('browser_navigate', { url: `${base}/perf1/moving.html?shift&slide` });
    await sleep(rand(THINK_MS, THINK_MS + 1800));
    await timed('S14 moving target', run, 'element_click', { target: { role: 'button', name: 'Choose green' } });
  }

  // A 180 ms task every 200 ms keeps the main thread busy: where `prepare` (the pre-action reads) shows (backlog F2).
  if (want('busy')) for (let run = 1; run <= BUSY_RUNS; run++) {
    await plain('browser_navigate', { url: `${base}/bench2/busy.html` });
    await sleep(THINK_MS);
    await timed('S4 busy click', run, 'element_click', { target: { role: 'button', name: 'Mark as read' } });
  }

  if (want('idle')) for (let run = 1; run <= IDLE_RUNS; run++) {
    await plain('browser_navigate', { url: `${base}/bench2/click.html` });
    process.stdout.write(`  idle ${IDLE_S} s (run ${run}/${IDLE_RUNS}) ...\n`);
    await sleep(IDLE_S * 1000);
    await timed(`after ${IDLE_S} s idle`, run, 'element_click', { target: { role: 'button', name: 'Add item' } });
  }
} finally {
  await mcp.stop();
  await stack.stop();
}

// ─── join the hops ───────────────────────────────────────────────────────────

const events = fs.existsSync(TRACE_FILE)
  ? fs.readFileSync(TRACE_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const byId = new Map();
for (const e of events) {
  if (typeof e.id !== 'string') continue;
  if (!byId.has(e.id)) byId.set(e.id, {});
  byId.get(e.id)[e.hop] = e;
}

const rows = [];
for (const s of samples) {
  const recv = s.timings?.receivedAt;
  let hops = null;
  if (typeof recv === 'number') {
    for (const h of byId.values()) if (h['exec.result']?.sw === recv) { hops = h; break; }
  }
  const row = { scenario: s.scenario, run: s.run, ms: s.ms, ok: s.ok, code: s.code, extension: s.timings?.extension ?? null, prepare: s.timings?.prepare ?? null, timings: s.timings };
  if (hops && hops['exec.start'] && hops['exec.send'] && hops['bridge.in'] && hops['bridge.to_ext'] && hops['bridge.from_ext'] && hops['bridge.to_agent']) {
    const ext = s.timings.extension;
    Object.assign(row, {
      pre: hops['exec.start'].t - s.t0,
      ready: hops['exec.send'].t - hops['exec.start'].t,
      toBr: hops['bridge.in'].t - hops['exec.send'].t,
      brProc: hops['bridge.to_ext'].t - hops['bridge.in'].t,
      toSw: recv - hops['bridge.to_ext'].t,
      sw: ext,
      fromSw: hops['bridge.from_ext'].t - (recv + ext),
      brOut: hops['bridge.to_agent'].t - hops['bridge.from_ext'].t,
      toMcp: hops['exec.result'].t - hops['bridge.to_agent'].t,
      post: s.t1 - hops['exec.result'].t,
    });
  } else {
    row.unjoined = true;
  }
  row.outside = row.extension === null ? null : s.ms - row.extension;
  rows.push(row);
}

const cols = ['pre', 'ready', 'toBr', 'brProc', 'toSw', 'sw', 'fromSw', 'brOut', 'toMcp', 'post'];
const pad = (v, n) => String(v ?? '-').padStart(n);
process.stdout.write(`\n${'scenario'.padEnd(22)} run  total outside ${cols.map((c) => pad(c, 6)).join(' ')}\n`);
for (const r of rows) {
  process.stdout.write(`${r.scenario.padEnd(22)} ${pad(r.run, 3)} ${pad(r.ms, 6)} ${pad(r.outside, 7)} ${cols.map((c) => pad(r[c], 6)).join(' ')}${r.unjoined ? '  (not joined)' : ''}\n`);
}

const summary = {};
for (const name of [...new Set(rows.map((r) => r.scenario))]) {
  const mine = rows.filter((r) => r.scenario === name);
  const outside = mine.map((r) => r.outside).filter((v) => v !== null);
  summary[name] = {
    calls: mine.length,
    unjoined: mine.filter((r) => r.unjoined).length,
    outsideOver200: outside.filter((v) => v > 200).length,
    outsideMax: Math.max(...outside),
    worstHop: Object.fromEntries(['pre', 'ready', 'toBr', 'brProc', 'toSw', 'fromSw', 'brOut', 'toMcp', 'post'].map((c) => [c, Math.max(...mine.map((r) => r[c] ?? 0))])),
  };
}
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), runs: RUNS, thinkMs: THINK_MS, idleS: IDLE_S, summary, rows }, null, 2));
process.stdout.write(`[trace-hops] wrote ${OUT}\n`);
process.exit(0);
