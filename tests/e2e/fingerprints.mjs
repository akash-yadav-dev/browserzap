#!/usr/bin/env node
/**
 * Automation-fingerprint benchmark: which common bot-detection signals does a
 * page see when BrowserZap, Playwright MCP or Chrome DevTools MCP clicks a
 * button? Measured on fixtures/site/signals.html, which only reads signals.
 *
 *   npm run build && npm run bench:fingerprints           (headless)
 *   BENCH_HEADED=1 npm run bench:fingerprints             (visible windows: realistic user agents)
 *   → artifacts/fingerprints[-headed].json
 *
 * This measures; it does not hide anything. BrowserZap adds no evasion: it
 * simply acts inside a normal browser. Read the caveats in docs/BENCHMARKS.md
 * before quoting numbers (the test harness launches Chromium itself, while in
 * real use BrowserZap runs in the person's own Chrome with no launch flags).
 */

import fs from 'node:fs';
import path from 'node:path';
import { startStack, startMcp, findChromium, until, ROOT } from './harness.mjs';
import { startMcpServer } from './mcp-client.mjs';

const HEADED = Boolean(process.env.BENCH_HEADED);
if (HEADED) process.env.BROWSERZAP_E2E_HEADED = '1';
const HEADLESS = HEADED ? [] : ['--headless'];
const OUT = path.join(ROOT, 'artifacts');
const WORK = fs.mkdtempSync(path.join(OUT, 'fp-'));
const chromium = findChromium();
const stack = await startStack();
if (stack.skip) {
  process.stdout.write(`SKIP: ${stack.skip}\n`);
  process.exit(0);
}
const url = `${stack.fixtures.base}/signals.html`;
const results = {};

async function readSignals(evaluate) {
  return until(async () => evaluate(), { timeout: 8000, what: 'signals after the click' });
}

try {
  // BrowserZap, tab in the background (its normal state) and in the foreground.
  const bz = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => bz.stderr().includes('session_registered'), { what: 'BrowserZap session' });
  for (const variant of ['background tab', 'foreground tab']) {
    await bz.call('browser_navigate', { url });
    if (variant === 'foreground tab') {
      const tabs = await bz.call('browser_list_tabs', {});
      await bz.call('browser_switch_tab', { tabId: tabs.tabs.find((t) => t.active).id });
      // Visibility changes asynchronously after a switch; a tab the person is watching is already visible.
      await until(async () => (await stack.pageEval('signals.html', 'document.visibilityState')) === 'visible', { timeout: 5000, what: 'tab visible' }).catch(() => {});
    }
    const click = await bz.call('element_click', { target: { name: 'Run check' } });
    results[`BrowserZap (${variant})`] = {
      clickVia: click.evidence?.clickVia,
      ...(await readSignals(async () => JSON.parse(await stack.pageEval('signals.html', 'JSON.stringify(window.__signals ?? null)')))),
    };
  }
  await bz.stop();

  const pw = startMcpServer('npx', ['-y', '@playwright/mcp@0.0.83', ...HEADLESS, '--isolated', '--executable-path', chromium], { cwd: WORK });
  await pw.initialize();
  await pw.call('browser_navigate', { url });
  const snap = await pw.call('browser_snapshot', {});
  await pw.call('browser_click', { target: snap.text.match(/button "Run check" \[ref=(\w+)\]/)[1], element: 'Run check' });
  results['Playwright MCP 0.0.83'] = await readSignals(async () => {
    const r = await pw.call('browser_evaluate', { function: '() => window.__signals ?? null' });
    const m = r.text.match(/### Result\s*\n([\s\S]*?)(\n###|$)/);
    return JSON.parse(m ? m[1].trim() : 'null');
  });
  await pw.stop();

  const dt = startMcpServer('npx', ['-y', 'chrome-devtools-mcp@1.11.0', ...HEADLESS, '--isolated', '--executablePath', chromium], { cwd: WORK });
  await dt.initialize();
  await dt.call('navigate_page', { pageId: 1, type: 'url', url });
  const dsnap = await dt.call('take_snapshot', { pageId: 1 });
  await dt.call('click', { pageId: 1, uid: dsnap.text.match(/uid=(\S+) button "Run check"/)[1] });
  results['Chrome DevTools MCP 1.11.0'] = await readSignals(async () => {
    const r = await dt.call('evaluate_script', { pageId: 1, function: '() => window.__signals ?? null' });
    const m = r.text.match(/```json\s*\n([\s\S]*?)\n```/);
    return JSON.parse(m ? m[1] : 'null');
  });
  await dt.stop();
} finally {
  await stack.stop();
  try { fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* npx may hold it */ }
}

const rows = Object.entries(results).map(([tool, s]) => ({
  tool,
  webdriver: s.webdriver,
  headlessUA: s.headlessUserAgent,
  automationGlobals: (s.automationGlobals ?? []).join(' ') || '—',
  clickTrusted: s.clickTrusted,
  pointerEvents: s.pointerDownBeforeClick,
  mouseMoves: s.mouseMovesBeforeClick,
}));
console.table(rows);
const report = { date: new Date().toISOString(), headed: HEADED, chromium, node: process.version, url: 'fixtures/site/signals.html', results };
const file = path.join(OUT, HEADED ? 'fingerprints-headed.json' : 'fingerprints.json');
fs.writeFileSync(file, JSON.stringify(report, null, 2));
process.stdout.write(`[fingerprints] wrote ${file}\n`);
process.exit(0);
