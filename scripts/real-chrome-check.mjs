#!/usr/bin/env node
/**
 * Real-Chrome check (pending item 2): drives YOUR Chrome, with your profile and
 * the BrowserZap extension you loaded, through a fixed checklist on local
 * fixture pages, and reports PASS/FAIL per check.
 *
 *   npm run build                      (then reload the extension in chrome://extensions)
 *   npm run check:chrome               (keep Chrome open; approve once when asked)
 *
 * It starts the fixture site and the bridge itself and stops both at the end;
 * it only opens local 127.0.0.1 pages, in a tab group of its own. Uses your
 * real pairing secret, so the extension you paired connects as usual.
 * Writes artifacts/real-chrome-check.json.
 */

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createBridgeServer, DEFAULT_PORT } = require('../bridge-server/server.js');
const { startMcpServer } = await import('../tests/e2e/mcp-client.mjs');

const BRIDGE_PORT = Number(process.env.BROWSERZAP_BRIDGE_PORT || DEFAULT_PORT);
const ATTACH_TIMEOUT_MS = Number(process.env.CHECK_ATTACH_TIMEOUT_MS || 120_000);
const say = (text) => process.stdout.write(`${text}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

// ─── Start fixtures and the bridge ───────────────────────────────────────────

const fixturePort = await freePort();
const altPort = await freePort();
const fixtures = spawn(process.execPath, [path.join(ROOT, 'fixtures', 'server.mjs'), '--port', String(fixturePort), '--alt-port', String(altPort)], { stdio: 'ignore', windowsHide: true });
const base = `http://127.0.0.1:${fixturePort}`;

let bridge = null;
if (await portInUse(BRIDGE_PORT)) {
  say(`A bridge is already running on 127.0.0.1:${BRIDGE_PORT}; using it.`);
} else {
  bridge = createBridgeServer({ port: BRIDGE_PORT, log: () => {} });
  await bridge.ready;
}

// Questions to the person come back at once here (D-0.10-6 would hold the call until they answer): this script checks the
// refusal itself, and prints what to press before it waits.
const mcp = startMcpServer(process.execPath, [path.join(ROOT, 'bridge-server', 'index.js')], {
  cwd: ROOT, env: { ...process.env, BROWSERZAP_PERSON_WAIT_MS: '0' },
});
await mcp.initialize('browserzap-real-chrome-check');
const call = async (name, args = {}) => {
  const r = await mcp.call(name, args);
  return JSON.parse(r.text.split('\n').at(-1));
};

const results = [];
let signals = null;
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - started, detail: detail ?? '' });
    say(`  PASS  ${name}${detail ? `  (${detail})` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, detail: err.message });
    say(`  FAIL  ${name}  — ${err.message}`);
  }
}
const expect = (cond, message) => { if (!cond) throw new Error(message); };

/** A fixture page with the instruction on the page itself, not only in this terminal (K-10). */
const noteUrl = (file, text) => `${base}/${file}?bz-note=${encodeURIComponent(text)}`;

let exitCode = 1;
try {
  // ─── Wait for the extension ────────────────────────────────────────────────
  say('BrowserZap real-Chrome check');
  say(`  Fixture site: ${base}`);
  say('  Waiting for your Chrome: load/reload the BrowserZap extension (chrome://extensions → Load unpacked → extension/),');
  say('  open its side panel and make sure it is paired (npm run bridge -- --print-token).');
  const deadline = Date.now() + ATTACH_TIMEOUT_MS;
  let status = null;
  while (Date.now() < deadline) {
    status = await call('browser_status', {});
    if (status.ok && status.evidence?.extension === 'connected') break;
    await sleep(2000);
  }
  expect(status?.ok, `the extension did not connect within ${ATTACH_TIMEOUT_MS / 1000} s: ${status?.summary ?? 'no answer'}`);
  say(`  Connected: extension v${status.extension?.version ?? '?'}\n`);
  await call('browser_set_session_name', { name: 'BrowserZap real-Chrome check' });

  // ─── Checklist ─────────────────────────────────────────────────────────────
  await check('navigate and read a page', async () => {
    const nav = await call('browser_navigate', { url: noteUrl('index.html', 'BrowserZap check is running in this tab. When it ends, the tab closes by itself — nothing piles up.') });
    expect(nav.ok, nav.summary);
    const snap = await call('page_inspect', { includeText: false });
    expect(snap.ok && snap.snapshot.elements.length > 3, snap.summary);
    return `${snap.snapshot.elements.length} controls`;
  });

  await check('click by name, verified by the destination', async () => {
    const r = await call('element_click', { target: { role: 'link', name: 'About' }, expect: { urlContains: 'about.html' } });
    expect(r.ok && r.evidence.expectationMet, r.summary);
    return `clickVia=${r.evidence.clickVia}`;
  });

  await check('ambiguity is refused and nothing is clicked', async () => {
    await call('browser_navigate', { url: `${base}/ambiguous.html` });
    const r = await call('element_click', { target: { name: 'Continue' } });
    expect(r.error?.code === 'TARGET_AMBIGUOUS', `got ${r.error?.code ?? 'ok'}`);
    const text = await call('page_inspect', { includeText: true, maxElements: 1 });
    expect(!/clicked:/.test(text.snapshot.text ?? ''), 'the page logged a click');
  });

  await check('duplicate content: the intended card, div card and table row', async () => {
    await call('browser_navigate', { url: `${base}/duplicates.html` });
    for (const target of [
      { role: 'button', name: 'Add to cart', within: 'Trail Runner 17' },
      { role: 'button', name: 'Choose plan', within: 'Pro' },
      { role: 'button', name: 'Edit', within: 'Jordan Lee' },
    ]) {
      const r = await call('element_click', { target });
      expect(r.ok, `${JSON.stringify(target)}: ${r.summary}`);
    }
    const text = (await call('page_inspect', { includeText: true, maxElements: 1, maxTextChars: 20000 })).snapshot.text;
    expect(/add-trail-runner-17\s+plan-pro\s+edit-jordan-lee/.test(text), 'the page logged other clicks than intended');
  });

  await check('slow page: waits for a late form instead of failing', async () => {
    await call('browser_navigate', { url: `${base}/slow.html` });
    const r = await call('field_fill', { target: { label: 'Display name' }, value: 'Real Chrome' });
    expect(r.ok, r.summary);
    return `waited ${r.evidence.waitedForTargetMs ?? 0} ms`;
  });

  await check('form fill is verified; the password field is refused on the page', async () => {
    await call('browser_navigate', { url: noteUrl('form.html', 'Type your password in the highlighted field, then press Done on the card. Do not submit the form — the agent continues after Done.') });
    for (const [target, value] of [[{ label: 'Full name' }, 'Real Person'], [{ label: 'Email address' }, 'real@example.invalid']]) {
      const r = await call('field_fill', { target, value });
      expect(r.ok && r.evidence.verified, r.summary);
    }
    const pw = await call('field_fill', { target: { label: 'Password' }, value: 'never-typed' });
    expect(pw.error?.code === 'USER_ACTION_REQUIRED', `password → ${pw.error?.code ?? 'typed!'}`);
    expect(Boolean(pw.pauseId), 'the refusal did not start a hand-off');
    say('        → On the page: a "Your turn" card with the field ringed. Type a password there, then press Done on that card (or "Hand back to AI" in the side panel).');
    let handedBack = false;
    for (let i = 0; i < 12 && !handedBack; i++) {
      handedBack = (await call('task_resume', { waitMs: 5000 })).state === 'completed';
    }
    expect(handedBack, 'the user never pressed Done');
    return 'the page asked you to type it';
  });

  await check('approval: YOU press "Approve once" on the page card or in the side panel (60 s)', async () => {
    const nav = await call('browser_navigate', {
      url: noteUrl('form.html', 'Click "Approve once" on the card next to the Submit button — or in the BrowserZap side panel. Not the page\'s own button.'),
    });
    expect(nav.ok, nav.summary);
    say('        → On the page: click "Approve once" on the card beside the Submit button (or open the side panel and approve). Do NOT click the page\'s own button.');
    const first = await call('element_click', { target: { name: 'Submit Registration' } });
    expect(first.error?.code === 'USER_CONFIRMATION_REQUIRED', `got ${first.error?.code ?? 'clicked without approval!'}`);
    let r = first;
    for (let i = 0; i < 4 && r.error?.code === 'USER_CONFIRMATION_REQUIRED'; i++) {
      r = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: first.approvalId, expect: { urlContains: 'submit-result.html' } });
    }
    expect(r.ok, r.summary);
  });

  await check('workflow: record, then replay with a new value', async () => {
    await call('workflow_record', { action: 'discard' });
    await call('workflow_record', { action: 'start', name: 'real-chrome-check', overwrite: true });
    await call('browser_navigate', { url: `${base}/form.html` });
    await call('field_fill', { target: { label: 'Full name' }, value: 'Recorded' });
    const saved = await call('workflow_record', { action: 'stop' });
    expect(saved.ok, saved.summary);
    const run = await call('workflow_run', { name: 'real-chrome-check', params: { full_name: 'Replayed' } });
    expect(run.ok, run.summary);
    await call('workflow_delete', { name: 'real-chrome-check' });
  });

  await check('automation signals seen by a page in this browser (informational)', async () => {
    await call('browser_navigate', { url: `${base}/signals.html` });
    const tabs = await call('browser_list_tabs', {});
    await call('browser_switch_tab', { tabId: tabs.tabs.find((t) => t.active).id });
    await sleep(800);
    await call('element_click', { target: { name: 'Run check' } });
    const text = (await call('page_inspect', { includeText: true, maxElements: 1, maxTextChars: 4000 })).snapshot.text ?? '';
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    const s = JSON.parse(json || '{}');
    signals = s;
    // In your everyday Chrome, webdriver is false. It is true only when Chrome
    // was started with automation or remote-debugging flags (as test harnesses do).
    return `webdriver=${s.webdriver} trustedClick=${s.clickTrusted} automationGlobals=${(s.automationGlobals ?? []).length}`;
  });

  const failed = results.filter((r) => !r.ok).length;
  say(`\n${results.length - failed}/${results.length} checks passed.`);
  say('  The check is ending its session now: every tab still in the BrowserZap group closes, and the window returns to what it was.');
  exitCode = failed ? 1 : 0;
} catch (err) {
  say(`\nCheck aborted: ${err.message}`);
} finally {
  const out = path.join(ROOT, 'artifacts');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'real-chrome-check.json'), JSON.stringify({ date: new Date().toISOString(), base, results, signals }, null, 2));
  say(`Report: ${path.join(out, 'real-chrome-check.json')}`);
  await mcp.stop().catch(() => {});
  fixtures.kill();
  await bridge?.close();
  process.exit(exitCode);
}
