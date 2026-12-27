#!/usr/bin/env node
/**
 * Chrome Web Store screenshots: five 1280×800 PNGs in artifacts/store/.
 *
 *   npm run build && node scripts/store-screenshots.mjs
 *
 * Everything shown is real: a throwaway Chromium with the built extension, a
 * real MCP agent session driving a fictional shoe shop
 * (fixtures/site/store-shop.html), and the real side panel. The page and the
 * panel are captured at 2× and laid out in a frame with a headline, rendered
 * by the same Chromium (artifacts/store/frames/*.html, kept for editing).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startStack, startMcp, until, sleep, ROOT } from '../tests/e2e/harness.mjs';

const OUT = path.join(ROOT, 'artifacts', 'store');
const FRAMES = path.join(OUT, 'frames');
const PAGE = { width: 860, height: 560 };
const PANEL = { width: 380, height: 640 };

/**
 * One idea and one colour per picture, one large thing to look at, photos instead of white space (owner, 2026-12-26).
 * Everything inside the windows is a real capture. With `card`, the page is shown larger, around BrowserZap's own card.
 */
const SLIDES = [
  { file: '1-agent-in-your-chrome', theme: 'blue', title: 'Your AI agent, in your own Chrome', sub: 'You ask. It works in your tab, with your logins, while you watch every step.', panel: true },
  { file: '2-it-asks-first', theme: 'ember', title: 'It asks first', sub: 'Sending, submitting, deleting and ordering wait for your OK. Your agent waits too.', card: /Needs your approval/, zoom: 1.6, top: true, url: 'fernhill.example/emails' },
  { file: '3-two-modes', theme: 'ink', title: 'Two modes. You choose.', sub: 'Default mode asks first. Bypass mode goes ahead, except for payments. Only you can allow it.', over: true },
  { file: '4-your-turn', theme: 'forest', title: 'Your turn? It waits.', sub: 'In default mode you type the password. Press Done and your agent carries on.', card: /Your turn/, zoom: 1.5, url: 'fernhill.example/sign-in' },
  { file: '5-drag-and-drop', theme: 'violet', title: 'Drags, drops and types like you', sub: 'Move cards, reorder lists, fill in long forms, type rows into a sheet.', wide: true, url: 'fernhill.example/boards/spring' },
];

fs.mkdirSync(FRAMES, { recursive: true });
// The fictional shop gets its own name in this browser, so the approval card on the page can show it.
const DOMAIN = 'fernhill.example';
process.env.BROWSERZAP_E2E_HOST_RULES = `MAP ${DOMAIN} 127.0.0.1`;
// The page area is the size of the pictures from the start: the cursor and the cards are placed for the size the page has.
process.env.BROWSERZAP_E2E_WINDOW = `${PAGE.width + 18},${PAGE.height + 152}`;
const stack = await startStack();
if (stack.skip) {
  console.error(`[store-screenshots] ${stack.skip}`);
  process.exit(1);
}
const base = stack.fixtures.base.replace('127.0.0.1', DOMAIN);
const panel = (expression) => stack.panelEval(expression);

/** The panel names the site with its port and file: show the address a real site would have. */
async function demoDomain() {
  const local = new URL(base).host;
  await panel(`(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      n.nodeValue = n.nodeValue.split('http://${local}').join('https://${DOMAIN}').split('${local}').join('${DOMAIN}')
        .replace(new RegExp('fernhill[.]example/store-shop[.]html([?][a-z=&]+)?', 'g'), 'fernhill.example/trail')
        .replace(new RegExp('fernhill[.]example/store-board[.]html([?]shot=[a-z]+)?', 'g'), 'fernhill.example/boards/spring');
    }
  })()`);
}

const save = async (name, fragment, size) => fs.writeFileSync(path.join(FRAMES, `${name}.png`), await stack.screenshot(fragment, { ...size, scale: 2 }));

/** The middle of BrowserZap's own card on the page, in CSS pixels (its shadow root is closed to the page, not to CDP). */
async function cardCentre(fragment, words) {
  return stack.overlays(fragment, async ({ tree, call }) => {
    const find = (node) => node.children.map(find).find(Boolean) ?? (node.nodeType === 3 && words.test(node.value) ? node : null);
    const text = find(tree);
    if (!text) throw new Error(`no card saying ${words} on ${fragment}`);
    return call(text.backendNodeId, `function () {
      let el = this.parentElement;
      while (el.parentElement && el.getBoundingClientRect().height < 110) el = el.parentElement;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }`);
  });
}

async function capture(slide, pageFragment) {
  await sleep(900); // let the glide and the pulses settle before the picture
  await demoDomain();
  await save(`${slide.file}-page`, pageFragment, PAGE);
  if (slide.card) slide.at = await cardCentre(pageFragment, slide.card);
  if (slide.panel) await save(`${slide.file}-panel`, 'sidepanel', PANEL);
}

const agent = async () => {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.call('browser_set_session_name', { name: 'Claude Code' });
  return mcp;
};
const must = async (call) => { const r = await call; if (!r.ok) throw new Error(r.summary); return r; };

try {
  const mcp = await agent();
  // Start the conversation clean: setup and pairing lines are not the story.
  await until(() => panel(`!!document.getElementById('clear-log-btn')`), { what: 'clear button' });
  await panel(`document.getElementById('clear-log-btn').click()`);

  // 1: three look-alike buttons, the right one pressed; the panel shows each step in plain words.
  await must(mcp.call('browser_navigate', { url: `${base}/store-shop.html` }));
  const area = await stack.pageEval('store-shop.html', '`${innerWidth}x${innerHeight}`');
  if (area !== `${PAGE.width}x${PAGE.height}`) throw new Error(`the page area is ${area}`);
  await mcp.call('page_inspect', {});
  await must(mcp.call('element_click', { target: { name: 'Add to cart', within: 'Trail Runner 2' } }));
  await capture(SLIDES[0], 'store-shop.html');

  // 2: an email to everybody waits for the person.
  await must(mcp.call('browser_navigate', { url: `${base}/store-shop.html?view=newsletter` }));
  const send = await mcp.call('element_click', { target: { name: 'Send now' } });
  if (send.error?.code !== 'USER_CONFIRMATION_REQUIRED') throw new Error(`expected an approval, got ${JSON.stringify(send)}`);
  await until(() => panel(`!!document.querySelector('.approval-alert')`), { what: 'approval in the panel' });
  await capture(SLIDES[1], 'view=newsletter');
  await panel(`document.querySelector('.approval-btn[data-decision="deny"]').click()`);

  // 4: a password is the person's to type.
  await must(mcp.call('browser_navigate', { url: `${base}/store-shop.html?view=signin` }));
  await must(mcp.call('field_fill', { target: { label: 'Email' }, value: 'maya@fernhill.example' }));
  await mcp.call('field_fill', { target: { label: 'Password' }, value: 'not-used' });
  await until(() => panel(`!!document.querySelector('.user-done-btn')`), { what: 'hand-off in the panel' });
  await capture(SLIDES[3], 'view=signin');
  await panel(`document.querySelector('.user-done-btn').click()`);

  // 5: a card moves to Done with the browser's own drag and drop.
  await must(mcp.call('browser_navigate', { url: `${base}/store-board.html?shot=board` }));
  await mcp.call('browser_switch_tab', {});
  await mcp.call('page_inspect', {});
  await must(mcp.call('element_drag', { from: { text: 'Trail Runner 1 photos' }, to: { text: 'Drop here' } }));
  await capture(SLIDES[4], 'shot=board');
  await mcp.stop();

  // 3: a new task asks to start in bypass mode: BrowserZap's own window, over the page the person is on.
  await panel(`chrome.tabs.create({ url: '${base}/store-shop.html?view=mode', active: true })`);
  await until(() => stack.pageEval('view=mode', `document.readyState === 'complete'`).catch(() => false), { what: 'the page behind the question' });
  await until(() => panel(`!document.body.textContent.includes('Take over')`), { timeout: 20000, what: 'the first agent to leave the panel' });
  const second = await agent();
  const asked = second.call('browser_set_mode', { mode: 'bypass' });
  await until(() => stack.pageEval('mode.html', `document.getElementById('mode-bypass-btn')?.disabled === false`).catch(() => false), { what: 'the bypass question' });
  await capture(SLIDES[2], 'view=mode');
  // Headless Chromium ignores the small size BrowserZap asks for: measure the question at its real width.
  const width = 424;
  const height = await stack.pageEval('mode.html', `(() => {
    const main = document.getElementById('mode-question');
    main.style.cssText = 'width: ${width}px; min-height: 0';
    const { offsetHeight } = main;
    main.style.cssText = '';
    return offsetHeight;
  })()`);
  console.log(`[store-screenshots] the bypass question is ${width}x${height}`);
  await save(`${SLIDES[2].file}-over`, 'mode.html', { width, height });
  await stack.userInput('mode.html', [{ click: '#mode-default-btn' }]).catch(() => {}); // the window closes under the click
  await asked;
  await second.stop();

  // Lay out each slide and render it at exactly 1280×800.
  const font = pathToFileURL(path.join(ROOT, 'node_modules', '@fontsource-variable', 'inter', 'files', 'inter-latin-wght-normal.woff2')).href;
  const logo = pathToFileURL(path.join(ROOT, 'brand', 'logo-white.svg')).href;
  for (const slide of SLIDES) {
    const file = path.join(FRAMES, `${slide.file}.html`);
    fs.writeFileSync(file, frameHtml(slide, font, logo));
    await panel(`chrome.tabs.create({ url: ${JSON.stringify(pathToFileURL(file).href)}, active: true })`);
    await until(() => stack.pageEval(`${slide.file}.html`, `document.fonts.ready.then(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0))`), { what: `frame ${slide.file}` });
    // The first picture of a new tab can repeat its top at the bottom while the tab is still being resized: take it twice.
    await stack.screenshot(`${slide.file}.html`, { width: 1280, height: 800, scale: 1 });
    fs.writeFileSync(path.join(OUT, `${slide.file}.png`), await stack.screenshot(`${slide.file}.html`, { width: 1280, height: 800, scale: 1 }));
    console.log(`[store-screenshots] ${path.relative(ROOT, path.join(OUT, `${slide.file}.png`))}`);
  }
} finally {
  await stack.stop();
}

/** Page and card captures are 2×, so a page shown at up to 2× stays sharp. */
function frameHtml(slide, font, logo) {
  const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const themes = {
    blue: ['#3f5fe8', '#2a3fb0', '#ffffff'], ember: ['#e2501f', '#a83410', '#ffffff'], ink: ['#12141f', '#05060a', '#ffffff'],
    forest: ['#17604a', '#0c3a2c', '#ffffff'], violet: ['#6d3fd6', '#45219b', '#ffffff'],
  };
  const [from, to, ink] = themes[slide.theme];
  const side = Boolean(slide.card || slide.over);
  // Side by side: the words on the left, the page running off the right and bottom edges. Otherwise: words on top.
  const box = side ? { left: 520, top: 72, width: 820, height: 800 } : { left: 60, top: 214, width: 1160, height: 640 };
  const zoom = slide.zoom ? slide.zoom : slide.over ? 1.25 : slide.wide ? box.width / PAGE.width : 1;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const visible = { width: 1280 - box.left, height: 800 - box.top - 38 };
  const shift = slide.at
    ? { x: clamp(visible.width / 2 - slide.at.x * zoom, visible.width - PAGE.width * zoom, 0), y: slide.top ? 0 : clamp(visible.height / 2 - slide.at.y * zoom, visible.height - PAGE.height * zoom, 0) }
    : { x: slide.over ? -120 : 0, y: 0 };
  const name = slide.url ?? 'fernhill.example/trail';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url("${font}") format("woff2-variations"); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
html, body { width: 1280px; height: 800px; overflow: hidden; }
body { position: relative; font-family: Inter, "Segoe UI", sans-serif; color: ${ink}; background: linear-gradient(150deg, ${from}, ${to}); }
.words { position: absolute; ${side ? 'left: 60px; top: 0; width: 410px; height: 800px; display: flex; flex-direction: column; justify-content: center;' : 'left: 60px; right: 60px; top: 48px;'} }
.brand { display: flex; align-items: center; gap: 10px; font-size: 19px; font-weight: 650; ${side ? 'position: absolute; top: 60px;' : 'position: absolute; right: 0; top: 10px;'} }
.brand img { width: 30px; height: 30px; }
h1 { font-size: ${side ? 62 : 58}px; line-height: 1.03; font-weight: 720; letter-spacing: -.04em; text-wrap: balance; ${side ? '' : 'max-width: 980px;'} }
p { margin-top: ${side ? 22 : 14}px; font-size: 23px; line-height: 1.4; font-weight: 480; opacity: .92; text-wrap: pretty; }
.window { position: absolute; left: ${box.left}px; top: ${box.top}px; width: ${box.width}px; height: ${box.height}px; border-radius: 18px 18px 0 0; overflow: hidden; background: #f4ede3; box-shadow: 0 40px 90px -20px #0009; }
.bar { height: 38px; display: flex; align-items: center; gap: 14px; padding: 0 16px; background: #1d1f26; }
.dots { display: flex; gap: 7px; } .dots i { width: 11px; height: 11px; border-radius: 50%; background: #4a4d58; }
.url { padding: 4px 16px; border-radius: 12px; background: #2c2f39; color: #c9ccd6; font-size: 13px; }
.content { position: relative; display: flex; height: calc(100% - 38px); overflow: hidden; }
.page { position: absolute; left: ${shift.x}px; top: ${shift.y}px; width: ${PAGE.width * zoom}px; }
.panel { position: absolute; left: ${box.width - 300}px; top: 0; width: 300px; }
.shade { position: absolute; inset: 0; background: #05060a73; }
.over { position: absolute; left: 110px; top: 50%; width: 540px; transform: translateY(-50%); border-radius: 18px; box-shadow: 0 40px 90px #000c; }
</style></head><body>
<div class="words"><div class="brand"><img src="${logo}" alt="">BrowserZap</div><h1>${esc(slide.title)}</h1><p>${esc(slide.sub)}</p></div>
<div class="window">
  <div class="bar"><div class="dots"><i></i><i></i><i></i></div><div class="url">${name}</div></div>
  <div class="content"><img class="page" src="${slide.file}-page.png" alt="">${slide.panel ? `<img class="panel" src="${slide.file}-panel.png" alt="">` : ''}${slide.over ? `<div class="shade"></div><img class="over" src="${slide.file}-over.png" alt="">` : ''}</div>
</div>
</body></html>`;
}
