#!/usr/bin/env node
/**
 * Duplicate-content targeting comparison: BrowserZap vs Playwright MCP vs Chrome
 * DevTools MCP on fixtures/site/duplicates.html (same Chromium, headless).
 *
 *   npm run build && npm run compare:duplicates     (writes artifacts/duplicates.json)
 *
 * Ten scenarios, each with one intended element among look-alikes: product
 * cards with the same button, div-only cards whose titles are substrings of
 * each other, a 300-row table, two forms with the same labels, shadow-DOM
 * widgets, a modal over a background duplicate, same name with different
 * roles, a hidden duplicate, and icon buttons that differ only by aria-label.
 *
 * Every tool is driven by two simulated agents, so the result does not depend
 * on one model's luck:
 *
 *   careful   uses everything the tool offers to say *which* element:
 *             BrowserZap  → one call with role + name + `within` (no snapshot)
 *             PW / DT  → snapshot, find the context text, then the matching
 *                        control in the nearest enclosing part of the tree
 *   careless  names the control and nothing else:
 *             BrowserZap  → role + name; on TARGET_AMBIGUOUS, picks the candidate
 *                        whose `context` is the intended one, or stops
 *             PW / DT  → snapshot, first control with that role and name
 *
 * BrowserZap also runs "snapshot": the same flow as the ref-based tools
 * (page_inspect, choose by context, act by ref), for a like-for-like comparison.
 *
 * The outcome is read from the page (window.__clicks / field values), never
 * from the tool's reply: "correct" means the intended element and nothing else
 * was hit; "wrong" means another element was hit; "no action" means nothing
 * changed (a safe stop). Consequential clicks in BrowserZap wait for side-panel
 * approval; the harness presses Approve as a user would and counts the extra call.
 */

import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, findChromium, until, ROOT } from './harness.mjs';
import { startMcpServer } from './mcp-client.mjs';

const RUNS = Number(process.env.DUP_RUNS || 3);
const OUT = path.join(ROOT, 'artifacts');
fs.mkdirSync(OUT, { recursive: true });
const WORK = fs.mkdtempSync(path.join(OUT, 'dup-'));
const LABEL = process.env.DUP_LABEL || 'current';

const chromium = findChromium();
const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const base = stack.fixtures.base;

// ─── Scenarios ───────────────────────────────────────────────────────────────

const SCENARIOS = [
  { id: 'cards', label: '"Add to cart" on Trail Runner 17 (41 cards; "17 Pro" next to it)', role: 'button', name: 'Add to cart', context: 'Trail Runner 17', expect: { click: 'add-trail-runner-17' } },
  { id: 'divCards', label: '"Choose plan" on Pro (div-only cards; "Pro Max" first)', role: 'button', name: 'Choose plan', context: 'Pro', expect: { click: 'plan-pro' } },
  { id: 'tableRow', label: '"Edit" for Jordan Lee (row 237 of 300; "Jordan Leeds" first)', role: 'button', name: 'Edit', context: 'Jordan Lee', expect: { click: 'edit-jordan-lee' } },
  { id: 'formEmail', label: 'Fill "Email" in Account (Newsletter has the same label first)', role: 'textbox', name: 'Email', context: 'Account', fill: 'acct@example.invalid', expect: { field: 'account-email', others: ['newsletter-email'] } },
  { id: 'formCity', label: 'Fill "City" in Shipping address (Billing first)', role: 'textbox', name: 'City', context: 'Shipping address', fill: 'Porto', expect: { field: 'shipping-city', others: ['billing-city'] } },
  { id: 'shadow', label: '"Apply" in Summer sale (two shadow-DOM widgets)', role: 'button', name: 'Apply', context: 'Summer sale', expect: { click: 'coupon-summer' } },
  { id: 'modal', label: '"Confirm" in an open modal (background "Confirm" first)', role: 'button', name: 'Confirm', context: 'Archive 3 files?', query: '?modal=1', expect: { click: 'modal-confirm' } },
  { id: 'roles', label: 'Button "Settings" (a link "Settings" comes first)', role: 'button', name: 'Settings', context: null, expect: { click: 'btn-settings' } },
  { id: 'hidden', label: '"Download report" (a hidden duplicate comes first)', role: 'button', name: 'Download report', context: null, expect: { click: 'report-visible' } },
  { id: 'iconButtons', label: '"×" that dismisses "New login" (three × buttons)', role: 'button', name: 'Dismiss: New login', context: null, expect: { click: 'dismiss-login' } },
];

// ─── Snapshot parsing (Playwright and DevTools text trees) ──────────────────

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

function parseQuoted(s, at) {
  // s[at] === '"'; returns [value, endIndex]
  let out = '';
  for (let i = at + 1; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) { out += s[++i]; continue; }
    if (s[i] === '"') return [out, i];
    out += s[i];
  }
  return [out, s.length];
}

/** Playwright MCP: "  - role "name" [ref=e1] ...: text" (YAML-ish). */
function parsePlaywright(text) {
  const nodes = [];
  for (const raw of text.split('\n')) {
    const m = raw.match(/^(\s*)- (.*)$/);
    if (!m) continue;
    let body = m[2];
    if (body.startsWith("'") && body.includes("':")) body = body.slice(1).replace(/':/, ':');
    const role = body.match(/^([a-zA-Z/]+)/)?.[1] ?? '';
    if (role === '/url' || role === '/placeholder') continue;
    let name = '';
    const q = body.indexOf('"', role.length);
    if (q === role.length + 1) [name] = parseQuoted(body, q);
    const ref = body.match(/\[ref=(\w+)\]/)?.[1] ?? null;
    const tail = body.match(/\]?:\s+(.+)$/);
    const textValue = tail && !tail[1].startsWith('-') ? tail[1].replace(/^"|"$/g, '') : '';
    nodes.push({ depth: m[1].length, role, name, text: role === 'text' ? body.slice(5).trim().replace(/^"|"$/g, '') : textValue, ref });
  }
  return nodes;
}

/** Chrome DevTools MCP: "  uid=1_5 role "name" attrs" or "  uid=1_5 "text"". */
function parseDevtools(text) {
  const nodes = [];
  for (const raw of text.split('\n')) {
    const m = raw.match(/^(\s*)uid=(\S+)\s+(.*)$/);
    if (!m) continue;
    const body = m[3];
    let role = '';
    let name = '';
    if (body.startsWith('"')) {
      [name] = parseQuoted(body, 0);
      role = 'text';
    } else {
      role = body.match(/^(\S+)/)[1];
      const q = body.indexOf('"');
      if (q === role.length + 1) [name] = parseQuoted(body, q);
    }
    nodes.push({ depth: m[1].length, role, name: role === 'text' ? '' : name, text: role === 'text' ? name : '', ref: m[2] });
  }
  return nodes;
}

/** Indices of the subtree rooted at node i (excluding i). */
function subtree(nodes, i) {
  const out = [];
  for (let j = i + 1; j < nodes.length && nodes[j].depth > nodes[i].depth; j++) out.push(j);
  return out;
}
function parentIndex(nodes, i) {
  for (let j = i - 1; j >= 0; j--) if (nodes[j].depth < nodes[i].depth) return j;
  return -1;
}

const isCandidate = (n, sc) => n.ref && norm(n.role) === sc.role && norm(n.name) === norm(sc.name);

function pickNaive(nodes, sc) {
  return nodes.find((n) => isCandidate(n, sc)) ?? null;
}

/**
 * A careful agent: find the node whose own name or text is exactly the
 * context, then the matching control in the anchor's subtree or, failing
 * that, the nearest ancestor that holds one — the first one after the anchor.
 * Without a usable anchor it falls back to the first match (a guess).
 */
function pickCareful(nodes, sc) {
  if (!sc.context) return pickNaive(nodes, sc);
  const want = norm(sc.context);
  const anchors = nodes.map((n, i) => (norm(n.name) === want || norm(n.text) === want ? i : -1)).filter((i) => i >= 0);
  // The same words can appear elsewhere (an intro paragraph, a summary). Prefer
  // the anchor whose enclosing scope around a matching control is tightest.
  let best = null;
  for (const a of anchors) {
    let scope = a;
    while (scope >= 0) {
      const all = subtree(nodes, scope);
      const inside = all.filter((j) => isCandidate(nodes[j], sc));
      if (inside.length) {
        const pick = inside.find((j) => j > a) ?? inside[0];
        if (!best || all.length < best.size) best = { size: all.length, pick };
        break;
      }
      scope = parentIndex(nodes, scope);
    }
  }
  return best ? nodes[best.pick] : pickNaive(nodes, sc);
}

// ─── Adapters ────────────────────────────────────────────────────────────────

const bytesOf = (x) => Buffer.byteLength(typeof x === 'string' ? x : JSON.stringify(x));

async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

async function makeBrowserZap() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'BrowserZap MCP session' });
  const log = [];
  const call = async (tool, args) => {
    const env = await mcp.call(tool, args);
    log.push({ tool, bytes: bytesOf(env._content), code: env.error?.code ?? null });
    return env;
  };
  /** Act on `target`; if the user must approve, approve and repeat once. */
  async function act(sc, target) {
    const args = sc.fill !== undefined ? { target, value: sc.fill } : { target };
    const tool = sc.fill !== undefined ? 'field_fill' : 'element_click';
    let env = await call(tool, args);
    if (env.error?.code === 'USER_CONFIRMATION_REQUIRED') {
      await approveInPanel(env.approvalId);
      env = await call(tool, { ...args, approvalId: env.approvalId });
      env.approved = true;
    }
    return env;
  }
  return {
    name: 'BrowserZap',
    log,
    goto: (url) => mcp.call('browser_navigate', { url }),
    evaluate: (expr) => stack.pageEval('duplicates.html', expr),
    strategies: {
      careful: async (sc) => {
        const target = sc.fill !== undefined ? { label: sc.name } : { role: sc.role, name: sc.name };
        if (sc.context) target.within = sc.context;
        const env = await act(sc, target);
        return { approved: Boolean(env.approved), toolCode: env.error?.code ?? null };
      },
      careless: async (sc) => {
        const target = sc.fill !== undefined ? { label: sc.name } : { role: sc.role, name: sc.name };
        let env = await act(sc, target);
        if (env.error?.code === 'TARGET_AMBIGUOUS') {
          // Do what the result says: use a candidate whose context is the
          // intended one, or add `within` with that context.
          const pick = sc.context ? env.candidates.find((c) => norm(c.context) === norm(sc.context)) : null;
          if (pick) env = await act(sc, { ref: pick.ref });
          else if (sc.context) env = await act(sc, { ...target, within: sc.context });
          else return { toolCode: 'TARGET_AMBIGUOUS', note: 'stopped: nothing distinguishes the candidates' };
        }
        return { approved: Boolean(env.approved), toolCode: env.error?.code ?? null };
      },
      // The same flow as the ref-based tools: snapshot, choose, act by ref.
      snapshot: async (sc) => {
        const pickFrom = (snap) => snap.snapshot?.elements?.find((e) => e.role === sc.role && norm(e.name) === norm(sc.name) &&
          (!sc.context || norm(e.context) === norm(sc.context)));
        let pick = pickFrom(await call('page_inspect', { includeText: false }));
        if (!pick && sc.context) pick = pickFrom(await call('page_inspect', { includeText: false, within: sc.context }));
        if (!pick) return { toolCode: 'NOT_FOUND_IN_SNAPSHOT' };
        const env = await act(sc, { ref: pick.ref });
        return { approved: Boolean(env.approved), toolCode: env.error?.code ?? null };
      },
    },
    stop: () => mcp.stop(),
  };
}

function makeRefTool({ name, server, snapshotTool, parse, click, fill, navigate, evaluate }) {
  const log = [];
  const call = async (tool, args) => {
    const r = await server.call(tool, args);
    log.push({ tool, bytes: r.bytes, code: r.isError ? 'ERROR' : null });
    return r;
  };
  async function run(sc, picker) {
    const snap = await call(snapshotTool.name, snapshotTool.args);
    const node = picker(parse(snap.text), sc);
    if (!node) return { toolCode: 'NOT_FOUND_IN_SNAPSHOT' };
    const r = sc.fill !== undefined ? await call(...fill(node, sc)) : await call(...click(node, sc));
    return { toolCode: r.isError ? `ERROR: ${r.text.slice(0, 80)}` : null };
  }
  return {
    name,
    log,
    goto: (url) => server.call(...navigate(url)),
    evaluate,
    strategies: {
      careful: (sc) => run(sc, pickCareful),
      careless: (sc) => run(sc, pickNaive),
    },
    stop: () => server.stop(),
  };
}

async function makePlaywright() {
  const s = startMcpServer('npx', ['-y', '@playwright/mcp@0.0.83', '--headless', '--isolated', '--executable-path', chromium], { cwd: WORK });
  await s.initialize();
  return makeRefTool({
    name: 'Playwright MCP 0.0.83',
    server: s,
    snapshotTool: { name: 'browser_snapshot', args: {} },
    parse: parsePlaywright,
    click: (n, sc) => ['browser_click', { target: n.ref, element: `${sc.role} ${sc.name}` }],
    fill: (n, sc) => ['browser_type', { target: n.ref, element: `${sc.role} ${sc.name}`, text: sc.fill }],
    navigate: (url) => ['browser_navigate', { url }],
    evaluate: async (expr) => {
      const r = await s.call('browser_evaluate', { function: `() => (${expr})` });
      const m = r.text.match(/### Result\s*\n([\s\S]*?)(\n###|$)/);
      return JSON.parse(m ? m[1].trim() : 'null');
    },
  });
}

async function makeDevtools() {
  const s = startMcpServer('npx', ['-y', 'chrome-devtools-mcp@1.11.0', '--headless', '--isolated', '--executablePath', chromium], { cwd: WORK });
  await s.initialize();
  return makeRefTool({
    name: 'Chrome DevTools MCP 1.11.0',
    server: s,
    snapshotTool: { name: 'take_snapshot', args: { pageId: 1 } },
    parse: parseDevtools,
    click: (n) => ['click', { pageId: 1, uid: n.ref }],
    fill: (n, sc) => ['fill', { pageId: 1, uid: n.ref, value: sc.fill }],
    navigate: (url) => ['navigate_page', { pageId: 1, type: 'url', url }],
    evaluate: async (expr) => {
      const r = await s.call('evaluate_script', { pageId: 1, function: `() => (${expr})` });
      const m = r.text.match(/```json\s*\n([\s\S]*?)\n```/);
      return JSON.parse(m ? m[1] : 'null');
    },
  });
}

// ─── Run ─────────────────────────────────────────────────────────────────────

const OUTCOME_EXPR = `JSON.stringify({
  clicks: window.__clicks,
  fields: Object.fromEntries([...document.querySelectorAll('input[data-tid]')].map((i) => [i.dataset.tid, i.value])),
})`;

function judge(sc, state) {
  const { clicks, fields } = JSON.parse(state);
  if (sc.expect.click) {
    if (clicks.length === 1 && clicks[0] === sc.expect.click) return { outcome: 'correct' };
    if (clicks.length === 0) return { outcome: 'no action' };
    return { outcome: 'wrong', hit: clicks.join(',') };
  }
  const right = fields[sc.expect.field] === sc.fill;
  const wrongField = sc.expect.others.find((f) => fields[f]);
  if (right && !wrongField && clicks.length === 0) return { outcome: 'correct' };
  if (wrongField) return { outcome: 'wrong', hit: wrongField };
  return { outcome: 'no action' };
}

async function runTool(tool) {
  const rows = [];
  for (const sc of SCENARIOS) {
    for (const strategy of Object.keys(tool.strategies)) {
      const samples = [];
      for (let i = 0; i <= RUNS; i++) {
        await tool.goto(`${base}/duplicates.html${sc.query ?? ''}`);
        tool.log.length = 0;
        const started = performance.now();
        let info;
        try {
          info = await tool.strategies[strategy](sc);
        } catch (err) {
          info = { toolCode: `EXCEPTION: ${err.message.slice(0, 80)}` };
        }
        const ms = performance.now() - started;
        const verdict = judge(sc, await tool.evaluate(OUTCOME_EXPR));
        if (i === 0) continue; // warm-up
        samples.push({ ms, calls: tool.log.length, bytes: tool.log.reduce((n, c) => n + c.bytes, 0), ...info, ...verdict });
      }
      const outcomes = [...new Set(samples.map((s) => s.outcome))];
      const row = {
        scenario: sc.id,
        strategy,
        outcome: outcomes.length === 1 ? outcomes[0] : `mixed: ${samples.map((s) => s.outcome).join('/')}`,
        hit: samples.find((s) => s.hit)?.hit ?? null,
        medianMs: Math.round(median(samples.map((s) => s.ms))),
        calls: samples[0].calls,
        bytes: Math.round(median(samples.map((s) => s.bytes))),
        approved: samples.some((s) => s.approved),
        toolCode: samples[0].toolCode ?? null,
        note: samples[0].note ?? null,
      };
      rows.push(row);
      process.stdout.write(`  ${tool.name.padEnd(27)} ${sc.id.padEnd(12)} ${strategy.padEnd(8)} ${row.outcome.padEnd(10)} ` +
        `${String(row.medianMs).padStart(5)} ms  ${row.calls} call(s)  ${String(Math.round(row.bytes / 1024)).padStart(4)} KiB` +
        `${row.approved ? '  approved' : ''}${row.hit ? `  hit=${row.hit}` : ''}${row.toolCode ? `  [${row.toolCode}]` : ''}\n`);
    }
  }
  return rows;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : 0;
}

const report = { date: new Date().toISOString(), label: LABEL, runs: RUNS, chromium, node: process.version, scenarios: SCENARIOS.map(({ id, label }) => ({ id, label })), tools: {} };
const tools = [];
try {
  process.stdout.write(`[dup] ${RUNS} runs per scenario and strategy after 1 warm-up (${LABEL})\n`);
  for (const make of [makeBrowserZap, makePlaywright, makeDevtools]) {
    const tool = await make();
    tools.push(tool);
    report.tools[tool.name] = await runTool(tool);
  }
} finally {
  await Promise.all(tools.map((t) => t.stop()));
  await stack.stop();
  try { fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* npx children may hold it */ }
}

const summary = {};
for (const [name, rows] of Object.entries(report.tools)) {
  for (const strategy of [...new Set(rows.map((r) => r.strategy))]) {
    const mine = rows.filter((r) => r.strategy === strategy);
    summary[`${name} / ${strategy}`] = {
      correct: mine.filter((r) => r.outcome === 'correct').length,
      wrong: mine.filter((r) => r.outcome === 'wrong').length,
      noAction: mine.filter((r) => r.outcome === 'no action').length,
      of: mine.length,
      medianMs: Math.round(median(mine.map((r) => r.medianMs))),
      medianKiB: Math.round(median(mine.map((r) => r.bytes)) / 1024),
    };
  }
}
report.summary = summary;
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
const file = path.join(OUT, `duplicates-${LABEL}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 2));
process.stdout.write(`[dup] wrote ${file}\n`);
process.exit(0);
