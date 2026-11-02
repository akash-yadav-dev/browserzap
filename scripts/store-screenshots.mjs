#!/usr/bin/env node
/**
 * Chrome Web Store screenshots: five 1280×800 PNGs in artifacts/store/.
 *
 *   npm run build && node scripts/store-screenshots.mjs
 *
 * Everything shown is real: a throwaway Chromium with the built extension, a
 * real MCP agent session driving a fictional product page
 * (fixtures/site/store-demo.html), and the real side panel. The page and the
 * panel are captured at 2× and laid out in a frame with a headline, rendered
 * by the same Chromium (artifacts/store/frames/*.html, kept for editing).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startStack, startMcp, until, sleep, ROOT } from '../tests/e2e/harness.mjs';

const OUT = path.join(ROOT, 'artifacts', 'store');
const FRAMES = path.join(OUT, 'frames');
const SHOT = { page: { width: 780, height: 566 }, panel: { width: 380, height: 566 } };

const SLIDES = [
  { file: '1-agent-in-your-chrome', title: 'Your AI agent, working in your own Chrome', sub: 'Ask Claude Code, Codex or Cursor. Watch every step in the side panel, on the logins you already have.' },
  { file: '2-approve-before-risky', title: 'Nothing risky happens without your OK', sub: 'Submitting, sending, deleting and paying wait for Approve once, on the page and in the panel.' },
  { file: '3-passwords-stay-yours', title: 'Passwords stay yours', sub: 'A sensitive field hands the tab to you. Type it, press Done, and the agent carries on.' },
  { file: '4-point-at-the-page', title: 'Point at the page, tell your agent', sub: 'Click any element and write a note. Your agent gets the element, its component and a screenshot.' },
  { file: '5-record-and-replay', title: 'Show it once, replay it any time', sub: 'Record a task in the tab and run it again with new values, from the panel, your agent or a terminal.' },
];

fs.mkdirSync(FRAMES, { recursive: true });
const stack = await startStack();
if (stack.skip) {
  console.error(`[store-screenshots] ${stack.skip}`);
  process.exit(1);
}
const base = stack.fixtures.base;
const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
const panel = (expression) => stack.panelEval(expression);

/** The demo site is fictional: show its domain in the panel instead of the local test server's address. */
async function demoDomain() {
  const local = new URL(base).host;
  await panel(`(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      n.nodeValue = n.nodeValue.split('http://${local}').join('https://northwind.example').split('${local}').join('northwind.example')
        .replace(new RegExp('northwind[.]example/store-demo[.]html([?]shot=[a-z]+)?', 'g'), 'northwind.example/start');
    }
  })()`);
}

async function capture(slide, pageFragment) {
  // Let animations (cursor glide, pulses) settle before the picture.
  await sleep(900);
  await demoDomain();
  fs.writeFileSync(path.join(FRAMES, `${slide.file}-page.png`), await stack.screenshot(pageFragment, { ...SHOT.page, scale: 2 }));
  fs.writeFileSync(path.join(FRAMES, `${slide.file}-panel.png`), await stack.screenshot('sidepanel', { ...SHOT.panel, scale: 2 }));
}

try {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.call('browser_set_session_name', { name: 'Claude Code' });
  // Start the conversation clean: setup and pairing lines are not the story.
  await until(() => panel(`!!document.getElementById('clear-log-btn')`), { what: 'clear button' });
  await panel(`document.getElementById('clear-log-btn').click()`);

  // 1 — the agent works; the panel shows each step in plain words.
  const nav = await mcp.call('browser_navigate', { url: `${base}/store-demo.html` });
  if (!nav.ok) throw new Error(nav.summary);
  await mcp.call('page_inspect', {});
  await mcp.call('field_fill', { target: { label: 'Full name' }, value: 'Maya Chen' });
  await mcp.call('field_fill', { target: { label: 'Work email' }, value: 'maya@northwind.example' });
  await mcp.call('field_fill', { target: { label: 'Company' }, value: 'Northwind Studio' });
  await mcp.call('select_option', { target: { label: 'Team size' }, option: { label: '11–50' } });
  await mcp.call('element_click', { target: { name: 'I agree to the Terms and Privacy Policy' } });
  await capture(SLIDES[0], 'store-demo.html');

  // 2 — a consequential click waits for the person.
  const create = await mcp.call('element_click', { target: { name: 'Create workspace' } });
  if (create.error?.code !== 'USER_CONFIRMATION_REQUIRED') throw new Error(`expected an approval, got ${JSON.stringify(create.error)}`);
  await until(() => panel(`!!document.querySelector('.approval-alert')`), { what: 'approval in the panel' });
  await capture(SLIDES[1], 'store-demo.html');
  await panel(`document.querySelector('.approval-btn[data-decision="deny"]').click()`);
  await until(() => panel(`!document.querySelector('.approval-alert')`), { what: 'approval answered' });

  // 3 — a password is the person's to type.
  await mcp.call('field_fill', { target: { label: 'Password' }, value: 'not-used' });
  await until(() => panel(`!!document.querySelector('.user-done-btn')`), { what: 'hand-off in the panel' });
  await capture(SLIDES[2], 'store-demo.html');
  await panel(`document.querySelector('.user-done-btn').click()`);
  await mcp.stop();

  // 4 — Comment mode on a fresh copy of the page (the agent's tabs closed with its session).
  const tabId = await panel(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/store-demo.html?shot=notes`)}, active: true }).then((t) => t.id)`);
  await until(() => stack.pageEval('shot=notes', `document.readyState === 'complete'`), { what: 'notes page' });
  await stack.pageEval('shot=notes', `(() => {
    document.getElementById('full-name').value = 'Maya Chen';
    document.getElementById('email').value = 'maya@northwind.example';
    document.getElementById('company').value = 'Northwind Studio';
  })()`);
  const started = await bg('comment_start', { tabId });
  if (!started.ok) throw new Error(started.error);
  const note = async (selector, text) => {
    const before = (await bg('get_state')).comments.comments.length;
    await stack.userInput('shot=notes', [{ click: selector }, { type: text }, { key: 'Enter', modifiers: 2 }]);
    await until(async () => (await bg('get_state')).comments.comments.length === before + 1, { what: `note on ${selector}`, timeout: 10000 });
  };
  await note('#create', 'Make this button full width on mobile');
  await note('h1', 'Headline should say "Start your free trial"');
  await capture(SLIDES[3], 'shot=notes');
  await bg('comment_stop');
  await bg('comment_clear');

  // 5 — saved workflows, one of them just run.
  const save = async (definition) => {
    const reply = await bg('panel', { op: 'save', args: { definition, overwrite: true } });
    if (!reply.ok) throw new Error(`save ${definition.name}: ${JSON.stringify(reply.error)}`);
  };
  await save({
    name: 'trial-signup', description: 'Create a Northwind trial workspace for a new teammate',
    params: { name: { description: 'Full name', default: 'Maya Chen' }, email: { description: 'Work email', default: 'maya@northwind.example' } },
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/store-demo.html?shot=run` } },
      { tool: 'field_fill', args: { target: { label: 'Full name' }, value: '{{name}}' } },
      { tool: 'field_fill', args: { target: { label: 'Work email' }, value: '{{email}}' } },
      { tool: 'select_option', args: { target: { label: 'Team size' }, option: { label: '11–50' } } },
    ],
  });
  await save({
    name: 'weekly-invoice-export', description: 'Download last week\'s invoices from the billing page',
    steps: [{ tool: 'browser_navigate', args: { url: `${base}/index.html` } }],
  });
  await save({
    name: 'close-stale-tickets', description: 'Close support tickets with no reply for 30 days',
    steps: [{ tool: 'browser_navigate', args: { url: `${base}/index.html` } }],
  });
  const run = await bg('panel', { op: 'run', args: { name: 'trial-signup', params: { name: 'Jordan Lee', email: 'jordan@northwind.example' } } });
  if (!run.ok) throw new Error(JSON.stringify(run.error));
  await until(async () => (await bg('get_state')).workflowRun?.status === 'completed', { what: 'the run to finish', timeout: 30000 });
  await panel(`document.getElementById('workspace-tab-workflows').click()`);
  await panel(`document.getElementById('wf-refresh-btn').click()`);
  await until(() => panel(`/last run ok/i.test(document.getElementById('wf-list').innerText)`), { what: 'last run shown' });
  await panel(`document.querySelector('.wf-dismiss')?.click()`);
  await capture(SLIDES[4], 'shot=run');

  // Lay out each slide and render it at exactly 1280×800.
  const font = pathToFileURL(path.join(ROOT, 'node_modules', '@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2')).href;
  const logo = pathToFileURL(path.join(ROOT, 'brand', 'logo.svg')).href;
  for (const slide of SLIDES) {
    const html = frameHtml(slide, font, logo);
    const file = path.join(FRAMES, `${slide.file}.html`);
    fs.writeFileSync(file, html);
    const url = pathToFileURL(file).href;
    await panel(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true })`);
    await until(() => stack.pageEval(`${slide.file}.html`, `document.fonts.ready.then(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0))`), { what: `frame ${slide.file}` });
    fs.writeFileSync(path.join(OUT, `${slide.file}.png`), await stack.screenshot(`${slide.file}.html`, { width: 1280, height: 800, scale: 1 }));
    console.log(`[store-screenshots] ${path.relative(ROOT, path.join(OUT, `${slide.file}.png`))}`);
  }
} finally {
  await stack.stop();
}

function frameHtml(slide, font, logo) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url("${font}") format("woff2-variations"); font-weight: 100 900; }
* { box-sizing: border-box; }
html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; }
body { font-family: Inter, "Segoe UI", sans-serif; color: #0a0a0a;
  background: radial-gradient(900px 420px at 85% -10%, #dfe6ff 0%, transparent 60%), radial-gradient(700px 380px at 0% 0%, #eef1f6 0%, transparent 70%), #f6f7f9; }
.head { position: absolute; top: 46px; left: 0; right: 0; text-align: center; }
.brand { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; color: #3f5fe8; letter-spacing: .01em; }
.brand img { width: 18px; height: 18px; }
h1 { margin: 14px 0 10px; font-size: 40px; line-height: 1.1; font-weight: 650; letter-spacing: -0.025em; }
p { margin: 0 auto; max-width: 760px; font-size: 17px; line-height: 1.45; color: #52525b; }
.window { position: absolute; left: 60px; top: 194px; width: 1160px; height: 640px; border-radius: 14px 14px 0 0; overflow: hidden;
  background: #fff; box-shadow: 0 0 0 1px #0000000f, 0 24px 60px -12px #1b2a5a33, 0 8px 20px -8px #0000001f; }
.bar { height: 40px; display: flex; align-items: center; gap: 14px; padding: 0 16px; background: #eef0f3; border-bottom: 1px solid #e3e5e8; }
.dots { display: flex; gap: 7px; } .dots i { width: 11px; height: 11px; border-radius: 50%; background: #d4d7dc; display: block; }
.url { flex: 1; max-width: 520px; height: 26px; border-radius: 13px; background: #fff; display: flex; align-items: center; padding: 0 12px; font-size: 12.5px; color: #52525b; }
.ext { margin-left: auto; width: 22px; height: 22px; border-radius: 6px; display: flex; align-items: center; justify-content: center; background: #fff; box-shadow: 0 0 0 1px #0000000f; }
.ext img { width: 14px; height: 14px; }
.content { display: flex; height: 600px; }
.content .page { width: ${SHOT.page.width}px; height: ${SHOT.page.height}px; }
.content .panel { width: ${SHOT.panel.width}px; height: ${SHOT.panel.height}px; border-left: 1px solid #e3e5e8; }
</style></head><body>
<div class="head">
  <div class="brand"><img src="${logo}" alt="">BrowserZap</div>
  <h1>${esc(slide.title)}</h1>
  <p>${esc(slide.sub)}</p>
</div>
<div class="window">
  <div class="bar"><div class="dots"><i></i><i></i><i></i></div><div class="url">northwind.example/start</div><div class="ext"><img src="${logo}" alt=""></div></div>
  <div class="content"><img class="page" src="${slide.file}-page.png" alt=""><img class="panel" src="${slide.file}-panel.png" alt=""></div>
</div>
</body></html>`;
}
