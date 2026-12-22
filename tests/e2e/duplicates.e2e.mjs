/**
 * Duplicate-content targeting in real Chromium (fixtures/site/duplicates.html).
 *
 *   npm run build && npm run test:e2e
 *
 * Each case names one element among look-alikes and checks, from the page's
 * own click log, that exactly that element was hit. tests/e2e/duplicates.mjs
 * runs the same page against Playwright MCP and Chrome DevTools MCP.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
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

const call = (tool, args) => mcp.call(tool, args);
const clicks = async () => JSON.parse(await stack.pageEval('duplicates.html', 'JSON.stringify(window.__clicks)'));
const value = (id) => stack.pageEval('duplicates.html', `document.getElementById('${id}').value`);
const open = async (query = '') => {
  const r = await call('browser_navigate', { url: `${base}/duplicates.html${query}` });
  assert.equal(r.ok, true, r.summary);
};

async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

async function clickApproving(target, expect) {
  let r = await call('element_click', { target, ...(expect ? { expect } : {}) });
  if (r.error?.code === 'USER_CONFIRMATION_REQUIRED') {
    await approveInPanel(r.approvalId);
    r = await call('element_click', { target, approvalId: r.approvalId, ...(expect ? { expect } : {}) });
  }
  return r;
}

e2e('cards: "Add to cart" within "Trail Runner 17" hits that card, not "17 Pro" or "1"', async () => {
  await open();
  // The click itself waits for the page's own click log to name that card.
  const r = await call('element_click', {
    target: { role: 'button', name: 'Add to cart', within: 'Trail Runner 17' },
    expect: { text: 'add-trail-runner-17' },
  });
  assert.equal(r.ok, true, r.summary);
  assert.deepEqual(await clicks(), ['add-trail-runner-17']);
});

e2e('div-only cards are named by their title: "Choose plan" within "Pro" skips "Pro Max"', async () => {
  await open();
  const r = await call('element_click', {
    target: { role: 'button', name: 'Choose plan', within: 'Pro' },
    expect: { text: 'plan-pro' },
  });
  assert.equal(r.ok, true, r.summary);
  assert.equal(r.element.context, 'Pro');
  assert.deepEqual(await clicks(), ['plan-pro']);
});

e2e('table rows are named by their first cell: "Edit" within "Jordan Lee" (row 237) skips "Jordan Leeds"', async () => {
  await open();
  const r = await call('element_click', {
    target: { role: 'button', name: 'Edit', within: 'Jordan Lee' },
    expect: { text: 'edit-jordan-lee' },
  });
  assert.equal(r.ok, true, r.summary);
  assert.deepEqual(await clicks(), ['edit-jordan-lee']);
  // The table's own heading still scopes the whole table.
  const all = await call('element_click', { target: { role: 'button', name: 'Edit', within: 'Team members' } });
  assert.equal(all.error.code, 'TARGET_AMBIGUOUS');
});

e2e('ambiguity lists enough candidates to choose from, each with its row or card', async () => {
  await open();
  const cards = await call('element_click', { target: { role: 'button', name: 'Add to cart' } });
  assert.equal(cards.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(cards.candidates.length, 41, 'all 41 cards are listed');
  const pick = cards.candidates.find((c) => c.context === 'Trail Runner 17');
  assert.ok(pick, 'the intended card is among the candidates, by name');
  assert.equal((await call('element_click', { target: { ref: pick.ref }, expect: { text: 'add-trail-runner-17' } })).ok, true);

  const rows = await call('element_click', { target: { role: 'button', name: 'Edit' } });
  assert.equal(rows.candidates.length, 50, 'capped at 50');
  assert.match(rows.summary, /The first 50 are listed/);
  assert.deepEqual(await clicks(), ['add-trail-runner-17'], 'ambiguity never clicks');
});

e2e('identical labels in two forms: fill by label within the fieldset', async () => {
  await open();
  assert.equal((await call('field_fill', { target: { label: 'Email', within: 'Account' }, value: 'acct@example.invalid' })).ok, true);
  assert.equal((await call('field_fill', { target: { label: 'City', within: 'Shipping address' }, value: 'Porto' })).ok, true);
  assert.equal(await value('account-email'), 'acct@example.invalid');
  assert.equal(await value('newsletter-email'), '');
  assert.equal(await value('shipping-city'), 'Porto');
  assert.equal(await value('billing-city'), '');
  const bare = await call('field_fill', { target: { label: 'Email' }, value: 'x@example.invalid' });
  assert.equal(bare.error.code, 'TARGET_AMBIGUOUS');
});

e2e('shadow DOM: "Apply" within "Summer sale" reaches the second widget only', async () => {
  await open();
  const r = await clickApproving({ role: 'button', name: 'Apply', within: 'Summer sale' }, { text: 'coupon-summer' });
  assert.equal(r.ok, true, r.summary);
  assert.deepEqual(await clicks(), ['coupon-summer']);
});

e2e('open modal: only its controls are candidates and listed; the background "Confirm" is not', async () => {
  await open('?modal=1');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal.name, 'Archive 3 files?');
  assert.ok(snap.snapshot.modal.outside > 600);
  assert.deepEqual(snap.snapshot.elements.map((e) => e.name), ['Cancel', 'Confirm']);
  assert.match(snap.summary, /modal dialog/);
  const r = await clickApproving({ role: 'button', name: 'Confirm' }, { text: 'modal-confirm' });
  assert.equal(r.ok, true, r.summary);
  assert.deepEqual(await clicks(), ['modal-confirm']);
});

e2e('same name, different roles; hidden duplicates; icon buttons by accessible name', async () => {
  await open();
  assert.equal((await call('element_click', { target: { role: 'button', name: 'Settings' }, expect: { text: 'btn-settings' } })).ok, true);
  assert.equal((await call('element_click', { target: { name: 'Download report' }, expect: { text: 'report-visible' } })).ok, true);
  assert.equal((await call('element_click', { target: { name: 'Dismiss: New login' }, expect: { text: 'dismiss-login' } })).ok, true);
  assert.deepEqual(await clicks(), ['btn-settings', 'report-visible', 'dismiss-login']);
  const bareSettings = await call('element_click', { target: { name: 'Settings' } });
  assert.equal(bareSettings.error.code, 'TARGET_AMBIGUOUS', 'link and button named "Settings" without a role');
});

e2e('page_inspect within: a 700-control page shrinks to one row', async () => {
  await open();
  const full = await call('page_inspect', { includeText: false });
  const row = await call('page_inspect', { includeText: false, within: 'Jordan Lee' });
  assert.equal(row.ok, true, row.summary);
  assert.deepEqual(row.snapshot.elements.map((e) => e.name), ['Edit', 'Remove']);
  assert.ok(JSON.stringify(row).length * 10 < JSON.stringify(full).length, 'scoped snapshot is >10× smaller than the default one');
  const none = await call('page_inspect', { includeText: false, within: 'Nobody Here' });
  assert.equal(none.snapshot.elements.length, 0);
  assert.match(none.snapshot.limits.note, /No visible controls/);
});

// ─── A failing lookup measures only the near misses (R2-05, 0.9.3) ─────────────

{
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

/**
 * Run `func(...args)` in the extension's isolated world of the first tab whose URL contains `marker`: the world the
 * page engine lives in. `func` is source text of a function expression.
 */
async function inEngineWorld(marker, func, args = []) {
  return stack.panelEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((x) => (x.url || '').includes(${JSON.stringify(marker)}));
    if (!tab) throw new Error('no tab ${marker}');
    if (!(await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => !!globalThis.__browserzapEngine }))[0].result) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ['engine.js'] });
    }
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: ${func}, args: ${JSON.stringify(args)} });
    return frame.result;
  })()`);
}
const engineOp = (marker, op, args = {}) =>
  inEngineWorld(marker, '(op, args) => globalThis.__browserzapEngine.run(op, args)', [op, args]);

const SPY = `() => {
  const g = globalThis;
  g.__v3Measured = [];
  if (g.__v3Spied) return true;
  g.__v3Spied = true;
  for (const key of ['checkVisibility', 'getBoundingClientRect']) {
    const original = Element.prototype[key];
    Element.prototype[key] = function (...a) { if (g.__v3Measured) g.__v3Measured.push((this.textContent || '').trim()); return original.apply(this, a); };
  }
  return true;
}`;

e2e('R2-05 engine: a failing lookup on 2 000 controls measures only the near misses, and lists the visible ones in order', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v3/near-miss.html?v3=near');
    await engineOp('v3=near', 'resolve', { target: { role: 'button', name: 'Item 1' }, purpose: 'click' });
    await inEngineWorld('v3=near', SPY);
    const miss = await engineOp('v3=near', 'resolve', { target: { role: 'button', name: 'Submit ord' }, purpose: 'click' });
    const measured = await inEngineWorld('v3=near', '() => { const m = globalThis.__v3Measured; globalThis.__v3Measured = null; return m; }');
    assert.equal(miss.ok, false);
    assert.equal(miss.code, 'TARGET_NOT_FOUND', JSON.stringify(miss));
    assert.deepEqual((miss.candidates ?? []).map((c) => c.name), ['Submit order', 'Submit order B', 'Submit order D'],
      'visible near misses, in DOM order');
    const items = measured.filter((name) => /^Item \d+$/.test(name));
    assert.equal(items.length, 0, `no "Item" button measured (${items.length} of ${measured.length} measurements)`);
  } finally {
    await mcp.stop();
  }
});
}

// ─── Wrong clicks under the matching and fail-fast rules (A8, A9, R1-15, 0.9.3) ───

{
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

e2e('A8: a container name clipped at 60 characters resolves by prefix, and a shared prefix is still ambiguous', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/clipped.html?t1=clip');
    const seen = await mcp.call('page_inspect', {});
    assert.equal(seen.ok, true);
    const text = JSON.stringify(seen);
    const us = text.match(/"(Quarterly infrastructure maintenance window for the America[^"]*…)"/)?.[1];
    const eu = text.match(/"(Quarterly infrastructure maintenance window for the Europ[^"]*…)"/)?.[1];
    assert.ok(us, 'page_inspect shows the American section clipped with "…"');
    assert.ok(eu, 'page_inspect shows the European sections clipped with "…"');
    const ok = await mcp.call('element_click', { target: { role: 'button', name: 'Edit', within: us } });
    assert.equal(ok.ok, true, ok.summary);
    assert.equal(await stack.pageEval('t1=clip', `document.getElementById('log').textContent`), 'edit-us');
    // Two sections share the clipped European prefix: exactly one match is still required.
    const amb = await mcp.call('element_click', { target: { role: 'button', name: 'Edit', within: eu }, timeoutMs: 1500 });
    assert.equal(amb.ok, false, 'a clipped prefix shared by two containers is not guessed');
    assert.equal(amb.error.code, 'TARGET_AMBIGUOUS', amb.summary);
    assert.equal(await stack.pageEval('t1=clip', `document.getElementById('log').textContent`), 'edit-us', 'nothing else was clicked');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a near-miss name fails fast and never clicks the near miss (A9)', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=nearmiss');
    const started = Date.now();
    const r = await mcp.call('element_click', { target: { role: 'button', name: 'Sav' } });
    const ms = Date.now() - started;
    assert.equal(r.ok, false, r.summary);
    assert.equal(r.error.code, 'TARGET_NOT_FOUND', r.summary);
    assert.ok(ms < 4000, `failed after ${ms} ms (fail fast on a quiet page)`);
    const typo = await mcp.call('element_click', { target: { role: 'button', name: 'Svae draft' } });
    assert.equal(typo.ok, false, typo.summary);
    assert.deepEqual(await clicksOn('t1=nearmiss'), [], 'neither Save nor Save draft was clicked');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a clipped name shared by two controls is ambiguous; a unique clipped name clicks only its own', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=clipname');
    const amb = await mcp.call('element_click', { target: { role: 'button', name: 'Open the quarterly report for the …' } });
    assert.equal(amb.ok, false, amb.summary);
    assert.equal(amb.error.code, 'TARGET_AMBIGUOUS', amb.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), [], 'nothing clicked on ambiguity');
    const one = await mcp.call('element_click', { target: { role: 'button', name: 'Open the quarterly report for the North…' } });
    assert.equal(one.ok, true, one.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), ['north']);
    // A short clipped prefix is not a wildcard (A8: prefix match needs >= 12 characters before the ellipsis).
    const short = await mcp.call('element_click', { target: { role: 'button', name: 'Sa…' }, timeoutMs: 1500 });
    assert.equal(short.ok, false, short.summary);
    assert.deepEqual(await clicksOn('t1=clipname'), ['north'], 'the short prefix clicked nothing');
  } finally {
    await mcp.stop();
  }
});

e2e('wrong clicks: a ref whose element was replaced in place never clicks the replacement', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/wrong.html?t1=swap');
    const snap = await mcp.call('page_inspect', { includeText: false });
    const archiveRef = snap.snapshot.elements.find((e) => e.name === 'Archive')?.ref;
    assert.ok(archiveRef, 'Archive has a ref');
    assert.equal((await mcp.call('element_click', { target: { role: 'button', name: 'Swap in place' } })).ok, true);
    const stale = await mcp.call('element_click', { target: { ref: archiveRef }, timeoutMs: 1500 });
    assert.equal(stale.ok, false, `the old ref clicked something: ${stale.summary}`);
    assert.deepEqual(await clicksOn('t1=swap'), ['do-swap'], 'Delete forever was never clicked');
  } finally {
    await mcp.stop();
  }
});

e2e('V2 R1-15: a button whose value is changed by script is found by its new name right after a cached lookup', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'v2/value-name.html?v2=value');
    const first = await mcp.call('element_click', { target: { role: 'button', name: 'Start timer' } });
    assert.equal(first.ok, true, first.summary);
    await stack.pageEval('v2=value', "document.getElementById('toggle').value = 'Stop timer'");
    const second = await mcp.call('element_click', { target: { role: 'button', name: 'Stop timer' }, timeoutMs: 2000 });
    assert.equal(second.ok, true, second.summary);
    const stale = await mcp.call('element_click', { target: { role: 'button', name: 'Start timer' }, timeoutMs: 1000 });
    assert.equal(stale.ok, false, 'the old name no longer matches');
    assert.deepEqual(await stack.pageEval('v2=value', 'window.__clicks'), ['Start timer', 'Stop timer']);
  } finally {
    await mcp.stop();
  }
});
}
