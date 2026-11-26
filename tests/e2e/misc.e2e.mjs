/**
 * Small, quiet suites that share one stack: what a page logged and requested
 * (devlog), a "Choose file" click that must not open a dialog (dialogs), and
 * the real-Chrome checker run against the test browser (real-chrome-check).
 *
 * Each was its own file before, paying a full Chromium + bridge + fixture
 * boot for one to three cases. They do not kill the browser, restart the
 * bridge or leave a dialog open, so one stack serves all of them. devlog runs
 * first: its page_network buffer must not hold another test's requests.
 *
 *   npm run build:e2e && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startStack, startMcp, until, ROOT } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let mcp;
let skipReason = null;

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

// ─── page_console and page_network ───────────────────────────────────────────

e2e('page_network: the page\'s requests with status, failures filtered, query kept only for its own origin', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/devlog.html` })).ok, true);
  await until(async () => (await call('page_network', { types: ['Fetch'] })).total >= 3, { what: 'three fetches recorded' });

  const all = await call('page_network', {});
  assert.equal(all.ok, true);
  const doc = all.requests.find((r) => r.type === 'Document');
  assert.ok(doc, 'the document request is recorded');
  assert.equal(doc.status, 200);
  assert.equal(doc.method, 'GET');

  const failed = await call('page_network', { failedOnly: true, types: ['Fetch'] });
  const statuses = failed.requests.map((r) => r.status).sort();
  assert.deepEqual(statuses, [404, 500]);
  const missing = failed.requests.find((r) => r.status === 404);
  assert.match(missing.url, /\/__status\/404\?reason=missing$/, 'same-origin query string kept');
  assert.equal(typeof missing.durationMs, 'number');
  assert.ok(!('headers' in missing) && !('body' in missing));
  assert.match(failed.summary, /2 request\(s\); 2 failed or 4xx\/5xx/);

  const filtered = await call('page_network', { urlContains: '/__health' });
  assert.equal(filtered.requests.length, 1);
  assert.equal(filtered.requests[0].status, 200);

  const cleared = await call('page_network', { clear: true, limit: 1 });
  assert.equal(cleared.requests.length, 1);
  assert.ok(cleared.total >= 4);
  assert.equal((await call('page_network', {})).total, 0, 'clear empties the buffer');
});

e2e('page_console: logs, warnings, errors and uncaught exceptions, replayed from before the first call', async () => {
  // The page logged on load, before anyone asked: the first call replays it.
  const first = await call('page_console', {});
  assert.equal(first.ok, true);
  assert.equal(first.evidence.captureStarted, true);
  const texts = first.entries.map((e) => `${e.level}:${e.source}:${e.text}`);
  assert.ok(texts.some((t) => t === 'log:console:fixture loaded 42'), texts.join('\n'));
  assert.ok(texts.some((t) => t === 'warning:console:deprecated widget used'));
  assert.ok(texts.some((t) => t === 'error:console:could not render chart: data is undefined'));
  assert.ok(texts.some((t) => /^error:exception:.*boom from a timer/.test(t)), 'uncaught exception');
  assert.ok(first.untrusted, 'page text is labelled untrusted');

  const errors = await call('page_console', { level: 'error' });
  assert.ok(errors.entries.every((e) => e.level === 'error'));
  assert.ok(errors.entries.some((e) => e.source === 'browser' && /404|500/.test(e.text)), 'the browser reports the failed loads');

  const warnings = await call('page_console', { level: 'warning', contains: 'deprecated' });
  assert.equal(warnings.entries.length, 1);

  // New messages after a click arrive too.
  await call('element_click', { target: { role: 'button', name: 'Reload data' } });
  await until(async () => (await call('page_console', { level: 'error' })).total > errors.total, { what: 'new failed-load messages' });
  assert.equal((await call('page_console', {})).evidence.captureStarted, false, 'capture stays on');
});

// ─── A file-picker dialog never opens ────────────────────────────────────────

e2e('a click on a "Choose file" control opens no file dialog and points to file_upload', async () => {
  assert.equal((await call('browser_navigate', { url: `${base}/upload.html` })).ok, true);
  // In front, as in real use: a trusted click is what makes Chrome ask for a file.
  assert.equal((await call('screenshot_capture', {})).ok, true);
  const click = await call('element_click', { target: { label: 'Resume' } });
  assert.equal(click.ok, true, click.summary);
  assert.equal(click.evidence.clickVia, 'trusted');
  assert.match(click.summary, /It asked for a file; no file dialog was opened\.$/);
  assert.doesNotMatch(click.summary, /may have had no effect/);
  assert.deepEqual(click.evidence.fileChooser, { multiple: false });
  assert.match(click.nextAction, /file_upload/);
  // Not stuck: the next actions go through at once, and an ordinary click reports nothing about files.
  assert.equal((await call('page_inspect', {})).ok, true);
  const plain = await call('element_click', { target: { label: 'Your name' } });
  assert.equal(plain.ok, true, plain.summary);
  assert.equal(plain.evidence.fileChooser, undefined);
});

// ─── The real-Chrome checker against the test Chromium ───────────────────────

e2e('npm run check:chrome passes every check against a paired browser', async () => {
  let acting = true;
  try {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'real-chrome-check.mjs')], {
      env: {
        ...process.env,
        // A test must never open the user's real Chrome (docs/AUTO_LAUNCH.md).
        BROWSERZAP_AUTO_LAUNCH: '0',
        BROWSERZAP_HOME: stack.home,
        BROWSERZAP_BRIDGE_PORT: String(stack.bridgePort),
        CHECK_ATTACH_TIMEOUT_MS: '20000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    // The checklist asks the person for two things: hand control back when the
    // page asks for the password ("Your turn" / "Hand back to AI"), and approve
    // the submit once. Play that person in the side panel's own buttons.
    const person = (async () => {
      while (acting) {
        await stack.panelEval(`(() => {
          const done = document.querySelector('.user-done-btn');
          if (done) { done.click(); return; }
          const approve = document.querySelector('.approval-btn[data-decision="approve"]');
          if (approve) approve.click();
        })()`).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    })();
    const code = await new Promise((resolve) => child.on('exit', resolve));
    acting = false;
    await person;
    assert.equal(code, 0, out);
    assert.match(out, /9\/9 checks passed/);
  } finally {
    acting = false;
  }
});

// ─── Result sizes (0.9.1): what an agent pays per call, measured ─────────────

/** Bytes of the text an agent receives for one call. */
async function sized(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  const text = response.result.content.at(-1).text;
  return { bytes: Buffer.byteLength(text, 'utf8'), result: JSON.parse(text) };
}

e2e('result sizes: navigate, inspect and a click stay inside their token budgets', async (t) => {
  const sizes = {};
  for (const page of ['form.html', 'store-board.html', 'duplicates.html']) {
    const nav = await sized('browser_navigate', { url: `${base}/${page}` });
    assert.equal(nav.result.ok, true, nav.result.summary);
    const inspect = await sized('page_inspect', {});
    assert.equal(inspect.result.ok, true, inspect.result.summary);
    sizes[`navigate ${page}`] = nav.bytes;
    sizes[`inspect ${page}`] = inspect.bytes;
  }
  const scroll = await sized('browser_scroll', { direction: 'down' });
  sizes['scroll'] = scroll.bytes;
  const status = await sized('browser_status', {});
  sizes['status'] = status.bytes;
  for (const [what, bytes] of Object.entries(sizes)) t.diagnostic(`${what.padEnd(28)} ${String(bytes).padStart(6)} B  ~${Math.round(bytes / 4)} tokens`);
  // Ceilings: set from the first measurement with headroom; a jump past one is a token regression to explain.
  for (const [what, bytes] of Object.entries(sizes)) {
    const ceiling = what.startsWith('inspect') ? 24_000 : 6_000;
    assert.ok(bytes <= ceiling, `${what} is ${bytes} B, over its ${ceiling} B ceiling`);
  }
});
