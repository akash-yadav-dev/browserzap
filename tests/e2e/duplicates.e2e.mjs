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
