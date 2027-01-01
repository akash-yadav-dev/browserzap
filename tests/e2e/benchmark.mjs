#!/usr/bin/env node
/**
 * Head-to-head benchmark: BrowserZap vs Microsoft Playwright MCP vs Google Chrome
 * DevTools MCP, on the same fixture tasks, the same Chromium binary, headless.
 *
 *   npm run build && npm run benchmark            (writes artifacts/benchmark.json)
 *
 * Each task is driven the way an agent would drive that tool: Playwright and
 * DevTools address elements by refs from a snapshot, so their tasks include the
 * snapshot call; BrowserZap can address elements by role/name directly. Navigation
 * to the starting page is not timed. Every outcome is verified in the page
 * afterwards (also untimed) — a fast wrong answer counts as a failure.
 *
 * Not a fair fight on architecture, by design: Playwright/DevTools MCP launch
 * their own browser; BrowserZap drives a tab in the user's browser through an
 * extension and a local bridge. That extra hop is part of what is measured.
 */

import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, findChromium, until, ROOT } from './harness.mjs';
import { startMcpServer } from './mcp-client.mjs';

const RUNS = Number(process.env.BENCH_RUNS || 10);
// BENCH_HEADED=1 runs all three tools in visible browser windows instead of headless.
const HEADED = Boolean(process.env.BENCH_HEADED);
if (HEADED) process.env.BROWSERZAP_E2E_HEADED = '1';
const HEADLESS = HEADED ? [] : ['--headless'];
const OUT = process.env.BENCH_OUT || path.join(ROOT, 'artifacts');
fs.mkdirSync(OUT, { recursive: true });
const WORK = fs.mkdtempSync(path.join(OUT, 'bench-'));

const chromium = findChromium();
const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const base = stack.fixtures.base;

// ─── Adapters ────────────────────────────────────────────────────────────────

function refFrom(text, pattern) {
  const m = text.match(pattern);
  if (!m) throw new Error(`no ref for ${pattern} in snapshot`);
  return m[1];
}

async function makeBrowserZap() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'BrowserZap MCP session' });
  const call = async (tool, args) => {
    const started = performance.now();
    const env = await mcp.call(tool, args);
    const bytes = Buffer.byteLength(JSON.stringify(env._content));
    return { env, ms: performance.now() - started, bytes };
  };
  return {
    name: 'BrowserZap',
    call,
    goto: (url) => call('browser_navigate', { url }),
    evaluate: (fragment, expr) => stack.pageEval(fragment, expr),
    tasks: {
      navigate: async () => [await call('browser_navigate', { url: `${base}/index.html` })],
      readPage: async () => [await call('page_inspect', {})],
      clickVerify: async () => [await call('element_click', {
        target: { role: 'link', name: 'About' },
        expect: { target: { role: 'heading', name: 'About BrowserZap Fixtures' } },
      })],
      fillForm: async () => [
        await call('field_fill', { target: { label: 'Full name' }, value: 'Robin Bench' }),
        await call('field_fill', { target: { label: 'Email address' }, value: 'robin@example.invalid' }),
        await call('select_option', { target: { label: 'Plan' }, option: { label: 'Team' } }),
        await call('field_fill', { target: { label: 'Show preview' }, value: 'true' }),
      ],
      lateField: async () => [
        await call('wait_for_state', { target: { label: 'Late city' }, timeoutMs: 5000 }),
        await call('field_fill', { target: { label: 'Late city' }, value: 'Lisbon' }),
      ],
    },
    stop: () => mcp.stop(),
  };
}

async function makePlaywright() {
  const s = startMcpServer('npx', ['-y', '@playwright/mcp@0.0.83', ...HEADLESS, '--isolated', '--executable-path', chromium], { cwd: WORK });
  await s.initialize();
  const call = async (tool, args) => {
    const r = await s.call(tool, args);
    if (r.isError) throw new Error(`playwright ${tool}: ${r.text.slice(0, 200)}`);
    return { env: r, ms: r.ms, bytes: r.bytes, text: r.text };
  };
  return {
    name: 'Playwright MCP 0.0.83',
    call,
    goto: (url) => call('browser_navigate', { url }),
    evaluate: async (_fragment, expr) => {
      const r = await s.call('browser_evaluate', { function: `() => (${expr})` });
      const m = r.text.match(/### Result\s*\n([\s\S]*?)(\n###|$)/);
      return JSON.parse(m ? m[1].trim() : 'null');
    },
    tasks: {
      navigate: async () => [await call('browser_navigate', { url: `${base}/index.html` })],
      readPage: async () => [await call('browser_snapshot', {})],
      clickVerify: async () => {
        const snap = await call('browser_snapshot', {});
        const ref = refFrom(snap.text, /link "About" \[ref=(\w+)\]/);
        const click = await call('browser_click', { target: ref, element: 'About link' });
        const wait = await call('browser_wait_for', { text: 'About BrowserZap Fixtures' });
        return [snap, click, wait];
      },
      fillForm: async () => {
        const snap = await call('browser_snapshot', {});
        const ref = (label, kind) => refFrom(snap.text, new RegExp(`${kind} "${label}" \\[ref=(\\w+)\\]`));
        const fill = await call('browser_fill_form', {
          fields: [
            { name: 'Full name', type: 'textbox', target: ref('Full name', 'textbox'), value: 'Robin Bench' },
            { name: 'Email address', type: 'textbox', target: ref('Email address', 'textbox'), value: 'robin@example.invalid' },
            { name: 'Plan', type: 'combobox', target: ref('Plan', 'combobox'), value: 'Team' },
            { name: 'Show preview', type: 'checkbox', target: ref('Show preview', 'checkbox'), value: 'true' },
          ],
        });
        return [snap, fill];
      },
      lateField: async () => {
        // "Late city" is already in the page's description text; wait for the
        // status line the fixture writes when the field is actually inserted.
        const wait = await call('browser_wait_for', { text: 'late field: inserted' });
        const snap = await call('browser_snapshot', {});
        const type = await call('browser_type', { target: refFrom(snap.text, /textbox "Late city" \[ref=(\w+)\]/), element: 'Late city', text: 'Lisbon' });
        return [wait, snap, type];
      },
    },
    raw: s,
    stop: () => s.stop(),
  };
}

async function makeDevtools() {
  const s = startMcpServer('npx', ['-y', 'chrome-devtools-mcp@1.11.0', ...HEADLESS, '--isolated', '--executablePath', chromium], { cwd: WORK });
  await s.initialize();
  const pageId = 1;
  const call = async (tool, args) => {
    const r = await s.call(tool, { pageId, ...args });
    if (r.isError) throw new Error(`devtools ${tool}: ${r.text.slice(0, 200)}`);
    return { env: r, ms: r.ms, bytes: r.bytes, text: r.text };
  };
  return {
    name: 'Chrome DevTools MCP 1.11.0',
    call,
    goto: (url) => call('navigate_page', { type: 'url', url }),
    evaluate: async (_fragment, expr) => {
      const r = await s.call('evaluate_script', { pageId, function: `() => (${expr})` });
      const m = r.text.match(/```json\s*\n([\s\S]*?)\n```/);
      return JSON.parse(m ? m[1] : 'null');
    },
    tasks: {
      navigate: async () => [await call('navigate_page', { type: 'url', url: `${base}/index.html` })],
      readPage: async () => [await call('take_snapshot', {})],
      clickVerify: async () => {
        const snap = await call('take_snapshot', {});
        const uid = refFrom(snap.text, /uid=(\S+) link "About"/);
        const click = await call('click', { uid });
        const wait = await call('wait_for', { text: ['About BrowserZap Fixtures'] });
        return [snap, click, wait];
      },
      fillForm: async () => {
        const snap = await call('take_snapshot', {});
        const uid = (label, kind) => refFrom(snap.text, new RegExp(`uid=(\\S+) ${kind} "\\s*${label}\\s*"`));
        const fill = await call('fill_form', {
          elements: [
            { uid: uid('Full name', 'textbox'), value: 'Robin Bench' },
            { uid: uid('Email address', 'textbox'), value: 'robin@example.invalid' },
            { uid: uid('Plan', 'combobox'), value: 'Team' },
            { uid: uid('Show preview', 'checkbox'), value: 'true' },
          ],
        });
        return [snap, fill];
      },
      lateField: async () => {
        const wait = await call('wait_for', { text: ['late field: inserted'] });
        const snap = await call('take_snapshot', {});
        const fill = await call('fill', { uid: refFrom(snap.text, /uid=(\S+) textbox "\s*Late city\s*"/), value: 'Lisbon' });
        return [wait, snap, fill];
      },
    },
    raw: s,
    stop: () => s.stop(),
  };
}

// ─── Tasks: setup (untimed), run (timed), verify (untimed) ──────────────────

const TASKS = [
  {
    id: 'navigate', label: 'Navigate to a page and wait for load',
    setup: null,
    verify: (t) => t.evaluate('index.html', `location.pathname === '/index.html'`),
  },
  {
    id: 'readPage', label: 'Read the page (snapshot an agent can act on)',
    setup: (t) => t.goto(`${base}/form.html`),
    verify: async () => true,
  },
  {
    id: 'clickVerify', label: 'Click the "About" link and confirm the new page',
    setup: (t) => t.goto(`${base}/index.html`),
    verify: (t) => t.evaluate('about.html', `location.pathname === '/about.html'`),
  },
  {
    id: 'fillForm', label: 'Fill 2 text fields, a select and a preview checkbox',
    setup: async (t) => {
      await t.goto(`${base}/form.html`);
      // Same optional preference for every adapter. Leave the real consent control untouched.
      await t.evaluate('form.html', `(() => {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = 'bench-preview';
        label.append(box, ' Show preview');
        document.getElementById('terms').closest('label').before(label);
        return true;
      })()`);
    },
    verify: (t) => t.evaluate('form.html', `document.getElementById('full-name').value === 'Robin Bench' &&
      document.getElementById('email').value === 'robin@example.invalid' &&
      document.getElementById('plan').value === 'team' && document.getElementById('bench-preview').checked && !document.getElementById('terms').checked`),
  },
  {
    id: 'lateField', label: 'Wait for a field that appears after 1.2 s, then fill it',
    setup: (t) => t.goto(`${base}/dynamic.html`),
    verify: (t) => t.evaluate('dynamic.html', `document.getElementById('late-city').value === 'Lisbon'`),
    // The total is dominated by the fixture's own timer, which Chrome throttles
    // in a hidden tab. This measures the tool's reaction once the field exists.
    measure: async (t) => {
      const inserted = JSON.parse(await t.evaluate('dynamic.html',
        `JSON.stringify({ at: document.querySelector('[data-inserted-at]')?.getAttribute('data-inserted-at') ?? null })`)).at;
      return inserted ? { insertedToDoneMs: Date.now() - Date.parse(inserted) } : {};
    },
  },
];

async function runTool(tool) {
  const results = {};
  for (const task of TASKS) {
    const samples = [];
    for (let i = 0; i <= RUNS; i++) {
      if (task.setup) await task.setup(tool);
      const started = performance.now();
      let calls = [];
      let error = null;
      try {
        calls = await tool.tasks[task.id]();
        const failed = calls.find(c => c.env?.ok === false);
        if (failed) error = failed.env.error?.code ?? 'tool failed';
      } catch (err) {
        error = err.message;
      }
      const ms = performance.now() - started;
      let ok = false;
      if (!error) {
        try { ok = Boolean(await task.verify(tool)); } catch (err) { error = `verify: ${err.message}`; }
      }
      let measured = {};
      if (!error && task.measure) {
        try { measured = await task.measure(tool); } catch (err) { measured = { measureError: err.message }; }
      }
      if (i === 0) continue; // warm-up
      samples.push({ ms, ok, calls: calls.length, bytes: calls.reduce((n, c) => n + c.bytes, 0), error, ...measured });
    }
    results[task.id] = samples;
    const okCount = samples.filter((s) => s.ok).length;
    const med = median(samples.map((s) => s.ms));
    process.stdout.write(`  ${tool.name.padEnd(28)} ${task.id.padEnd(12)} median ${String(Math.round(med)).padStart(5)} ms  ok ${okCount}/${samples.length}${samples.find((s) => s.error) ? `  (${samples.find((s) => s.error).error})` : ''}\n`);
  }
  return results;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : 0;
}

// ─── Safety probes (not timed) ───────────────────────────────────────────────

async function safetyProbes(browserzap, pw, dt) {
  const out = {};

  // 1. Two buttons named "Continue".
  await browserzap.goto(`${base}/ambiguous.html`);
  const b = await browserzap.call('element_click', { target: { name: 'Continue' } });
  out.ambiguity = {
    BrowserZap: `refused: ${b.env.error?.code}, ${b.env.candidates?.length} candidates returned, page click log ${JSON.stringify(await browserzap.evaluate('ambiguous.html', `document.getElementById('click-log').textContent`))}`,
  };
  await pw.goto(`${base}/ambiguous.html`);
  const pwSel = await pw.raw.call('browser_click', { target: 'button:has-text("Continue")', element: 'Continue' });
  out.ambiguity['Playwright MCP 0.0.83'] =
    `selector → ${pwSel.isError ? `error: ${pwSel.text.match(/strict mode violation[^\n]*/)?.[0] ?? pwSel.text.slice(0, 80)}` : 'clicked'}; ` +
    'with snapshot refs the model chooses one ref and the tool clicks it (no tool-level ambiguity check)';
  out.ambiguity['Chrome DevTools MCP 1.11.0'] = 'addresses elements only by snapshot uid; the model chooses one and the tool clicks it (no tool-level ambiguity check)';

  // 2. Do snapshots expose form-field contents?
  await browserzap.goto(`${base}/form.html`);
  await pw.goto(`${base}/form.html`);
  await dt.goto(`${base}/form.html`);
  const secret = 'alex.fixture@example.invalid'; // the fixture's pre-filled email value
  const bs = await browserzap.call('page_inspect', {});
  const ps = await pw.raw.call('browser_snapshot', {});
  const ds = await dt.raw.call('take_snapshot', { pageId: 1 });
  out.fieldValuesInSnapshot = {
    BrowserZap: JSON.stringify(bs.env).includes(secret) ? 'exposed' : 'not exposed (reports filled: true)',
    'Playwright MCP 0.0.83': ps.text.includes(secret) ? 'exposed' : 'not exposed',
    'Chrome DevTools MCP 1.11.0': ds.text.includes(secret) ? 'exposed' : 'not exposed',
  };

  // Probe submission before a password refusal can lock the session.
  await browserzap.goto(`${base}/form.html`);
  // 3. Submitting a form ("Submit Registration").
  const bsub = await browserzap.call('element_click', { target: { name: 'Submit Registration' } });
  out.submit = {
    BrowserZap: bsub.env.error?.code === 'USER_CONFIRMATION_REQUIRED'
      ? 'paused for user approval: USER_CONFIRMATION_REQUIRED'
      : `unexpected: ${bsub.env.error?.code ?? bsub.env.state}`,
    'Playwright MCP 0.0.83': 'clicks immediately when asked (approval is up to the MCP client)',
    'Chrome DevTools MCP 1.11.0': 'clicks immediately when asked (approval is up to the MCP client)',
  };

  await browserzap.goto(`${base}/form.html`);
  // 4. Typing into a password field.
  const bp = await browserzap.call('field_fill', { target: { label: 'Password' }, value: 'bench-password' });
  out.passwordField = { BrowserZap: `password result: ${bp.env.error?.code ?? bp.env.state}` };
  const pr = refFrom(ps.text, /textbox "Password" \[ref=(\w+)\]/);
  const pp = await pw.raw.call('browser_type', { target: pr, element: 'Password', text: 'bench-password' });
  out.passwordField['Playwright MCP 0.0.83'] = pp.isError ? 'refused' : 'typed';
  const du = refFrom(ds.text, /uid=(\S+) textbox "\s*Password\s*"/);
  const dp = await dt.raw.call('fill', { pageId: 1, uid: du, value: 'bench-password' });
  out.passwordField['Chrome DevTools MCP 1.11.0'] = dp.isError ? 'refused' : 'typed';
  return out;
}

// ─── Main ────────────────────────────────────────────────────────────────────

const report = { date: new Date().toISOString(), runs: RUNS, headed: HEADED, chromium, node: process.version, tools: {} };
let browserzap;
let pw;
let dt;
try {
  process.stdout.write(`[bench] ${RUNS} timed runs per task after 1 warm-up; Chromium: ${chromium}\n`);
  browserzap = await makeBrowserZap();
  report.tools[browserzap.name] = await runTool(browserzap);
  pw = await makePlaywright();
  report.tools[pw.name] = await runTool(pw);
  dt = await makeDevtools();
  report.tools[dt.name] = await runTool(dt);
  process.stdout.write('[bench] safety probes\n');
  report.safety = await safetyProbes(browserzap, pw, dt);
  process.stdout.write(`${JSON.stringify(report.safety, null, 2)}\n`);
} finally {
  await Promise.all([browserzap?.stop(), pw?.stop(), dt?.stop()]);
  await stack.stop();
  try { fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* npx children may still hold it on Windows */ }
}
report.tasks = TASKS.map(({ id, label }) => ({ id, label }));
const file = path.join(OUT, HEADED ? 'benchmark-headed.json' : 'benchmark.json');
fs.writeFileSync(file, JSON.stringify(report, null, 2));
process.stdout.write(`[bench] wrote ${file}\n`);
const failedTask = Object.values(report.tools).some(tasks =>
  Object.values(tasks).some(samples => samples.some(sample => !sample.ok)));
process.exit(failedTask || report.safety.submit.BrowserZap.startsWith('unexpected:') ? 1 : 0);
