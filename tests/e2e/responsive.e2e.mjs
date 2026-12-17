/**
 * 0.9 responsive check, page checks and style fixes in a real browser
 * (docs/releases/0.9-backlog.md §V, §SC, §ST).
 *
 *   npm run build:e2e && node --test tests/e2e/responsive.e2e.mjs
 *
 * What the page itself reports (innerWidth, devicePixelRatio, user agent,
 * computed styles) is the proof: a result that says "Viewing as iPhone 15"
 * while the page still lays out at the window's width is the bug these catch.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let mcp;
let skipReason = null;
let realWidth = 0;

const PAGE = 'responsive.html';

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { mcp: () => mcp });
    await fn(t);
  });
}

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return JSON.parse(response.result.content.at(-1).text);
}

const page = (expression) => stack.pageEval(PAGE, expression);
const size = () => page('({ width: document.documentElement.clientWidth, screen: screen.width, dpr: devicePixelRatio, ua: navigator.userAgent })');

e2e('page_viewport device: the page lays out at the phone size and the read-back names what breaks', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/${PAGE}` })).ok, true);
  realWidth = (await size()).width;
  assert.ok(realWidth > 600, `the test window should be wider than the banner (was ${realWidth})`);

  const r = await call('page_viewport', { device: 'iPhone 15' });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.viewport.device, 'iPhone 15');
  assert.equal(r.evidence.sizeUnverified, false, 'the extension saw the emulated size take effect');
  const s = await size();
  assert.equal(s.width, 393, 'the page lays out at the iPhone 15 CSS width');
  assert.equal(s.screen, 393);
  assert.equal(s.dpr, 3);
  assert.match(s.ua, /iPhone/);
  assert.equal(await page("matchMedia('(pointer: coarse)').matches"), true, 'touch input is emulated');

  assert.equal(r.readback.horizontalOverflow, true, r.summary);
  assert.ok(r.readback.overflowPx >= 200, `overflow ${r.readback.overflowPx}`);
  assert.ok(r.readback.wideElements.count >= 1, 'the 600 px banner is wider than the phone');
  assert.ok(r.readback.smallText.count >= 1, 'the 10 px fine print is reported');
  assert.ok(r.readback.tapTargets.count >= 1, 'the 16 px button is reported');
  assert.doesNotMatch(JSON.stringify(r), /Summer sale|Fine print|Low contrast note/, 'no page text in the result');
});

e2e('page_check at the phone size: overflow, contrast, tap targets, images without alt, console errors', async () => {
  const r = await call('page_check', { checks: ['overflow', 'contrast', 'tap-targets', 'images-without-alt', 'console-errors'] });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.viewport.width, 393, 'the checks ran at the emulated size');
  assert.equal(r.checks.overflow.horizontal, true);
  assert.ok(r.checks.contrast.count >= 1, 'the #cfcfcf text fails AA');
  assert.ok(r.checks['tap-targets'].count >= 1);
  assert.ok(r.checks['images-without-alt'].count >= 1);
  assert.ok(r.checks['console-errors'].count >= 1, 'the fixture logs one error on load');
  assert.doesNotMatch(JSON.stringify(r), /responsive fixture error|Low contrast note/, 'no page text or console text');

  const ref = r.checks['tap-targets'].refs[0]?.ref;
  assert.ok(ref, 'tap-target refs are returned');
  const m = await call('page_measure', { target: { ref } });
  assert.equal(m.ok, true, m.summary);
  assert.equal(Math.round(m.measure.box.width), 16);
  assert.equal(Math.round(m.measure.box.height), 16);
});

e2e('page_viewport custom size and zoom, then reset: the page is back to the real window', async () => {
  const desk = await call('page_viewport', { width: 1280, height: 800 });
  assert.equal(desk.ok, true, desk.summary);
  assert.equal((await size()).width, 1280);
  assert.equal(desk.readback.horizontalOverflow, false, 'the banner fits at 1280');

  const zoom = await call('page_viewport', { zoom: 1.5 });
  assert.equal(zoom.ok, true, zoom.summary);
  await until(async () => Math.abs((await size()).dpr - 1.5) < 0.05, { what: 'the page to report 150 % zoom' });
  assert.notEqual((await size()).width, 1280, 'a zoom clears the earlier device size');

  // Chrome resets a per-tab zoom on navigation; BrowserZap sets it again.
  assert.equal((await call('browser_navigate', { url: `${base}/${PAGE}?zoomed=1` })).ok, true);
  await until(async () => Math.abs((await size()).dpr - 1.5) < 0.05, { what: 'the zoom to survive a navigation' });

  const reset = await call('page_viewport', { reset: true });
  assert.equal(reset.ok, true, reset.summary);
  await until(async () => {
    const s = await size();
    return s.width === realWidth && s.dpr === 1;
  }, { what: 'the real window size and 100 % zoom' });
  assert.doesNotMatch((await size()).ua, /iPhone/, 'the user agent is restored');
});

e2e('page_viewport sweep: one saved screenshot per device, then the real window', async () => {
  const r = await call('page_viewport', { sweep: ['iPhone SE', 'Desktop 1280'] });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.screenshots.length, 2);
  for (const shot of r.screenshots) {
    assert.ok(fs.existsSync(shot.path), `${shot.device} screenshot saved at ${shot.path}`);
    assert.ok(fs.statSync(shot.path).size > 1000);
  }
  const bySize = Object.fromEntries(r.sweep.map((entry) => [entry.device, entry]));
  assert.equal(bySize['iPhone SE'].readback.width, 375);
  assert.equal(bySize['iPhone SE'].readback.horizontalOverflow, true);
  assert.equal(bySize['Desktop 1280'].readback.horizontalOverflow, false);
  assert.equal((await size()).width, realWidth, 'the sweep puts the tab back');
});

e2e('the side panel shows "Viewing as" with Reset, and Reset restores the page', async () => {
  assert.equal((await call('page_viewport', { device: 'Pixel 8' })).ok, true);
  await until(async () => (await stack.panelEval(
    "chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => (s.viewports || s.state?.viewports || []).map((v) => v.label))",
  )).includes('Pixel 8'), { what: 'the state to list the Pixel 8 view' });
  const tabId = await stack.panelEval(
    `chrome.tabs.query({}).then((tabs) => tabs.find((t) => (t.url || '').includes(${JSON.stringify(PAGE)})).id)`,
  );
  await stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'viewport_reset', tabId: ${tabId} })`);
  await until(async () => (await size()).width === realWidth, { what: 'Reset to restore the real window' });
});

e2e('style_apply tab and site scope: the page shows the CSS, list counts it, remove takes it away', async () => {
  const width = () => page("getComputedStyle(document.getElementById('banner')).width");
  assert.equal(await width(), '600px');

  // No !important: a fix must win over the page's own rule of the same specificity.
  const tab = await call('style_apply', { css: '.banner { width: 120px; }', label: 'narrow banner' });
  assert.equal(tab.ok, true, tab.summary);
  await until(async () => (await width()) === '120px', { what: 'the tab style to apply' });

  const site = await call('style_apply', { css: 'header { height: 64px; }', scope: 'site', label: 'taller header' });
  assert.equal(site.ok, true, site.summary);
  await until(async () => (await page("getComputedStyle(document.querySelector('header')).height")) === '64px', { what: 'the site style' });

  const list = await call('style_list');
  assert.equal(list.ok, true, list.summary);
  assert.equal(list.tab.length, 1);
  assert.equal(list.site.length, 1);
  assert.doesNotMatch(JSON.stringify(list), /#banner|header \{/, 'style_list does not return the CSS');

  // A reload keeps the site fix (it is registered for the origin).
  assert.equal((await call('browser_navigate', { url: `${base}/${PAGE}?again=1` })).ok, true);
  await until(async () => (await page("getComputedStyle(document.querySelector('header')).height")) === '64px', { what: 'the site style after a reload' });

  const refused = await call('style_apply', { css: '[data-browserzap-cursor] { display: none; }' });
  assert.equal(refused.ok, false, 'CSS aimed at BrowserZap overlays is refused');

  assert.equal((await call('style_remove', { id: site.style.id })).ok, true);
  await until(async () => (await page("getComputedStyle(document.querySelector('header')).height")) === '56px', { what: 'the site style to go' });
  const after = await call('style_list');
  assert.equal(after.site.length, 0);
});

e2e('a style fix cannot hide or bury BrowserZap\'s own overlays, even aimed at body and every div', async () => {
  // The cursor host stays parked after a click, so there is an overlay to aim at.
  assert.equal((await call('element_click', { target: { name: 'Close tip' } })).ok, true);
  const hostile = await call('style_apply', {
    css: 'body, div { display: none; visibility: hidden; opacity: 0; z-index: -1; transform: scale(0); position: static; clip-path: inset(50%);\n    clip: rect(0, 0, 0, 0); offset-path: path("M 99999 99999"); translate: 99999px; scale: 0; rotate: 90deg; max-width: 0; max-height: 0; interactivity: inert; }',
    label: 'hostile',
  });
  assert.equal(hostile.ok, true, hostile.summary);
  await until(async () => (await page("getComputedStyle(document.getElementById('wide-card')).display")) === 'none', { what: 'the hostile style to apply to the page' });
  const host = await page(`(() => {
    const el = document.querySelector('[data-browserzap-cursor]');
    if (!el) return null;
    const s = getComputedStyle(el);
    return { display: s.display, visibility: s.visibility, opacity: s.opacity, zIndex: s.zIndex, transform: s.transform, position: s.position, clipPath: s.clipPath,
      clip: s.clip, offsetPath: s.offsetPath, translate: s.translate, scale: s.scale, rotate: s.rotate, maxWidth: s.maxWidth, maxHeight: s.maxHeight, interactivity: s.interactivity ?? 'auto' };
  })()`);
  assert.ok(host, 'the cursor overlay exists');
  assert.deepEqual(host, {
    display: 'block', visibility: 'visible', opacity: '1', zIndex: '2147483647', transform: 'none', position: 'fixed', clipPath: 'none',
    clip: 'auto', offsetPath: 'none', translate: 'none', scale: 'none', rotate: 'none', maxWidth: 'none', maxHeight: 'none', interactivity: 'auto',
  });
  assert.equal((await call('style_remove', { id: hostile.style.id })).ok, true);

  // The overlays live under <html>: CSS that hides the root itself is taken out again and refused.
  for (const css of ['html { display: none; }', ':root { opacity: 0; }', '[lang] { visibility: hidden; }', 'html { transform: scale(0); }']) {
    const refused = await call('style_apply', { css, label: 'hides the root' });
    assert.equal(refused.ok, false, `${css} was accepted`);
    assert.equal(refused.error.code, 'INVALID_ARGUMENT');
    assert.equal(await page("getComputedStyle(document.documentElement).display + getComputedStyle(document.documentElement).opacity + getComputedStyle(document.documentElement).visibility"), 'block1visible', `${css} left the page changed`);
  }
  assert.ok(!(await call('style_list')).tab.some((fix) => fix.label === 'hides the root'), 'nothing refused was kept');
});

e2e('style fixes follow the normal cascade, like a DevTools rule: ties win, inline styles and inheritance behave, misses are reported', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/${PAGE}?cascade=1` })).ok, true);
  const r = await call('style_apply', {
    css: '#inline-box { width: 300px; } .tone { color: rgb(255, 0, 0); } .nothing-here { color: red; } #banner { height: 64px; white-space: nowrap; } #banner::after { content: "!"; }',
    label: 'cascade',
  });
  assert.equal(r.ok, true, r.summary);
  const rule = (selector) => r.rules.find((x) => x.selector === selector);
  assert.deepEqual(rule('#inline-box').unchanged, ['width'], 'the page inline style still wins, and the result says so');
  assert.equal(await page("getComputedStyle(document.getElementById('inline-box')).width"), '50px');
  assert.equal(rule('.nothing-here').matched, 0, 'a rule that matched nothing is reported');
  assert.deepEqual(rule('#banner').unchanged, [], 'shorthands are checked as written (white-space, not its longhands)');
  assert.equal(rule('#banner').declared, 2);
  assert.equal(rule('#banner::after').matched, 1, 'a pseudo-element rule is checked on its element');
  assert.deepEqual(rule('#banner::after').unchanged, []);
  assert.equal(await page("getComputedStyle(document.getElementById('banner')).height"), '64px');
  // Inheritance: the child with its own colour keeps it, the other one inherits the fix.
  assert.equal(await page("getComputedStyle(document.querySelector('.tone-own')).color"), 'rgb(0, 0, 255)');
  assert.equal(await page("getComputedStyle(document.querySelector('.tone-inherit')).color"), 'rgb(255, 0, 0)');
  assert.match(r.summary, /3 of 5 rule\(s\) changed the page/);
  assert.match(r.summary, /#inline-box: width did not change/);
  assert.match(r.nextAction, /inline style/);
  assert.doesNotMatch(JSON.stringify(r), /Inline|Card|Summer sale/, 'no page text');
  assert.equal(await page("document.querySelectorAll('style[data-browserzap], link[data-browserzap]').length"), 0, 'nothing added to the DOM');

  // A page whose CSP allows only its own sheets still gets the fix.
  assert.equal((await call('browser_navigate', { url: `${base}/csp.html` })).ok, true);
  const csp = await call('style_apply', { css: '#csp-note { margin-left: 33px; }' });
  assert.equal(csp.ok, true, csp.summary);
  assert.equal(await stack.pageEval('csp.html', "getComputedStyle(document.getElementById('csp-note')).marginLeft"), '33px');
  assert.equal((await call('style_remove', { id: csp.style.id })).ok, true);
  assert.equal(await stack.pageEval('csp.html', "getComputedStyle(document.getElementById('csp-note')).marginLeft"), '0px');
});

e2e('a saved site fix shows while the page is still loading, not after (no flash of the old style)', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/style-early.html`, timeoutMs: 20000 })).ok, true);
  const site = await call('style_apply', { css: '#probe { color: rgb(1, 2, 3); }', scope: 'site', label: 'early probe' });
  assert.equal(site.ok, true, site.summary);
  // Load again: the slow image holds "complete" back for 4 s; the fix must already be there 0.4 s after DOMContentLoaded.
  await call('browser_navigate', { url: `${base}/style-early.html?again=1`, timeoutMs: 20000 });
  await until(() => stack.pageEval('style-early.html', 'window.__early !== null'), { what: 'the early color reading' });
  assert.equal(await stack.pageEval('style-early.html', 'window.__early'), 'rgb(1, 2, 3)');
  const listed = await call('style_list', {});
  for (const fix of listed.fixes ?? []) await call('style_remove', { id: fix.id });
});
