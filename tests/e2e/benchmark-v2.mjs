#!/usr/bin/env node
/**
 * Benchmark v2: BrowserZap on its own, task by task, with per-phase timings (perf wave 1, B1/T1).
 *
 *   npm run build && node tests/e2e/benchmark-v2.mjs            (writes artifacts/bench-v2.json)
 *   BENCH_RUNS=10 BENCH_LABEL=wave1 BENCH_OUT=path.json node tests/e2e/benchmark-v2.mjs
 *
 * v1 (benchmark.mjs) compares BrowserZap with Playwright MCP and Chrome DevTools MCP on five simple tasks. v2 asks a
 * different question: where does a BrowserZap call spend its time on pages that are hard for the waiting rules — a
 * click with no `expect`, an SPA click that fetches and lazy-loads, a noisy page, 5 000 controls, a visible tab, a
 * form, a busy main thread, slow subresources, and ending the task. v1 stays unchanged (docs/BENCHMARKS.md).
 *
 * Fixed inputs: local fixtures under fixtures/site/bench2/, the production build (extension/), headless unless
 * BENCH_HEADED=1, BENCH_RUNS timed runs per task after one warm-up. Every outcome is read from the page, never from the
 * tool's reply. Each sample records the wall time of the whole task, every call's time, `evidence.timings` when the
 * build reports it (perf wave 1 builds do; older ones do not), the engine round trips, and the MCP calls an agent needs
 * (the calls made, plus one when the outcome was not there yet when the call returned).
 *
 * A task that the build under test does not support (form_fill, browser_close_tab { all }, waitUntil) is recorded with
 * its error code and `supported: false`; it is not retried another way.
 */

import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, until, ROOT } from './harness.mjs';

const RUNS = Number(process.env.BENCH_RUNS || 10);
const HEADED = Boolean(process.env.BENCH_HEADED);
if (HEADED) process.env.BROWSERZAP_E2E_HEADED = '1';
const LABEL = process.env.BENCH_LABEL || 'run';
const ONLY = process.env.BENCH_ONLY ? new Set(process.env.BENCH_ONLY.split(',')) : null;
const OUT = process.env.BENCH_OUT || path.join(ROOT, 'artifacts', 'bench-v2.json');
/**
 * Idle time between a task's setup and its timed calls: the seconds an agent spends thinking between two tool calls.
 * Without it every first call would also measure "the page I navigated to a moment ago is still settling". A task that
 * measures reaction to a page event (the late target) sets `think: 0`. This is the harness modelling an agent turn,
 * not a wait in the product.
 */
const THINK_MS = Number(process.env.BENCH_THINK_MS ?? 1000);

const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const base = stack.fixtures.base;
const page = (name) => `${base}/bench2/${name}`;

const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
await until(() => mcp.stderr().includes('session_registered'), { what: 'BrowserZap MCP session' });

/** One MCP call, timed, with what the build reported about its phases. */
async function call(tool, args = {}) {
  const started = performance.now();
  const env = await mcp.call(tool, args, { timeoutMs: 90_000 });
  const ms = performance.now() - started;
  const timings = env.evidence?.timings ?? null;
  return {
    tool,
    ms: Math.round(ms),
    endedAt: Date.now(),
    ok: env.ok === true,
    code: env.error?.code ?? null,
    bytes: Buffer.byteLength(JSON.stringify(env._content)),
    timings,
    engineCalls: typeof timings?.engineCalls === 'number' ? timings.engineCalls : null,
    flags: pick(env.evidence, ['navigated', 'domChanged', 'noObservableChange', 'targetStateChanged', 'requestsStarted',
      'waitedForSettleMs', 'waitedForTargetMs', 'clickVia', 'typing', 'broughtToFront', 'loadState']),
    changes: env.evidence?.changes ? { added: env.evidence.changes.added?.length ?? 0, removed: env.evidence.changes.removed?.length ?? 0 } : null,
    payload: tool === 'browser_close_tab' ? pick(env, ['finished', 'closed', 'kept']) : undefined,
    fieldMs: Array.isArray(env.evidence?.fields) ? env.evidence.fields.map((f) => f.ms) : undefined,
    summary: env.ok ? undefined : String(env.summary ?? env.error?.message ?? '').slice(0, 200),
  };
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return Object.keys(out).length ? out : null;
}

const evalIn = (fragment, expr) => stack.pageEval(fragment, expr);
const go = async (name) => {
  const r = await call('browser_navigate', { url: page(name) });
  if (!r.ok) throw new Error(`setup navigate ${name}: ${r.code} ${r.summary}`);
  return r;
};
const unsupported = (c) => !c.ok && ['INVALID_ARGUMENT', 'UNKNOWN_TOOL', 'UNSUPPORTED'].includes(c.code);

// ─── Tasks ───────────────────────────────────────────────────────────────────
// setup (untimed) → run (timed: returns the calls) → check (untimed: { ok, extraAgentCalls, ...measured }).

const TASKS = [
  {
    id: 'a_click_no_expect', label: '(a) click a plain button, no expect',
    setup: async () => { await go('click.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Add item' } })],
    check: async () => ({ ok: (await evalIn('bench2/click.html', `document.querySelectorAll('#items li').length`)) === 1 }),
  },
  {
    id: 'b_spa_fetch_lazy', label: '(b) SPA click: fetch (400 ms) + lazy script (300 ms), URL unchanged',
    setup: async () => { await go('spa.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Load details' } })],
    check: async (calls) => {
      const read = async () => JSON.parse(await evalIn('bench2/spa.html', `JSON.stringify({ ready: !!document.getElementById('details'), clickAt: window.__bench2ClickAt ?? null, renderedAt: window.__bench2RenderedAt ?? null })`));
      const s = await read();
      // The agent needs one more call (wait_for_state / page_inspect) when the panel was not there when the click returned.
      const ok = s.ready || await until(() => evalIn('bench2/spa.html', `!!document.getElementById('details')`), { timeout: 8000, what: 'details' }).then(() => true, () => false);
      const later = s.ready ? s : await read();
      return {
        ok,
        readyAtReturn: s.ready,
        extraAgentCalls: s.ready ? 0 : 1,
        clickToRenderMs: later.renderedAt && later.clickAt ? later.renderedAt - later.clickAt : null,
        // Negative: the click returned before the panel was drawn.
        returnedAfterRenderMs: later.renderedAt ? calls[0].endedAt - later.renderedAt : null,
      };
    },
  },
  {
    id: 'c_noisy_click', label: '(c) noisy page: click "Toggle filters" (XHR 300 ms, beacon 1 s, style ticker 100 ms)',
    setup: async () => { await go('noisy.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Toggle filters' } })],
    check: async () => ({ ok: (await evalIn('bench2/noisy.html', `document.getElementById('filters').hidden === false`)) }),
  },
  {
    id: 'c_noisy_fill', label: '(c) noisy page: fill "Search orders"',
    setup: async () => { await go('noisy.html'); },
    run: async () => [await call('field_fill', { target: { label: 'Search orders' }, value: 'blue mug' })],
    check: async () => ({ ok: (await evalIn('bench2/noisy.html', `document.getElementById('search').value === 'blue mug'`)) }),
  },
  {
    id: 'd_large_inspect', label: '(d) 5 000 controls: page_inspect',
    setup: async () => { await go('large.html'); },
    run: async () => [await call('page_inspect', {})],
    check: async (calls) => ({ ok: calls[0].ok, bytes: calls[0].bytes }),
  },
  {
    // V3: navigate and inspect together, so time moved from navigate into inspect (REVIEW-2) is counted once.
    id: 'd_large_nav_inspect', label: '(d) 5 000 controls: browser_navigate + page_inspect',
    setup: async () => { await go('click.html'); },
    run: async () => [await call('browser_navigate', { url: page('large.html') }), await call('page_inspect', {})],
    check: async (calls) => ({ ok: calls.every((c) => c.ok), bytes: calls[1].bytes }),
  },
  {
    // Perf wave 2 (C4): a COLD inspect. The page is loaded by the page itself (location.href, no BrowserZap call), so the
    // extension has not seen it: no engine in it yet and no earlier walk. The two tasks above load it with browser_navigate
    // first, which may already have touched it.
    id: 'd_large_cold_inspect', label: '(d) 5 000 controls: page_inspect as the first call on a page loaded without BrowserZap (cold)',
    setup: async () => {
      await go('click.html');
      await evalIn('bench2/click.html', `location.href = ${JSON.stringify(page('large.html'))}`).catch(() => {});
      await until(() => evalIn('bench2/large.html', `document.readyState === 'complete' && document.querySelectorAll('#rows button').length === 2500 && !!document.querySelector('#late button')`).catch(() => false),
        { timeout: 20_000, what: 'the large page loaded' });
    },
    run: async () => [await call('page_inspect', {})],
    check: async (calls) => ({ ok: calls[0].ok, bytes: calls[0].bytes }),
  },
  {
    id: 'd_large_late_click', label: '(d) 5 000 controls: click "Show summary", inserted 800 ms after load',
    think: 0,
    setup: async () => { await go('large.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Show summary' } })],
    check: async (calls) => {
      const at = await evalIn('bench2/large.html', `document.body.getAttribute('data-inserted-at')`);
      return {
        ok: (await evalIn('bench2/large.html', `document.getElementById('log').textContent`)) === 'summary shown',
        insertedToDoneMs: at ? calls[0].endedAt - Date.parse(at) : null,
      };
    },
  },
  {
    id: 'd_large_deep_click', label: '(d) 5 000 controls: click "Edit row 2345" (exists at load)',
    setup: async () => { await go('large.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Edit row 2345' } })],
    check: async () => ({ ok: (await evalIn('bench2/large.html', `document.getElementById('log').textContent`)) === 'edited 2345' }),
  },
  {
    id: 'e_visible_click', label: '(e) visible tab: click "Add item" (cursor glide path)',
    setup: async () => { await go('click.html'); await stack.activate('bench2/click.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Add item' } })],
    check: async () => ({
      ok: (await evalIn('bench2/click.html', `document.querySelectorAll('#items li').length`)) === 1,
      front: await stack.tabActive('bench2/click.html'),
    }),
    teardown: async () => { await stack.background('bench2/click.html').catch(() => {}); },
  },
  {
    id: 'f_form_field_fill_x5', label: '(f) form of 5 fields: 5 field_fill calls',
    setup: async () => { await go('form5.html'); },
    run: async () => {
      const out = [];
      for (const [label, value] of FORM) out.push(await call('field_fill', { target: { label }, value }));
      return out;
    },
    check: async () => ({ ok: await formFilled() }),
  },
  {
    id: 'f_form_fill', label: '(f) form of 5 fields: one form_fill call',
    setup: async () => { await go('form5.html'); },
    run: async () => [await call('form_fill', { fields: FORM.map(([label, value]) => ({ target: { label }, value })) })],
    check: async (calls) => ({ ok: await formFilled(), supported: !unsupported(calls[0]) }),
  },
  {
    id: 'g_busy_click', label: '(g) busy main thread (180 ms task every 200 ms): click',
    setup: async () => { await go('busy.html'); },
    run: async () => [await call('element_click', { target: { role: 'button', name: 'Mark as read' } })],
    check: async () => ({ ok: (await evalIn('bench2/busy.html', `document.getElementById('state').textContent`)) === 'read' }),
  },
  {
    id: 'g_busy_screenshot', label: '(g) busy main thread: screenshot (background tab)',
    setup: async () => { await go('busy.html'); },
    run: async () => [await call('screenshot_capture', {})],
    check: async (calls) => ({ ok: calls[0].ok, front: await stack.tabActive('bench2/busy.html') }),
  },
  {
    id: 'h_navigate_slow_load', label: '(h) navigate: DOMContentLoaded at once, load after 3 s',
    setup: async () => { await go('click.html'); },
    run: async () => [await call('browser_navigate', { url: page('slowload.html') })],
    check: async () => {
      const s = JSON.parse(await evalIn('bench2/slowload.html', `JSON.stringify({ dcl: window.__dcl ?? null, load: window.__load ?? null, ready: document.readyState })`));
      return { ok: s.dcl !== null, loadedAtReturn: s.load !== null, readyStateAfter: s.ready };
    },
  },
  {
    id: 'h_navigate_wait_load', label: '(h) navigate with waitUntil: "load"',
    setup: async () => { await go('click.html'); },
    run: async () => [await call('browser_navigate', { url: page('slowload.html'), waitUntil: 'load' })],
    check: async (calls) => {
      if (unsupported(calls[0])) return { ok: false, supported: false };
      const load = await evalIn('bench2/slowload.html', `window.__load ?? null`);
      return { ok: load !== null, supported: true };
    },
  },
  {
    id: 'i_close_all', label: '(i) browser_close_tab { all: true } with a helper open, then the next call',
    setup: async () => {
      await go('click.html');
      const helper = await call('browser_new_tab', { url: page('helper.html') });
      if (!helper.ok) throw new Error(`setup new_tab: ${helper.code}`);
    },
    run: async () => [await call('browser_close_tab', { all: true })],
    check: async (calls) => {
      if (unsupported(calls[0])) return { ok: false, supported: false };
      const groupsBefore = await bench2Groups();
      const left = await until(async () => (await bench2Tabs()) === 0, { timeout: 5000, what: 'bench2 tabs closed' }).then(() => 0, () => -1);
      const next = await call('browser_navigate', { url: page('click.html') });
      const groupsAfter = await bench2Groups();
      return {
        ok: left === 0 && calls[0].ok && next.ok && next.code !== 'PROFILE_REQUIRED',
        supported: true,
        tabsLeftAfterClose: left === 0 ? 0 : await bench2Tabs(),
        nextCallMs: next.ms,
        nextCallOk: next.ok,
        freshGroup: groupsAfter.length > 0 && !groupsAfter.some((g) => groupsBefore.includes(g)),
      };
    },
  },
];

const FORM = [['First name', 'Robin'], ['Last name', 'Bench'], ['City', 'Lisbon'], ['Company', 'Fixture Ltd'], ['Notes', 'Five fields, one turn.']];
async function formFilled() {
  return evalIn('bench2/form5.html', `['first','last','city','company','notes'].map((id) => document.getElementById(id).value).join('|') === ${JSON.stringify(FORM.map(([, v]) => v).join('|'))}`);
}
const bench2Tabs = () => stack.panelEval(`chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes('/bench2/')).length)`);
const bench2Groups = () => stack.panelEval(`chrome.tabs.query({}).then((ts) => [...new Set(ts.filter((t) => (t.url || t.pendingUrl || '').includes('/bench2/') && t.groupId !== -1).map((t) => t.groupId))])`);

// ─── Runner ──────────────────────────────────────────────────────────────────

function quantile(xs, q) {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!s.length) return null;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(s[lo] + (s[hi] - s[lo]) * (pos - lo));
}

function summarise(samples) {
  const ok = samples.filter((s) => s.ok);
  const phases = {};
  for (const s of ok) {
    for (const c of s.calls) {
      if (!c.timings) continue;
      for (const [k, v] of Object.entries(c.timings)) (phases[`${c.tool}.${k}`] ??= []).push(v);
    }
  }
  return {
    ok: `${ok.length}/${samples.length}`,
    medianMs: quantile(ok.map((s) => s.ms), 0.5),
    p90Ms: quantile(ok.map((s) => s.ms), 0.9),
    mcpCalls: quantile(samples.map((s) => s.calls.length), 0.5),
    agentCalls: quantile(samples.map((s) => s.calls.length + (s.extraAgentCalls ?? 0)), 0.5),
    engineCalls: quantile(ok.map((s) => s.engineCalls), 0.5),
    phaseMedians: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, quantile(v, 0.5)])),
    errors: [...new Set(samples.filter((s) => !s.ok).map((s) => s.error ?? s.calls.map((c) => c.code).filter(Boolean).join(',')))].slice(0, 3),
  };
}

const report = {
  benchmark: 'v2', label: LABEL, thinkMs: THINK_MS, date: new Date().toISOString(), runs: RUNS, headed: HEADED, chromium: stack.chromium,
  node: process.version, extensionDir: path.join(ROOT, 'extension'), tasks: {}, summary: {},
};
try {
  // Bind the session's tab once so the first task does not pay for creating it.
  await go('click.html');
  for (const task of TASKS) {
    if (ONLY && !ONLY.has(task.id)) continue;
    const samples = [];
    for (let i = 0; i <= RUNS; i += 1) {
      let calls = [];
      let error = null;
      let measured = {};
      let ms = 0;
      try {
        await task.setup();
        const think = task.think ?? THINK_MS;
        if (think > 0) await new Promise((r) => setTimeout(r, think));
        const started = performance.now();
        calls = await task.run();
        ms = Math.round(performance.now() - started);
        measured = await task.check(calls);
      } catch (err) {
        error = String(err.message ?? err).slice(0, 200);
      }
      if (task.teardown) await task.teardown().catch(() => {});
      if (i === 0) continue; // warm-up
      const engineCalls = calls.some((c) => c.engineCalls !== null) ? calls.reduce((n, c) => n + (c.engineCalls ?? 0), 0) : null;
      samples.push({ ms, ok: !error && measured.ok === true, error, engineCalls, calls, ...measured });
    }
    report.tasks[task.id] = { label: task.label, samples };
    report.summary[task.id] = summarise(samples);
    const s = report.summary[task.id];
    process.stdout.write(`  ${task.id.padEnd(22)} ok ${s.ok.padEnd(6)} median ${String(s.medianMs ?? '-').padStart(6)} ms  p90 ${String(s.p90Ms ?? '-').padStart(6)} ms  agent calls ${s.agentCalls}  engine ${s.engineCalls ?? '-'}${s.errors.length ? `  (${s.errors[0]})` : ''}\n`);
  }
} finally {
  await mcp.stop();
  await stack.stop();
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
process.stdout.write(`[bench-v2] wrote ${OUT}\n`);
process.exit(0);
