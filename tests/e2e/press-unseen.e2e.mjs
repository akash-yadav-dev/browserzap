/**
 * A press the page swallows before the hit guard sees it (V3-1, 0.9.3): the click is refused as not confirmed
 * (POSTCONDITION_NOT_MET + pressUnseen) when nothing else happened, reported ok when a dialog or a control appeared, and
 * the guard's own false-refusal cases (labels, a click proxy, a shadow root, an icon in a button, under the Stop pill)
 * are never refused. The guard itself, its ids and the moving targets are in hit-guard.e2e.mjs.
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e press-unseen.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * element_click on a page that swallows the press (fixtures/site/v4/) and on the guard fixture (v2/guard.html), checked
 * against the page itself.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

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

function e2e(name, fnOrOptions, maybeFn) {
  const [fn, options] = typeof fnOrOptions === 'function' ? [fnOrOptions, maybeFn ?? {}] : [maybeFn, fnOrOptions];
  test(name, options, async (t) => {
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

const clicksOn = (marker) => stack.pageEval(marker, 'window.__clicks');

// ─── Behaviour: a page that swallows the press before the guard sees it ──────

async function clickOn(mcp, marker, name) {
  const before = (await clicksOn(marker)).length;
  const r = await mcp.call('element_click', { target: { role: 'button', name }, timeoutMs: 3000 });
  const added = (await clicksOn(marker)).slice(before);
  return { r, added };
}
/** V4-2 (bf52f74): an unconfirmed press has its own likely cause and never blames a missing element. */
function assertUnconfirmedWording(r) {
  assert.equal(r.evidence?.likelyCause, 'press_unconfirmed', r.summary);
  assert.doesNotMatch(r.summary, /not on this page/);
  assert.match(r.summary, /no effect that confirms/);
  assert.match(r.nextAction ?? '', /page_inspect/);
}
/** V4-3 (ea47d67): a click that opened a dialog or added a control never also says nothing changed. */
function assertChangedWording(r) {
  assert.ok(r.evidence?.appeared || r.evidence?.changes, `an effect was reported: ${JSON.stringify(r.evidence)}`);
  assert.match(r.summary, /the page changed/);
  assert.doesNotMatch(r.summary, /no page change was observed/);
  assert.equal(r.evidence?.noObservableChange, undefined, 'noObservableChange is absent when a dialog or controls appeared');
}
const describe = ({ r, added }) => `${r.ok ? 'ok' : r.error?.code} unseen=${r.evidence?.pressUnseen} dispatched=${r.evidence?.clickDispatched} added=${JSON.stringify(added)} "${r.summary}"`;

e2e('V3-1: a swallowed press with no visible effect is POSTCONDITION_NOT_MET + pressUnseen, never ok (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-quiet';
  try {
    await go(mcp, `v4/swallow.html?${marker}`);
    for (let i = 0; i < 3; i += 1) {
      for (const name of ['Quiet save', 'Text save']) {
        const out = await clickOn(mcp, marker, name);
        t.diagnostic(`${name} #${i}: ${describe(out)}`);
        // The click event itself still reaches the button (only the press is swallowed): this is the documented
        // false refusal of FIXES-3 ("Risks"): a real click that only changed text is not confirmed.
        assert.equal(out.r.ok, false, `${name}: an unseen press with no effect is never ok`);
        assert.equal(out.r.error.code, 'POSTCONDITION_NOT_MET', out.r.summary);
        assert.equal(out.r.evidence?.pressUnseen, true);
        assert.equal(out.r.evidence?.clickDispatched, true);
        assert.match(out.r.summary, /not confirmed/);
        assertUnconfirmedWording(out.r);
      }
    }
    assert.ok(await stack.pageEval(marker, 'window.__presses') >= 6, 'the presses really arrived (and were swallowed)');
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1: a swallowed press that opened a dialog or added a control is ok + pressUnseen (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-effect';
  try {
    await go(mcp, `v4/swallow.html?${marker}`);
    for (let i = 0; i < 3; i += 1) {
      const dialog = await clickOn(mcp, marker, 'Open dialog');
      t.diagnostic(`Open dialog #${i}: ${describe(dialog)} appeared=${JSON.stringify(dialog.r.evidence?.appeared)}`);
      assert.equal(dialog.r.ok, true, dialog.r.summary);
      assert.equal(dialog.r.evidence?.pressUnseen, true);
      assert.deepEqual(dialog.added, ['dialog']);
      assertChangedWording(dialog.r);
      await stack.pageEval(marker, `document.getElementById('dlg').close()`);
      const add = await clickOn(mcp, marker, 'Add row');
      t.diagnostic(`Add row #${i}: ${describe(add)} changes=${JSON.stringify(add.r.evidence?.changes)}`);
      assert.equal(add.r.ok, true, add.r.summary);
      assert.equal(add.r.evidence?.pressUnseen, true);
      assert.deepEqual(add.added, ['add']);
      assertChangedWording(add.r);
    }
  } finally {
    await mcp.stop();
  }
});

e2e('V3-1: a page that swallows the whole click: refused as not confirmed, and the page did nothing (x3 each)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=swallow-all';
  try {
    await go(mcp, `v4/swallow.html?all=1&${marker}`);
    for (let i = 0; i < 3; i += 1) {
      for (const name of ['Quiet save', 'Add row', 'Open dialog']) {
        const out = await clickOn(mcp, marker, name);
        t.diagnostic(`${name} #${i}: ${describe(out)}`);
        assert.deepEqual(out.added, []);
        assert.equal(out.r.ok, false, `${name}: nothing happened, so never ok`);
        assert.equal(out.r.error.code, 'POSTCONDITION_NOT_MET', out.r.summary);
        assert.equal(out.r.evidence?.pressUnseen, true);
        assertUnconfirmedWording(out.r);
      }
    }
  } finally {
    await mcp.stop();
  }
});

// ─── The guard's false-refusal cases, repeated ───────────────────────────────

e2e('V3-1: labels, a click proxy, a hidden checkbox behind a label, a shadow root, an icon in a button and a button under the Stop pill are never refused (x5)', async (t) => {
  const mcp = await connect();
  const marker = 'v4=guard';
  const counts = { ok: 0, refused: 0, unseenOk: 0 };
  try {
    await go(mcp, `v2/guard.html?${marker}`);
    const cases = [
      [{ role: 'checkbox', name: 'Show hints' }, 'terms'],
      [{ role: 'checkbox', name: 'Dark mode' }, 'dark'],
      [{ role: 'checkbox', name: 'Compact rows' }, 'news'],
      [{ role: 'button', name: 'Save draft' }, 'icon-btn'],
      [{ role: 'button', name: 'Shadow save' }, 'shadow'],
      [{ role: 'button', name: 'Under the pill' }, 'under-pill'],
    ];
    for (let round = 0; round < 5; round += 1) {
      for (const [target, expected] of cases) {
        const before = (await clicksOn(marker)).length;
        const r = await mcp.call('element_click', { target });
        const added = (await clicksOn(marker)).slice(before);
        t.diagnostic(`round ${round} ${target.name}: ${r.ok ? 'ok' : r.error?.code} unseen=${r.evidence?.pressUnseen} ${JSON.stringify(added)}${r.ok ? '' : ` "${r.summary}"`}`);
        if (r.ok) counts.ok += 1; else counts.refused += 1;
        if (r.ok && r.evidence?.pressUnseen) counts.unseenOk += 1;
        assert.equal(r.ok, true, `${target.name}: ${r.summary}`);
        assert.equal(r.evidence?.pressUnseen, undefined, `${target.name}: the guard saw the press`);
        assert.equal(added.length, 1, `${target.name} pressed exactly once: ${JSON.stringify(added)}`);
        assert.ok(added[0].startsWith(expected), `${target.name}: ${JSON.stringify(added)}`);
      }
    }
  } finally {
    t.diagnostic(`counts ${JSON.stringify(counts)}`);
    await mcp.stop();
  }
});
