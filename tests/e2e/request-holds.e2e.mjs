/**
 * What a click or key press waits for before it returns (0.9.3): the requests it started (an SPA click that draws a lazy
 * panel, a search that Enter submits, an ordinary key that must not be held), the navigation it may start (a form POST,
 * a button that navigates later, a GET-only SPA click that skips the follow), the timings the result reports
 * (`timings.requests`, `prepare`, `extension`) and the fact that `timings.receivedAt` appears only on a traced call.
 * The tracing-ON half is trace.e2e.mjs.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e request-holds.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Time bounds are deliberately generous (a loaded machine); each says what it has to tell apart.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, EFFECTIVE_LIMITS } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

// This file is the tracing-OFF half: an inherited variable would turn it on in the bridge and the MCP server.
delete process.env.BROWSERZAP_TRACE;

let stack;
let base;
let skipReason = null;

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

async function go(mcp, path) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${path}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

/** Time a call as the agent sees it. */
async function timed(mcp, tool, args) {
  const started = Date.now();
  const r = await mcp.call(tool, args);
  return { r, ms: Date.now() - started, startedAt: started, endedAt: Date.now() };
}

e2e('F1: an SPA click with no expect returns with the panel its lazy script draws, and reports timings.requests', async (t) => {
  const mcp = await connect();
  try {
    for (let run = 1; run <= 3; run++) {
      await go(mcp, `bench2/spa.html?fix5=spa${run}`);
      const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load details' } });
      assert.equal(r.ok, true, r.summary);
      const tm = r.evidence.timings ?? {};
      t.diagnostic(`run ${run}: ${JSON.stringify(tm)}`);
      const page = await mcp.call('page_inspect', { includeText: true, maxElements: 5 });
      assert.match(page.snapshot?.text ?? '', /Order details/, `run ${run}: the panel is drawn when the click returns`);
      assert.equal(typeof tm.requests, 'number', 'the hold is reported');
      assert.ok(tm.requests > 0 && tm.requests <= 1250, `requests ${tm.requests} within the 1.2 s follow budget`);
      assert.ok(tm.requests <= tm.observe, 'requests is part of observe');
      assert.equal(tm.follow, undefined, 'a GET-only click still runs no navigation follow');
      // F2/F6 instrumentation on an acting result.
      assert.equal(typeof tm.prepare, 'number');
      assert.equal(typeof tm.extension, 'number');
      assert.ok(tm.prepare <= tm.extension && tm.total <= tm.extension, JSON.stringify(tm));
    }
  } finally {
    await mcp.stop();
  }
});

e2e('F1: a click whose request takes 3 s is held at most about 1.2 s, then returns ok', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'fix5/slow-click.html?fix5=slow');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load slowly' } });
    const ms = Date.now() - started;
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    // The hold is capped at LIMITS.NAVIGATION_FOLLOW_MS (1,200 ms) and the cap is checked after each page read, so a busy
    // machine can overshoot it by one read: 1,484 ms (and 1,985 ms in total) failed a full run (wave 2, A1). The bounds
    // here only have to tell "held about 1.2 s" from "waited for the whole 3 s request".
    assert.ok(r.evidence.timings?.requests <= 2000, `held ${r.evidence.timings?.requests} ms`);
    assert.ok(ms < 3000, `returned after ${ms} ms, before the 3 s request ended`);
    assert.deepEqual(await stack.pageEval('fix5=slow', 'window.__clicks'), ['load'], 'clicked once');
  } finally {
    await mcp.stop();
  }
});

e2e('F1: a click that starts no request is not held and reports no timings.requests', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?fix5=plain');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Add item' } });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.timings?.requests, undefined, JSON.stringify(r.evidence.timings));
  } finally {
    await mcp.stop();
  }
});

e2e('F2/F6: timings.prepare and timings.extension are on acting results only', async () => {
  const mcp = await connect();
  try {
    const nav = await go(mcp, 'bench2/click.html?fix5=timings');
    const nt = nav.evidence?.timings;
    if (nt) assert.ok(typeof nt.extension === 'number' && nt.prepare <= nt.extension, JSON.stringify(nt));
    const tabs = await mcp.call('browser_list_tabs', {});
    assert.equal(tabs.ok, true);
    assert.equal(tabs.evidence?.timings?.prepare, undefined);
    assert.equal(tabs.evidence?.timings?.extension, undefined);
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

// ─── B1 (review fix): only a submitting key holds ────────────────────────────

/** The search fixture with every ordinary key also asking the server, like an autosuggest box (spa-search.html ?onkey=1). */
async function openSuggest(mcp, tag, extra = '') {
  await go(mcp, `phaseB/spa-search.html?mode=slow&onkey=1&pb=${tag}${extra}`);
  const focus = await mcp.call('element_click', { target: { label: 'Search orders' } });
  assert.equal(focus.ok, true, focus.summary);
  assert.equal(await stack.pageEval(`pb=${tag}`, `document.activeElement && document.activeElement.id`), 'q', 'the box has focus');
}

e2e('B1 fix: an ordinary key (a, ArrowDown, Escape) that starts a slow request is NOT held for it', async (t) => {
  const mcp = await connect();
  try {
    const rows = [];
    for (const key of ['a', 'ArrowDown', 'Escape']) {
      const tag = `suggest${key}`;
      // The suggestion request answers after 3 s: a hold (budget ~1.2 s + a page read) would be about 1.5 s or more.
      await openSuggest(mcp, tag, '&delay=3000');
      const { r, ms } = await timed(mcp, 'browser_press_key', { key });
      rows.push(`${key}: ${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.ok, true, `${key}: ${r.summary}`);
      assert.deepEqual(await stack.pageEval(`pb=${tag}`, 'window.__keys'), [key], `${key}: the key reached the page`);
      assert.equal(await stack.pageEval(`pb=${tag}`, 'window.__suggestRequests'), 1, `${key}: the key did start a request`);
      assert.equal(await stack.pageEval(`pb=${tag}`, 'window.__suggestionsAt'), 0, `${key}: and it had not answered when the call returned`);
      // The decisive, load-independent check: the hold reports itself as timings.requests; a plain key has none.
      assert.equal(r.evidence?.timings?.requests, undefined, `${key}: not held for its request: ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.evidence?.domChanged, true, `${key}: the page did react at once (status text): ${JSON.stringify(r.evidence)}`);
      // The same fact as time: well under the 1.2 s hold, which would make it 1.5 s or more (B3(2b) measured 1.54-1.70 s).
      assert.ok(ms < 1100, `${key}: returned after ${ms} ms, like a held key`);
    }
    t.diagnostic(rows.join(' | '));
  } finally {
    await mcp.stop();
  }
});

e2e('B1 fix: on the same autosuggest page Enter still holds for its request, and so do Ctrl+Enter and Shift+Enter', async (t) => {
  const mcp = await connect();
  try {
    const rows = [];
    for (const [key, label] of [['Enter', 'enter'], ['ctrl+Enter', 'ctrlenter'], ['shift+Enter', 'shiftenter']]) {
      const tag = `submit${label}`;
      await openSuggest(mcp, tag);
      const { r, ms, endedAt } = await timed(mcp, 'browser_press_key', { key });
      rows.push(`${key}: ${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
      assert.equal(r.ok, true, `${key}: ${r.summary}`);
      assert.equal(await stack.pageEval(`pb=${tag}`, 'window.__requests'), 1, `${key}: the key started exactly one search`);
      assert.ok(ms >= 450, `${key}: returned after ${ms} ms, before the 500 ms response could have arrived`);
      const rowsAt = await stack.pageEval(`pb=${tag}`, 'window.__rowsAt');
      assert.ok(rowsAt > 0 && rowsAt <= endedAt, `${key}: rows drawn at ${rowsAt}, the call ended at ${endedAt}`);
      assert.equal(await stack.pageEval(`pb=${tag}`, `document.querySelectorAll('#results li').length`), 2, `${key}: the rows are in the page`);
      assert.equal(typeof r.evidence?.timings?.requests, 'number', `${key}: the hold is reported: ${JSON.stringify(r.evidence?.timings)}`);
      assert.ok(r.evidence.timings.requests > 0 && r.evidence.timings.requests <= 2000, `${key}: held ${r.evidence.timings.requests} ms`);
      assert.ok(ms < 3000, `${key}: ${ms} ms`);
    }
    t.diagnostic(rows.join(' | '));
  } finally {
    await mcp.stop();
  }
});

e2e('B1 fix: Ctrl+Enter whose request never answers is bounded like Enter (about 1.2 s + slack), not hung', async (t) => {
  const mcp = await connect();
  try {
    await go(mcp, 'phaseB/spa-search.html?mode=never&pb=ctrlnever');
    const focus = await mcp.call('element_click', { target: { label: 'Search orders' } });
    assert.equal(focus.ok, true, focus.summary);
    const { r, ms } = await timed(mcp, 'browser_press_key', { key: 'ctrl+Enter' });
    t.diagnostic(`${ms} ms ${JSON.stringify(r.evidence?.timings)}`);
    assert.equal(r.ok, true, r.summary);
    assert.equal(await stack.pageEval('pb=ctrlnever', 'window.__requests'), 1);
    assert.ok(ms >= 1000 && ms < 3000, `returned after ${ms} ms`);
    assert.equal((await mcp.call('page_inspect', { maxElements: 3 })).ok, true, 'the page is not wedged');
  } finally {
    await mcp.stop();
  }
});

/** Press Approve on one request in the side panel, the way the person would (as scenarios.e2e.mjs does). */
async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

e2e('B-02: a form POST in a background tab is still followed to the new page', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/post-form.html?t1=post');
    await stack.background('t1=post');
    // A submit is a final action: it asks first (default permissions). Updated by T1b; the approval is not the claim.
    const ask = await mcp.call('element_click', { target: { role: 'button', name: 'Continue' } });
    assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED', ask.summary);
    await approveInPanel(ask.approvalId);
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Continue' }, approvalId: ask.approvalId });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, true, JSON.stringify(r.evidence));
    assert.match(r.page.url, /__count/);
  } finally {
    await mcp.stop();
  }
});

// Was a todo (T1 finding, A4); fixed by a933297 (R1-04, owner N-6: a click that sent a POST is followed).
e2e('A4: a plain button that posts and then navigates 400 ms later is reported as navigated', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/post-form.html?t1=latejs');
    await stack.background('t1=latejs');
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Go to results' } });
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, true, `the click returned navigated:${r.evidence.navigated} on ${r.page?.url}`);
    assert.match(r.page.url, /submit-result/);
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-04/N-6: a GET-only SPA click still skips the navigation follow', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/spa.html?v2=spa');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Load details' } });
    const ms = Date.now() - started;
    assert.equal(r.ok, true, r.summary);
    assert.equal(r.evidence.navigated, false);
    assert.equal(r.evidence.timings?.follow, undefined, `no follow ran: ${JSON.stringify(r.evidence.timings)}`);
    // The proof is `timings.follow` being absent (above). The time bound only catches a long wait, and it has to leave
    // room for a loaded machine: it failed at 1,622 ms in the 0.9.2 release run (wave 2, A1). A follow adds 1.2 s or more.
    assert.ok(ms < 2500, `returned after ${ms} ms`);
  } finally {
    await mcp.stop();
  }
});
