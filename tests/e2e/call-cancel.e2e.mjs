/**
 * A call that is cancelled reports CANCELLED, whatever ended it (0.9.3): close-all while another call of the same session
 * is running (nine kinds of call, a closed tab used to surface as NO_ACTIVE_TAB, INTERNAL or PERMISSION_REQUIRED), and a
 * call that is not cancelled keeps its own error code.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e call-cancel.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Time bounds are deliberately generous (a loaded machine); each says what it has to tell apart.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until, sleep } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

// An inherited variable would turn tracing on in the bridge and the MCP server; nothing here depends on it.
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

const tabsWith = (marker) => stack.panelEval(
  `chrome.tabs.query({}).then((ts) => ts.filter((t) => (t.url || t.pendingUrl || '').includes(${JSON.stringify(marker)})).length)`,
);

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

e2e('V2 R1-08: close-all while a call is in flight cancels it, and a tab opened during the finish is never orphaned', async (t) => {
  for (let round = 0; round < 3; round += 1) {
    const mcp = await connect();
    try {
      await go(mcp, `bench2/click.html?v2=fin${round}`);
      assert.equal((await mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?v2=fin${round}-helper` })).ok, true);
      const slow = mcp.call('element_click', { target: { role: 'button', name: 'Never appears' }, timeoutMs: 12000 });
      await sleep(400);
      const started = Date.now();
      const finish = mcp.call('browser_close_tab', { all: true });
      await sleep(20);
      const late = mcp.call('browser_new_tab', { url: `${base}/bench2/helper.html?v2=fin${round}-late` });
      const [s, f, l] = await Promise.all([slow, finish, late]);
      t.diagnostic(`round ${round}: slow ${s.ok ? 'ok' : s.error?.code} after ${Date.now() - started} ms; finish closed ${f.closed} kept ${f.kept}; late ${l.ok ? 'ok' : l.error?.code}`);
      assert.equal(f.ok, true, f.summary);
      assert.equal(f.finished, true);
      assert.equal(s.ok, false, 'the in-flight click did not succeed');
      assert.ok(['CANCELLED', 'TARGET_NOT_FOUND'].includes(s.error?.code), s.summary);
      assert.ok(Date.now() - started < 8000, 'the in-flight call ended with the finish, not at its own 12 s bound');
      await until(async () => (await tabsWith(`v2=fin${round}-helper`)) === 0, { what: 'helper closed by the finish' });
      // The tab opened during the finish belongs to the next task, so the next finish closes it.
      const again = await mcp.call('browser_close_tab', { all: true });
      assert.equal(again.ok, true, again.summary);
      await until(async () => (await tabsWith(`v2=fin${round}`)) === 0, { what: 'no tab of this session left open (no orphan)' });
    } finally {
      await mcp.stop();
    }
  }
});
