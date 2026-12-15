/**
 * Perf wave 2, Phase C (0.9.3): independent E2E tests for
 *   B1 (review fix)  press_key holds for the requests it started ONLY for a submitting key (Enter, Ctrl+Enter);
 *   C2               a call whose signal was aborted reports CANCELLED, whatever ended it (a closed tab used to surface
 *                    as NO_ACTIVE_TAB);
 *   C3               the "this tab is yours" note on kept tabs that have no engine yet.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e perf-wave2-phaseC.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Written by the test layer, from the 0.9.3 contract, not by the implementer. Time bounds are deliberately generous
 * (a loaded machine); each says what it has to tell apart.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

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

async function go(mcp, page) {
  const r = await mcp.call('browser_navigate', { url: `${base}/${page}` });
  assert.equal(r.ok, true, r.summary);
  return r;
}

async function timed(mcp, tool, args) {
  const started = Date.now();
  const r = await mcp.call(tool, args);
  return { r, ms: Date.now() - started, endedAt: Date.now() };
}

const tabOf = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => { const t = ts.find((x) => (x.url || x.pendingUrl || '').includes(${JSON.stringify(marker)})); return t ? { id: t.id, groupId: t.groupId, active: t.active } : null; })`,
);
const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);
/** True when the BrowserZap engine is already in that tab's isolated world (read without injecting it). */
const hasEngine = (marker) => stack.panelEval(`(async () => {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((x) => (x.url || '').includes(${JSON.stringify(marker)}));
  if (!tab) throw new Error('no tab ${marker}');
  const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => !!globalThis.__browserzapEngine });
  return frame.result;
})()`);

/** The text of every "agent finished" note host on the page, read inside its closed shadow root. */
const notes = (fragment) => stack.overlays(fragment, ({ tree }) => {
  const found = [];
  const walk = (node) => {
    if (node.nodeType === 1 && Object.hasOwn(node.attrs, 'data-browserzap-note')) { found.push(node); return; }
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return found.map((host) => (function collect(node) {
    if (node.nodeType === 3) return node.value;
    return node.children.map(collect).join(' ');
  })(host).replace(/\s+/g, ' ').trim());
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

// ─── C2: a cancelled call reports CANCELLED ──────────────────────────────────

/** Hops between the client sending close-all and the extension acting on it, allowed when judging an ok call (ms). */
const LANDING_MS = 100;

/**
 * The calls the finish interrupts: [name, page, the call, an optional setup call made first and finished before the slow
 * one starts, the delays (ms) after which close-all is sent]. The short delays are the point: a mutant without the C2 change
 * (measured, see artifacts/perf-wave2/log/TESTS-C.md) ends these with NO_ACTIVE_TAB, INTERNAL or PERMISSION_REQUIRED when the
 * finish lands within about 120 ms of the call's start, which is when its tab is being closed under a step that does not
 * look at the abort signal. The long delays cover the calls that sit in a poll or a hold when the finish arrives.
 */
const SLOW_CALLS = [
  ['click on a busy page', 'bench2/busy.html', (mcp) => mcp.call('element_click', { target: { role: 'button', name: 'Mark as read' } }), null, [20, 60, 120]],
  ['click that starts a slow request', 'bench2/spa.html', (mcp) => mcp.call('element_click', { target: { role: 'button', name: 'Load details' } }), null, [20, 45, 120]],
  ['field_fill on a noisy page', 'bench2/noisy.html', (mcp) => mcp.call('field_fill', { target: { label: 'Search orders' }, value: 'mug' }), null, [20, 45, 120]],
  ['key press on a noisy page', 'bench2/noisy.html', (mcp) => mcp.call('browser_press_key', { key: 'Tab' }), null, [20, 45, 120]],
  ['navigate to a slow-loading page', 'bench2/click.html', (mcp) => mcp.call('browser_navigate', { url: `${base}/bench2/slowload.html?c2=nav` }), null, [20, 60, 120, 400]],
  ['navigate to a page that answers after 6 s', 'bench2/click.html', (mcp) => mcp.call('browser_navigate', { url: `${base}/__slow/6000/index.html?c2=slow` }), null, [20, 60, 250]],
  ['click on a target that never appears', 'bench2/click.html', (mcp) => mcp.call('element_click', { target: { role: 'button', name: 'Never appears' }, timeoutMs: 12000 }), null, [150, 500]],
  ['wait_for_state on text that never appears', 'bench2/click.html', (mcp) => mcp.call('wait_for_state', { text: 'This text never appears', timeoutMs: 12000 }), null, [150, 500]],
  ['Enter held for a request that never answers', 'phaseB/spa-search.html?mode=never', (mcp) => mcp.call('browser_press_key', { key: 'Enter' }),
    (mcp) => mcp.call('element_click', { target: { label: 'Search orders' } }), [150, 500]],
];

e2e('C2: close-all while another call of the same session is running ends that call with CANCELLED, every time (nine kinds of call, 25 rounds)', async (t) => {
  const outcomes = [];
  // Every round is judged before the test fails, so one run shows how many of the rounds ended with another code.
  const wrong = [];
  // Rounds in which the call had already finished by itself before close-all could land: nothing was left to cancel.
  const finishedFirst = [];
  const mcp = await connect();
  let round = 0;
  try {
    for (const [kind, page, start, setup, delays] of SLOW_CALLS) {
      for (const delay of delays) {
        const marker = `c2=r${round}`;
        // Each round is a new task in the same session (the finish ended the last one): a fresh main tab, a helper beside it.
        const nav = await mcp.call('browser_navigate', { url: `${base}/${page}${page.includes('?') ? '&' : '?'}${marker}` });
        assert.equal(nav.ok, true, `round ${round} (${kind} @${delay} ms): the navigation that starts the round failed: ${nav.summary}`);
        assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}-helper` })).ok, true);
        const list = await mcp.call('browser_list_tabs', {});
        const main = list.tabs.find((tab) => tab.role === 'main');
        assert.ok(main, 'a main tab');
        assert.equal((await mcp.call('browser_switch_tab', { tabId: main.id })).ok, true);
        if (setup) assert.equal((await setup(mcp)).ok, true, 'setup call');
        let ended = null;
        const callStarted = Date.now();
        const slow = start(mcp).then((r) => { ended = Date.now(); return r; });
        await sleep(delay);
        const finishSentAt = Date.now();
        let finishAnsweredAt = 0;
        const finish = mcp.call('browser_close_tab', { all: true }).then((r) => { finishAnsweredAt = Date.now(); return r; });
        const [s, f] = await Promise.all([slow, finish]);
        const code = s.ok ? 'ok' : s.error?.code;
        outcomes.push(`r${round} ${kind} @${delay} ms: ${code} after ${(ended ?? Date.now()) - callStarted} ms (close-all sent at +${finishSentAt - callStarted}, answered at +${finishAnsweredAt - callStarted}; timings ${JSON.stringify(s.evidence?.timings ?? null)})`);
        assert.equal(f.ok, true, `${kind}: ${f.summary}`);
        // A call that came back ok is only excused when it had really finished before close-all landed: its result was
        // already in before close-all was sent, or everything but the assembly of the result (timings.conclude) was done by
        // then, give or take the hops from the client to the extension (LANDING_MS; measured sent-to-landing is a few ms).
        // Anything else that is not CANCELLED, ok or not, is wrong.
        const wallMs = (ended ?? Date.now()) - callStarted;
        const sentMs = finishSentAt - callStarted;
        const workDoneMs = wallMs - (Number(s.evidence?.timings?.conclude) || 0);
        if (s.ok && (wallMs <= sentMs || workDoneMs <= sentMs + LANDING_MS) && (ended ?? Infinity) <= finishAnsweredAt) {
          finishedFirst.push(`round ${round} (${kind} @${delay} ms): ok after ${wallMs} ms, close-all sent at +${sentMs} ms, work done at about +${workDoneMs} ms`);
        } else if (s.ok || s.error?.code !== 'CANCELLED') {
          wrong.push(`round ${round} (${kind} @${delay} ms): ${code}: ${s.summary}`);
        }
        assert.ok((ended ?? Date.now()) - callStarted < 8000, 'it ended with the finish, not at its own bound');
        await until(async () => (await tabsWith(marker)) === 0, { what: 'every tab of the session closed' });
        round += 1;
      }
    }
    assert.deepEqual(wrong, [], `${wrong.length} of ${round} rounds did not end with CANCELLED`);
    // The test must still be about cancelling: at most one round in five may be one where the call won the race.
    assert.ok(finishedFirst.length <= Math.floor(round / 5), `${finishedFirst.length} of ${round} rounds finished before close-all landed, too few real rounds: ${finishedFirst.join('; ')}`);
    assert.ok(round - finishedFirst.length >= 20, `only ${round - finishedFirst.length} real rounds`);
  } finally {
    t.diagnostic(outcomes.join('\n'));
    if (finishedFirst.length) t.diagnostic(`skipped (finished before close-all landed): ${finishedFirst.join('; ')}`);
    await mcp.stop();
  }
});

e2e('C2: a call that is NOT cancelled keeps its own error code (an unknown target is still TARGET_NOT_FOUND, not CANCELLED)', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?c2=plain');
    const miss = await mcp.call('element_click', { target: { role: 'button', name: 'Never appears' }, timeoutMs: 1500 });
    assert.equal(miss.ok, false);
    assert.equal(miss.error.code, 'TARGET_NOT_FOUND', miss.summary);
    const wait = await mcp.call('wait_for_state', { text: 'This text never appears', timeoutMs: 1500 });
    assert.equal(wait.ok, false);
    assert.notEqual(wait.error.code, 'CANCELLED', wait.summary);
    const bad = await mcp.call('element_click', { target: { ref: 'e999999' }, timeoutMs: 1500 });
    assert.equal(bad.ok, false);
    assert.notEqual(bad.error.code, 'CANCELLED', bad.summary);
  } finally {
    await mcp.stop();
  }
});

// ─── C3: the finished note on kept tabs with no engine ───────────────────────

e2e('C3: a helper tab nobody inspected (no engine in it), dragged out by the person, shows exactly one finished note after close-all, and keeps it', async (t) => {
  for (let run = 1; run <= 3; run += 1) {
    const mcp = await connect();
    const marker = `c3=drag${run}`;
    try {
      await go(mcp, `bench2/click.html?c3=dragmain${run}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
      const helper = await tabOf(marker);
      await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((x) => x.status)`)) === 'complete', { what: 'helper loaded' });
      const engine = await hasEngine(marker);
      t.diagnostic(`run ${run}: engine in the helper before the finish: ${engine}`);
      await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
      const r = await mcp.call('browser_close_tab', { all: true });
      assert.equal(r.ok, true, r.summary);
      assert.equal(r.kept, 1, r.summary);
      assert.deepEqual(r.keptTabIds, [helper.id]);
      await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
      const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note', timeout: 5000 });
      assert.equal(shown.length, 1, `exactly one note host: ${JSON.stringify(shown)}`);
      assert.match(shown[0], /agent finished/i);
      assert.match(shown[0], /this tab is yours/i);
      // And it stays: nothing queued behind the show takes it down again.
      await sleep(1500);
      assert.equal((await notes(marker)).length, 1, 'the note is still there 1.5 s later');
    } finally {
      await mcp.stop();
      await stack.closePage(marker).catch(() => {});
      await stack.closePage(`c3=dragmain${run}`).catch(() => {});
    }
  }
});

e2e('C3: a tab the person shared and the agent never touched (no engine in it) shows the finished note after close-all', async (t) => {
  const marker = 'c3=shared';
  const tabId = await stack.panelEval(`chrome.tabs.create({ url: ${JSON.stringify(`${base}/bench2/helper.html?${marker}`)}, active: true }).then((x) => x.id)`);
  await until(async () => (await stack.panelEval(`chrome.tabs.get(${tabId}).then((x) => x.status)`)) === 'complete', { what: "the person's tab" });
  const bg = (type, data = {}) => stack.panelEval(`chrome.runtime.sendMessage(${JSON.stringify({ source: 'sidepanel', type, ...data })})`);
  assert.equal((await bg('share_tab', { tabId, share: true })).ok, true);
  const mcp = await connect();
  try {
    await go(mcp, 'bench2/click.html?c3=sharedmain');
    t.diagnostic(`engine in the shared tab before the finish: ${await hasEngine(marker)}`);
    const r = await mcp.call('browser_close_tab', { all: true });
    assert.equal(r.ok, true, r.summary);
    assert.ok(r.keptTabIds.includes(tabId), `the shared tab is kept: ${JSON.stringify(r.keptTabIds)}`);
    await stack.panelEval(`chrome.tabs.update(${tabId}, { active: true })`);
    const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note on the shared tab', timeout: 6000 });
    assert.equal(shown.length, 1, JSON.stringify(shown));
    assert.match(shown[0], /this tab is yours/i);
    await sleep(1200);
    assert.equal((await notes(marker)).length, 1, 'still there');
  } finally {
    await mcp.stop();
    await stack.closePage(marker).catch(() => {});
    await stack.closePage('c3=sharedmain').catch(() => {});
  }
});

e2e('C3: the same dragged-out helper at SESSION END (not close-all) gets the note too', async (t) => {
  const mcp = await connect();
  const marker = 'c3=endhelper';
  try {
    await go(mcp, 'bench2/click.html?c3=endmain');
    assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?${marker}` })).ok, true);
    const helper = await tabOf(marker);
    await until(async () => (await stack.panelEval(`chrome.tabs.get(${helper.id}).then((x) => x.status)`)) === 'complete', { what: 'helper loaded' });
    t.diagnostic(`engine in the helper before the end: ${await hasEngine(marker)}`);
    await stack.panelEval(`chrome.tabs.ungroup(${helper.id})`);
    await mcp.stop();
    await stack.panelEval(`chrome.tabs.update(${helper.id}, { active: true })`);
    const shown = await until(async () => { const n = await notes(marker); return n.length ? n : null; }, { what: 'the finished note after session end', timeout: 8000 });
    assert.equal(shown.length, 1, JSON.stringify(shown));
    assert.match(shown[0], /this tab is yours/i);
    assert.equal(await tabsWith(marker), 1, 'a tab the person took is never closed');
  } finally {
    await mcp.stop();
    await stack.closePage(marker).catch(() => {});
    await stack.closePage('c3=endmain').catch(() => {});
  }
});
