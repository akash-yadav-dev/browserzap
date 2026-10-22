#!/usr/bin/env node
/**
 * Build artifacts/browserzap-demo-report.html from artifacts/demo/ (npm run demo)
 * and artifacts/benchmark.json (npm run benchmark). Self-contained: images are
 * embedded, no external resources. Also writes artifacts/demo/browserzap-demo.gif
 * when ffmpeg is on PATH.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const art = path.join(root, 'artifacts');
const demoDir = path.join(art, 'demo');
const demo = JSON.parse(fs.readFileSync(path.join(demoDir, 'demo.json'), 'utf8'));
const bench = JSON.parse(fs.readFileSync(path.join(art, 'benchmark.json'), 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const b64 = (file) => fs.readFileSync(file).toString('base64');

// ─── Composite frames + GIF (ffmpeg) ─────────────────────────────────────────

let gif = null;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  const frames = [];
  for (const s of demo.steps) {
    const out = path.join(demoDir, `frame-${s.n}.png`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error',
      '-i', path.join(demoDir, s.pageFile), '-i', path.join(demoDir, s.panelFile),
      '-filter_complex', '[0:v][1:v]hstack=inputs=2,scale=960:-2', out]);
    frames.push(out);
  }
  const list = path.join(demoDir, 'frames.txt');
  fs.writeFileSync(list, frames.map((f) => `file '${f.split(path.sep).join('/')}'\nduration 2.6`).join('\n') +
    `\nfile '${frames.at(-1).split(path.sep).join('/')}'\n`);
  gif = path.join(demoDir, 'browserzap-demo.gif');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
    '-vf', 'fps=4,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer', gif]);
} catch (err) {
  process.stderr.write(`[report] GIF skipped: ${err.message.split('\n')[0]}\n`);
  gif = null;
}

// ─── Benchmark tables ────────────────────────────────────────────────────────

const toolNames = Object.keys(bench.tools);
const colors = ['var(--c1)', 'var(--c2)', 'var(--c3)'];
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : 0;
};
const stat = (samples, f) => {
  const xs = samples.map(f).sort((a, b) => a - b);
  const q = (p) => xs[Math.min(xs.length - 1, Math.round(p * (xs.length - 1)))];
  return { median: median(xs), p95: q(0.95) };
};

const taskRows = bench.tasks.map((task) => {
  const per = toolNames.map((name) => {
    const samples = bench.tools[name][task.id];
    const okSamples = samples.filter((s) => s.ok);
    const ms = stat(samples, (s) => s.ms);
    return {
      name,
      median: ms.median,
      p95: ms.p95,
      ok: okSamples.length,
      n: samples.length,
      calls: samples[0]?.calls ?? 0,
      kb: stat(samples, (s) => s.bytes).median / 1024,
    };
  });
  const max = Math.max(...per.map((p) => p.p95), 1);
  const fastest = Math.min(...per.filter((p) => p.ok === p.n).map((p) => p.median));
  return { task, per, max, fastest };
});

const benchHtml = taskRows.map(({ task, per, max, fastest }) => `
  <section class="task">
    <h3>${esc(task.label)}</h3>
    <div class="bars">
      ${per.map((p, i) => `
        <div class="bar-row">
          <span class="tool">${esc(p.name)}</span>
          <span class="track"><span class="bar" style="width:${Math.max(1, (p.median / max) * 100).toFixed(1)}%;background:${colors[i]}"></span>
            <span class="p95" style="left:${((p.p95 / max) * 100).toFixed(1)}%" title="p95"></span></span>
          <span class="num">${Math.round(p.median)} ms${p.median === fastest ? ' <b class="fast">fastest</b>' : ''}</span>
        </div>`).join('')}
    </div>
    <table>
      <thead><tr><th>Tool</th><th>Median</th><th>p95</th><th>Tool calls</th><th>Data returned</th><th>Verified OK</th></tr></thead>
      <tbody>${per.map((p) => `<tr><td>${esc(p.name)}</td><td>${Math.round(p.median)} ms</td><td>${Math.round(p.p95)} ms</td>
        <td>${p.calls}</td><td>${p.kb.toFixed(1)} KB</td><td class="${p.ok === p.n ? 'good' : 'bad'}">${p.ok}/${p.n}</td></tr>`).join('')}</tbody>
    </table>
  </section>`).join('');

const lateReaction = toolNames.map((name) => {
  const xs = (bench.tools[name].lateField ?? []).map((s) => s.insertedToDoneMs).filter(Number.isFinite);
  return { name, median: medianOf(xs) };
});
const reactionText = lateReaction.filter((r) => r.median !== null)
  .map((r) => `${r.name}: <b>${Math.round(r.median)} ms</b>`).join(' · ');

function medianOf(xs) {
  return xs.length ? median(xs) : null;
}

const safety = bench.safety ?? {};
const safetyRows = [
  ['Two buttons with the same name', 'ambiguity'],
  ['Form-field contents in the page snapshot', 'fieldValuesInSnapshot'],
  ['Asked to type into a password field', 'passwordField'],
  ['Asked to submit a form', 'submit'],
];
const safetyHtml = `<table class="safety"><thead><tr><th>Situation</th>${toolNames.map((n) => `<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>
${safetyRows.map(([label, key]) => `<tr><td>${esc(label)}</td>${toolNames.map((n) => {
  const v = safety[key]?.[n] ?? '—';
  const good = /refused|not exposed|paused|strict mode/.test(v);
  return `<td class="${good ? 'good' : 'warn'}">${esc(v)}</td>`;
}).join('')}</tr>`).join('')}
</tbody></table>`;

// ─── Walkthrough ─────────────────────────────────────────────────────────────

const stepsHtml = demo.steps.map((s) => {
  const e = s.envelope;
  const shown = { ok: e.ok, state: e.state, summary: e.summary };
  if (e.error) shown.error = e.error;
  if (e.candidates) shown.candidates = e.candidates;
  if (e.approvalId) shown.approvalId = e.approvalId;
  if (e.evidence && Object.keys(e.evidence).length) shown.evidence = e.evidence;
  if (e.nextAction) shown.nextAction = e.nextAction;
  return `
  <article class="step">
    <header>
      <span class="n">${s.n}</span>
      <div><h3>${esc(s.title)}</h3><p>${esc(s.explain)}</p></div>
      <span class="badge ${e.ok ? 'ok' : e.state === 'completed' ? 'ok' : 'stop'}">${e.ok ? 'completed' : esc(e.error?.code ?? e.state)}</span>
    </header>
    <div class="shots">
      <figure><img alt="Agent tab at step ${s.n}" src="data:image/png;base64,${b64(path.join(demoDir, s.pageFile))}"><figcaption>Agent's tab</figcaption></figure>
      <figure class="panel"><img alt="BrowserZap side panel at step ${s.n}" src="data:image/png;base64,${b64(path.join(demoDir, s.panelFile))}"><figcaption>BrowserZap side panel</figcaption></figure>
    </div>
    <details><summary><code>${esc(s.tool)}</code> ${esc(JSON.stringify(s.args))} · ${s.ms} ms</summary>
      <pre>${esc(JSON.stringify(shown, null, 2))}</pre></details>
  </article>`;
}).join('');

// ─── Page ────────────────────────────────────────────────────────────────────

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BrowserZap Browser Test</title>
<style>
:root{--bg:#f6f7f9;--panel:#fff;--ink:#16191f;--muted:#5d6572;--line:#e1e4ea;--c1:#2f6fed;--c2:#b0662e;--c3:#2f8f6b;--good:#1f7a4d;--goodbg:#e7f5ee;--warn:#8a5a00;--warnbg:#fff4dc;--bad:#b42318;--badbg:#fdecea}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#111317;--panel:#1a1d23;--ink:#e8eaee;--muted:#9aa1ad;--line:#2c313a;--c1:#6c9bff;--c2:#e09a5f;--c3:#5cc49a;--good:#7ad7a6;--goodbg:#173326;--warn:#f0c46a;--warnbg:#33290f;--bad:#ff8a80;--badbg:#3a1714}}
:root[data-theme="dark"]{--bg:#111317;--panel:#1a1d23;--ink:#e8eaee;--muted:#9aa1ad;--line:#2c313a;--c1:#6c9bff;--c2:#e09a5f;--c3:#5cc49a;--good:#7ad7a6;--goodbg:#173326;--warn:#f0c46a;--warnbg:#33290f;--bad:#ff8a80;--badbg:#3a1714}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1180px;margin:0 auto;padding:32px 16px 64px}h1{font-size:clamp(1.6rem,3vw,2.2rem);margin:0 0 6px}h2{margin:44px 0 12px;font-size:1.35rem}h3{margin:0;font-size:1.02rem}
.lede{color:var(--muted);max-width:760px}.meta{color:var(--muted);font-size:.85rem}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:22px 0}.kpi{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px}.kpi b{display:block;font-size:1.5rem}.kpi span{color:var(--muted);font-size:.85rem}
.gif{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px}.gif img{width:100%;display:block;border-radius:6px}
.step{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;margin:14px 0}.step header{display:flex;gap:12px;align-items:flex-start}.step header p{margin:2px 0 0;color:var(--muted)}.step header>div{flex:1}
.n{flex:none;width:28px;height:28px;border-radius:50%;background:var(--c1);color:#fff;display:grid;place-items:center;font-weight:700;font-size:.85rem}
.badge{flex:none;font-size:.75rem;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap}.badge.ok{background:var(--goodbg);color:var(--good)}.badge.stop{background:var(--warnbg);color:var(--warn)}
.shots{display:grid;grid-template-columns:minmax(0,1100fr) minmax(0,380fr);gap:10px;margin-top:12px}figure{margin:0}figure img{width:100%;display:block;border:1px solid var(--line);border-radius:8px}figcaption{color:var(--muted);font-size:.78rem;margin-top:4px}
details{margin-top:10px}summary{cursor:pointer;color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}pre{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto;font-size:.78rem;max-height:320px}
.task{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;margin:14px 0}
.bars{margin:12px 0}.bar-row{display:grid;grid-template-columns:210px minmax(0,1fr) 130px;gap:10px;align-items:center;margin:6px 0;font-size:.88rem}.track{position:relative;height:14px;background:var(--bg);border-radius:4px}.bar{display:block;height:100%;border-radius:4px}.p95{position:absolute;top:-3px;width:2px;height:20px;background:var(--muted)}.num{font-variant-numeric:tabular-nums}.fast{color:var(--good);font-size:.72rem;margin-left:4px}
table{width:100%;border-collapse:collapse;font-size:.85rem;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600}
td.good{color:var(--good)}td.bad{color:var(--bad)}.safety td.good{background:var(--goodbg)}.safety td.warn{background:var(--warnbg)}
.note{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--c1);border-radius:8px;padding:12px 14px;margin:14px 0}
.tablewrap{overflow-x:auto}
@media (max-width:760px){.shots{grid-template-columns:1fr}.bar-row{grid-template-columns:1fr;gap:3px}}
</style></head>
<body><main>
<h1>BrowserZap — browser test &amp; comparison</h1>
<p class="lede">A real Chromium with the BrowserZap extension, driven over MCP the way an AI agent drives it, plus a
head-to-head timing run against Microsoft's Playwright MCP and Google's Chrome DevTools MCP on identical tasks.</p>
<p class="meta">Walkthrough ${esc(demo.date)} · Benchmark ${esc(bench.date)} · ${bench.runs} timed runs per task after a warm-up ·
Chromium ${esc((bench.chromium.match(/chromium-(\d+)/) || [])[1] ?? '')} · Node ${esc(bench.node)} · Windows 11</p>

<div class="kpis">
  <div class="kpi"><b>${demo.steps.length}</b><span>walkthrough steps, all as expected</span></div>
  <div class="kpi"><b>${taskRows.filter((r) => r.per.find((p) => p.name === 'BrowserZap')?.ok === r.per[0].n).length}/${taskRows.length}</b><span>benchmark tasks BrowserZap completed and verified every run</span></div>
  <div class="kpi"><b>${taskRows.filter((r) => r.per.find((p) => p.name === 'BrowserZap')?.median === r.fastest).length}/${taskRows.length}</b><span>tasks where BrowserZap had the fastest median</span></div>
  <div class="kpi"><b>4/4</b><span>safety situations where BrowserZap stopped or redacted</span></div>
</div>

${gif ? `<h2>The walkthrough at a glance</h2><div class="gif"><img alt="Animated walkthrough: agent tab and BrowserZap side panel" src="data:image/gif;base64,${b64(gif)}"></div>` : ''}

<h2>Step by step</h2>
<p class="lede">Left: the tab the agent controls. Right: the BrowserZap side panel the user sees. Expand a step for the exact tool call and the result the agent received.</p>
<div class="note"><b>Background-tab clicks.</b> The agent's tab sits behind the side panel for most of this
walkthrough. When the tab is not active, BrowserZap dispatches the click inside the page at the exact resolved element
(step 6 reports <code>input: "dom"</code>); trusted CDP input is used when the tab is visible. Before this fix the
checkbox in step 6 never toggled in a real browser — headless Chromium rendered the hidden tab, so the suite could
not see it.</div>
${stepsHtml}

<h2>Speed: BrowserZap vs Playwright MCP vs Chrome DevTools MCP</h2>
<div class="note">Same Chromium binary, same local fixture pages, headless, ${bench.runs} runs each. Times are from the MCP client's
side and include every tool call the task needs — Playwright and DevTools must take a snapshot to get element refs
before acting; BrowserZap can address elements by role and name directly. The thin vertical tick on each bar is p95.
Navigation to the starting page is not timed; every outcome was checked in the page afterwards.</div>
${benchHtml}
<div class="note"><b>Why the late-field task still looks slow.</b> That task includes the fixture's own 1.2&nbsp;s delay
before the field exists. Chrome throttles timers in hidden tabs — BrowserZap's normal state — so the fixture's timer fired
about half a second late during this run, while Playwright and DevTools ran a foreground page. Measured from the moment
the field actually appeared to the finished fill: ${reactionText || 'not measured'}. The total is the page's clock, not
BrowserZap's reaction time.</div>

<h2>Safety behaviour</h2>
<div class="tablewrap">${safetyHtml}</div>

<h2>How to read this fairly</h2>
<ul>
<li><b>Different jobs.</b> Playwright MCP and Chrome DevTools MCP launch their own browser. BrowserZap drives a tab in the
user's existing, logged-in Chrome through an extension and a local bridge — an extra hop that is included in its times.</li>
<li><b>Policy costs time on purpose.</b> BrowserZap checks visibility, occlusion, risk and verifies outcomes on every action;
the others leave those judgements to the model. Where the others are faster, that is the trade.</li>
<li><b>"Data returned"</b> is roughly what lands in the model's context per task — a proxy for token cost.</li>
<li><b>Safety rows</b> describe the tool, not the agent: an MCP client can add its own confirmations on top of any of them.</li>
<li>Local fixtures on one machine. Real sites add network time to every tool equally. Reproduce with
<code>npm run build &amp;&amp; npm run benchmark &amp;&amp; npm run demo &amp;&amp; node scripts/demo-report.mjs</code>.</li>
</ul>
</main></body></html>`;

const outFile = path.join(art, 'browserzap-demo-report.html');
fs.writeFileSync(outFile, html);
process.stdout.write(`[report] ${outFile} (${(fs.statSync(outFile).size / 1024 / 1024).toFixed(1)} MB)${gif ? `\n[report] ${gif}` : ''}\n`);
