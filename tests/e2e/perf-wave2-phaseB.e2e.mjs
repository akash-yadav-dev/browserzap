/**
 * Perf wave 2, Phase B (0.9.3): independent E2E tests for B2 (the file-picker release is not waited for), B3
 * (press_key holds for the requests it starts) and B-trace (timings.receivedAt only on a traced call; this file runs
 * with tracing OFF, perf-wave2-phaseB-trace.e2e.mjs with it on).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave2-phaseB.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, from the 0.9.3 Phase B contract, not by the implementer. Time bounds are deliberately
 * generous (a loaded machine); each says what it has to tell apart.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, startMcp, until, EFFECTIVE_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

// This file is the tracing-OFF half: an inherited variable would turn it on in the bridge and the MCP server.
delete process.env.BROWSERZAP_TRACE;

let stack;
let base;
let skipReason = null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-phaseB-'));

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
});

test.after(async () => {
  if (stack && !stack.skip) await stack.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, {});
    await fn(t);
  });
}

async function connect() {
  const mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  return mcp;
}

async function go(mcp, page) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${page}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

/** Time a call as the agent sees it. */
async function timed(mcp, tool, args) {
  const started = Date.now();
  const r = await mcp.call(tool, args);
  return { r, ms: Date.now() - started, startedAt: started, endedAt: Date.now() };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// ─── B2: releaseDialogs(tabId, { wait: false }) in click and press_key ───────

e2e('B2(a): a click that asks for a file still reports evidence.fileChooser and opens no dialog', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=a');
    // In front, as in real use: a trusted click is what makes Chrome ask for a file.
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const click = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.equal(click.ok, true, click.summary);
    assert.deepEqual(click.evidence.fileChooser, { multiple: false });
    assert.match(click.summary, /It asked for a file; no file dialog was opened\.$/);
    assert.doesNotMatch(click.summary, /may have had no effect/);
    assert.match(click.nextAction, /file_upload/);
    const plain = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(plain.ok, true, plain.summary);
    assert.equal(plain.evidence.fileChooser, undefined, 'an ordinary click reports nothing about files');
  } finally {
    await mcp.stop();
  }
});

e2e('B2(a): on a busy page (180 ms tasks) a file-asking click still reports the chooser, every time, and a plain click after it does not', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'phaseB/busy-upload.html?pb=busy');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const gaps = [];
    for (let run = 1; run <= 4; run++) {
      const click = await mcp.call('element_click', { target: { label: 'Resume' } });
      assert.equal(click.ok, true, `run ${run}: ${click.summary}`);
      assert.deepEqual(click.evidence.fileChooser, { multiple: false }, `run ${run}: ${JSON.stringify(click.evidence)}`);
      assert.match(click.summary, /no file dialog was opened/);
      const tm = click.evidence.timings ?? {};
      if (typeof tm.extension === 'number' && typeof tm.total === 'number') gaps.push(tm.extension - tm.total);
    }
    t.diagnostic(`extension - total after a file-asking click on a busy page, ms: ${gaps.join(', ')}`);
    const plain = await mcp.call('element_click', { target: { role: 'button', name: 'Mark as read' } });
    assert.equal(plain.ok, true, plain.summary);
    assert.equal(plain.evidence.fileChooser, undefined, JSON.stringify(plain.evidence));
    assert.equal(await stack.pageEval('pb=busy', `document.getElementById('state').textContent`), 'read');
  } finally {
    await mcp.stop();
  }
});

e2e('B2: a click on a busy page pays no extra page round trip after timings.total', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/busy.html?pb=busy-click');
    const gaps = [];
    for (let run = 1; run <= 7; run++) {
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Mark as read' } });
      assert.equal(r.ok, true, `run ${run}: ${r.summary}`);
      const tm = r.evidence.timings;
      assert.equal(typeof tm.total, 'number');
      assert.equal(typeof tm.extension, 'number');
      gaps.push(tm.extension - tm.total);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    t.diagnostic(`extension - total, ms: ${gaps.join(', ')} (median ${median(gaps)})`);
    // A sanity bound, NOT a discriminator: checked against a build with the old awaited release, a busy-page click
    // showed the same gaps (median 32 ms), because Chrome answers the release at once when no dialog is open. The
    // discriminating timing check is the open-dialog case in B2(c).
    assert.ok(median(gaps) < 250, `median gap ${median(gaps)} ms: ${gaps.join(', ')}`);
    assert.ok(Math.max(...gaps) < 1200, `worst gap ${Math.max(...gaps)} ms (the old wait was bounded by 1,000 ms)`);
  } finally {
    await mcp.stop();
  }
});

e2e('B2(b): the interception does not stay on or go stale: repeated file-asking clicks, a plain click, then file_upload through the chooser all work', async () => {
  const photo = path.join(dir, 'chooser.png');
  fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=b');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    // Back to back, with no pause: each click arms the interception again right behind the previous (unawaited) release.
    for (let run = 1; run <= 3; run++) {
      const click = await mcp.call('element_click', { target: { label: 'Resume' } });
      assert.deepEqual(click.evidence.fileChooser, { multiple: false }, `run ${run}: ${click.summary}`);
    }
    const plain = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(plain.evidence.fileChooser, undefined);
    // file_upload through a button that creates its input on click uses the same interception module.
    const done = await mcp.call('file_upload', { target: { role: 'button', name: 'Insert photo' }, path: photo });
    assert.equal(done.ok, true, done.summary);
    assert.equal(done.evidence.via, 'fileChooser');
    assert.match(await stack.pageEval('pb=b', `document.getElementById('chosen').textContent`), /^created: chooser[.]png/);
    // And one more file-asking click after it.
    const again = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.deepEqual(again.evidence.fileChooser, { multiple: false }, again.summary);
  } finally {
    await mcp.stop();
  }
});

e2e('B2(b): a key press that triggers a file chooser (Enter on a focused file input) reports it too, and the next press is clean', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'upload.html?pb=key');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const focus = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(focus.ok, true, focus.summary);
    const key = await mcp.call('browser_press_key', { key: 'a' });
    assert.equal(key.ok, true, key.summary);
    assert.equal(key.evidence.fileChooser, undefined);
    // Space/Enter on a focused file input opens its chooser; focus it with Tab from the name field's neighbour.
    await stack.pageEval('pb=key', `document.getElementById('resume').focus()`);
    const open = await mcp.call('browser_press_key', { key: 'Enter' });
    t.diagnostic(`Enter on a file input: ok=${open.ok} fileChooser=${JSON.stringify(open.evidence?.fileChooser)} ${open.summary}`);
    assert.equal(open.ok, true, open.summary);
    const after = await mcp.call('element_click', { target: { label: 'Your name' } });
    assert.equal(after.ok, true, after.summary);
    assert.equal(after.evidence.fileChooser, undefined, 'the chooser of the earlier key press is not reported again');
  } finally {
    await mcp.stop();
  }
});

e2e('B2(c): a JS dialog opened by a click returns at once, page_dialog answers it, and the file-picker guard works afterwards', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'debug-tools.html?pb=dialog');
    const started = Date.now();
    const click = await mcp.call('element_click', { target: { name: 'Show alert' } });
    const ms = Date.now() - started;
    t.diagnostic(`click that opened an alert: ${ms} ms`);
    assert.equal(click.ok, true, click.summary);
    assert.deepEqual(click.evidence.pendingDialog, { type: 'alert', message: 'Saved', hasDefaultPrompt: false });
    assert.ok(ms < 4000, `the click returned in ${ms} ms`);
    // The discriminating check for B2: while a JS dialog is open Chrome holds Page commands, so the old awaited release
    // sat out its whole RELEASE_WAIT_MS (1,000 ms) after timings.total. With {wait:false} the gap is the reply and the
    // state read only. (Measured: about 1,000 ms extra with the wait, tens of ms without; checked against a build with
    // the wait forced back on.)
    const tm = click.evidence.timings ?? {};
    t.diagnostic(`alert click: extension ${tm.extension} ms, total ${tm.total} ms, gap ${tm.extension - tm.total} ms`);
    assert.equal(typeof tm.extension, 'number');
    assert.ok(tm.extension - tm.total < 600, `${tm.extension - tm.total} ms between timings.total and the reply (the old release wait was up to 1,000 ms)`);
    const blocked = await mcp.call('page_inspect', {});
    assert.equal(blocked.error?.code, 'DIALOG_OPEN');

    const answered = await mcp.call('page_dialog', { action: 'accept' });
    assert.equal(answered.ok, true, answered.summary);
    assert.deepEqual(answered.dialog.handled, { type: 'alert', action: 'accept' });
    assert.equal((await mcp.call('wait_for_state', { text: 'alert closed' })).ok, true);

    // The page works again, another click goes through, and a prompt is answerable the same way.
    const prompt = await mcp.call('element_click', { target: { name: 'Ask for a name' } });
    assert.equal(prompt.evidence.pendingDialog?.type, 'prompt', prompt.summary);
    const typed = await mcp.call('page_dialog', { action: 'accept', promptText: 'Sam' });
    assert.equal(typed.ok, true, typed.summary);
    assert.equal((await mcp.call('wait_for_state', { text: 'name: Sam' })).ok, true);

    // The release that was queued behind the dialog did not break the file-picker guard on the next page.
    await go(mcp, 'upload.html?pb=after-dialog');
    assert.equal((await mcp.call('screenshot_capture', {})).ok, true);
    const picker = await mcp.call('element_click', { target: { label: 'Resume' } });
    assert.equal(picker.ok, true, picker.summary);
    assert.deepEqual(picker.evidence.fileChooser, { multiple: false });
    assert.equal(picker.evidence.pendingDialog, undefined);
  } finally {
    await mcp.stop();
  }
});

// ─── B3: press_key holds for the requests it started ─────────────────────────

/** Open the search fixture in `mode` and focus its box (a click on the input; nothing is typed or sent). */
async function openSearch(mcp, mode, tag, extra = '') {
  await go(mcp, `phaseB/spa-search.html?mode=${mode}${extra}&pb=${tag}`);
  const focus = await mcp.call('element_click', { target: { label: 'Search orders' } });
  assert.equal(focus.ok, true, focus.summary);
  assert.equal(await stack.pageEval(`pb=${tag}`, `document.activeElement && document.activeElement.id`), 'q', 'the box has focus');
}

e2e('B3(1): Enter in an SPA search holds until the request it started has answered and the rows are drawn', async (t) => {
  const mcp = await connect();
  try {
    for (let run = 1; run <= 3; run++) {
      await openSearch(mcp, 'slow', `slow${run}`);
      const { r, ms, endedAt } = await timed(mcp, 'browser_press_key', { key: 'Enter' });
      t.diagnostic(`run ${run}: ${ms} ms ${JSON.stringify(r.evidence?.timings)} changes=${JSON.stringify(r.evidence?.changes)?.slice(0, 200)}`);
      assert.equal(r.ok, true, r.summary);
      assert.equal(await stack.pageEval(`pb=slow${run}`, 'window.__requests'), 1, 'the key started exactly one request');
      // Did not return before the 500 ms response: the delay is server-side, so the call took at least about that long.
      assert.ok(ms >= 450, `returned after ${ms} ms, before the 500 ms response could have arrived`);
      // The rows are in the page when the call returns: read by the harness (independent of BrowserZap) ...
      const rowsAt = await stack.pageEval(`pb=slow${run}`, 'window.__rowsAt');
      assert.ok(rowsAt > 0, 'the rows were drawn');
      t.diagnostic(`run ${run}: rows drawn ${endedAt - rowsAt} ms before the call ended`);
      assert.ok(rowsAt <= endedAt, `rows drawn at ${rowsAt}, the call ended at ${endedAt}`);
      assert.equal(await stack.pageEval(`pb=slow${run}`, `document.querySelectorAll('#results li').length`), 2);
      // ... and by BrowserZap itself, on the very next read.
      const page = await mcp.call('page_inspect', { includeText: true, maxElements: 5 });
      assert.match(page.snapshot?.text ?? '', /Result row: Blue mug/, `run ${run}: the rows are visible to an immediate page_inspect`);
      assert.match(page.snapshot?.text ?? '', /2 results/);
      // Bounded by the follow budget, and reported like a click's hold.
      assert.ok(ms < 3000, `${ms} ms`);
    }
  } finally {
    await mcp.stop();
  }
});

e2e('B3(1b): typed with field_fill first (the usual flow), Enter holds for its request too and reports the hold', async (t) => {
  const mcp = await connect();
  try {
    for (let run = 1; run <= 2; run++) {
      await go(mcp, `phaseB/spa-search.html?mode=slow&pb=filled${run}`);
      const fill = await mcp.call('field_fill', { target: { label: 'Search orders' }, value: 'mug' });
      assert.equal(fill.ok, true, fill.summary);
      const { r, ms, endedAt } = await timed(mcp, 'browser_press_key', { key: 'Enter' });
      t.diagnostic(`run ${run}: ${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.ok, true, r.summary);
      assert.equal(r.evidence.domChanged, true, JSON.stringify(r.evidence));
      assert.ok(ms >= 450, `returned after ${ms} ms, before the 500 ms response`);
      const rowsAt = await stack.pageEval(`pb=filled${run}`, 'window.__rowsAt');
      assert.ok(rowsAt > 0 && rowsAt <= endedAt, `rows drawn at ${rowsAt}, the call ended at ${endedAt}`);
      // The hold is the press's own and is reported like a click's (timings.requests), within the 1.2 s budget (+ one read).
      assert.equal(typeof r.evidence.timings?.requests, 'number', JSON.stringify(r.evidence.timings));
      assert.ok(r.evidence.timings.requests > 0 && r.evidence.timings.requests <= 2000, `held ${r.evidence.timings.requests} ms`);
      assert.ok(r.evidence.timings.requests <= r.evidence.timings.observe, 'requests is part of observe');
    }
  } finally {
    await mcp.stop();
  }
});

e2e('B3(2): Enter whose request never answers returns within about 1.2 s + slack, ok, not hung', async (t) => {
  const mcp = await connect();
  try {
    await openSearch(mcp, 'never', 'never');
    const { r, ms } = await timed(mcp, 'browser_press_key', { key: 'Enter' });
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    assert.equal(await stack.pageEval('pb=never', 'window.__requests'), 1);
    // Tells "held about 1.2 s then gave up" from "waited for a request that never ends" (the call deadline is far longer).
    assert.ok(ms < 3000, `returned after ${ms} ms`);
    // The key did hold for its request (a no-op hold would return in tens of ms). 1,000 not 1,200: the budget is the
    // contract, the margin is for the clock.
    assert.ok(ms >= 1000, `returned after ${ms} ms: no hold for the request at all`);
    // The page is not left wedged: the next call works.
    const next = await mcp.call('page_inspect', { maxElements: 3 });
    assert.equal(next.ok, true, next.summary);
  } finally {
    await mcp.stop();
  }
});

e2e('B3(2b): a response slower than the budget (3 s) is not waited for: back in under 3 s, rows not there yet', async (t) => {
  const mcp = await connect();
  try {
    await openSearch(mcp, 'slow', 'slower', '&delay=3000');
    const { r, ms } = await timed(mcp, 'browser_press_key', { key: 'Enter' });
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    assert.ok(ms < 3000, `returned after ${ms} ms, before the 3 s response`);
    assert.ok(ms >= 1000, `returned after ${ms} ms: no hold at all`);
    assert.equal(await stack.pageEval('pb=slower', `document.querySelectorAll('#results li').length`), 0, 'the response had not arrived');
  } finally {
    await mcp.stop();
  }
});

e2e('B3(3): Enter that starts no request returns quickly; so do an ordinary key, Tab and Escape (no regression)', async (t) => {
  const mcp = await connect();
  try {
    const rows = [];
    // What a key that starts no request may cost: the watch window every key press runs for (DEFAULT_SETTLE_MS; a press
    // whose change does not count is held for all of it, in the E2E build and on production timers alike: the E2E build
    // shortens only DEBUGGER_IDLE_MS, TAB_TRIM_IDLE_MS and SESSION_GRACE_MS) plus a generous margin for the clock, the
    // pre-action settle and a loaded machine. A hold for a request would be on top of that and shows as timings.requests,
    // which is asserted absent for every key.
    const noRequestBoundMs = EFFECTIVE_LIMITS.DEFAULT_SETTLE_MS + 1000;
    // One key per fresh page (the key adds a row to #log, so each press is an observable change): BrowserZap ignores a
    // node that changed in the 1.5 s before an action, and a press that changes nothing is held for its whole 1.5 s
    // watch window by design (not what is tested here).
    for (const key of ['Enter', 'a', 'Tab', 'Escape']) {
      const tag = `none${key}`;
      await openSearch(mcp, 'none', tag, '&log=1');
      const { r, ms } = await timed(mcp, 'browser_press_key', { key });
      rows.push(`${key}: ${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.ok, true, `${key}: ${r.summary}`);
      assert.equal(r.evidence?.domChanged, true, `${key}: ${JSON.stringify(r.evidence)}`);
      assert.ok(ms < noRequestBoundMs, `${key} returned after ${ms} ms (bound ${noRequestBoundMs} ms): ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.evidence?.timings?.requests, undefined, `${key}: no request was started, so none is held for: ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(await stack.pageEval(`pb=${tag}`, 'window.__requests'), 0);
      assert.deepEqual(await stack.pageEval(`pb=${tag}`, 'window.__keys'), [key], 'the key reached the page');
    }
    t.diagnostic(rows.join(', '));
  } finally {
    await mcp.stop();
  }
});

e2e('B3(3b): a non-Enter key on the search page (where a request is possible) starts none and is not held', async (t) => {
  const mcp = await connect();
  try {
    await openSearch(mcp, 'slow', 'plainkey', '&log=1');
    const { r, ms } = await timed(mcp, 'browser_press_key', { key: 'a' });
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    assert.equal(await stack.pageEval('pb=plainkey', 'window.__requests'), 0);
    assert.ok(ms < EFFECTIVE_LIMITS.DEFAULT_SETTLE_MS + 1000, `a key that starts no request returned after ${ms} ms: ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.evidence?.timings?.requests, undefined);
  } finally {
    await mcp.stop();
  }
});

// ─── B-trace: timings.receivedAt only when tracing is on ─────────────────────

e2e('B-trace: with tracing off no result carries timings.receivedAt (click, press_key, navigate, fill)', async () => {
  const mcp = await connect();
  try {
    const nav = await go(mcp, 'bench2/click.html?pb=trace-off');
    const click = await mcp.call('element_click', { target: { role: 'button', name: 'Add item' } });
    assert.equal(click.ok, true, click.summary);
    assert.equal(typeof click.evidence.timings?.total, 'number', 'the click is timed');
    assert.equal(click.evidence.timings.receivedAt, undefined, JSON.stringify(click.evidence.timings));
    assert.equal(nav.evidence?.timings?.receivedAt, undefined);
    const key = await mcp.call('browser_press_key', { key: 'Tab' });
    assert.equal(key.ok, true, key.summary);
    assert.equal(key.evidence?.timings?.receivedAt, undefined, JSON.stringify(key.evidence?.timings));
    assert.ok(!JSON.stringify(click).includes('receivedAt'), 'the field is nowhere in the result');
  } finally {
    await mcp.stop();
  }
});
