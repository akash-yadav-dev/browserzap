/**
 * Clickable non-semantic targets, ambiguous waits and injected long-polls in
 * real Chromium (defects D-30, D-31, D-32).
 *
 *   npm run build && npm run test:e2e
 *
 * A React admin app lists accounts as <tr>/<div> rows with a JS click handler
 * and `cursor: pointer` and no role at all; a login form has two textboxes; and
 * antivirus web protection injects a long-poll that never finishes. Every
 * assertion is checked against the page itself, not only against the result.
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
const page = (fragment, expression) => stack.pageEval(fragment, expression);
const go = async (file) => {
  const result = await call('browser_navigate', { url: `${base}/${file}` });
  assert.equal(result.ok, true, `navigate ${file}: ${result.summary}`);
  return result;
};

/** Press Approve on one specific request, the way the user would. */
async function approveInPanel(approvalId) {
  const selector = `.approval-btn[data-decision="approve"][data-approval="${approvalId}"]`;
  await until(() => stack.panelEval(`!!document.querySelector('${selector}')`), { what: 'approval prompt in side panel' });
  await stack.panelEval(`document.querySelector('${selector}').click()`);
}

e2e('page_inspect lists a pointer-cursor <tr> as a clickable region, and clicking its cell text selects it', async () => {
  await go('account-picker.html');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.ok, true, snap.summary);

  const rows = snap.snapshot.elements.filter((e) => e.role === 'clickable' && e.context === 'Search results');
  assert.equal(rows.length, 3, `three clickable rows, got ${JSON.stringify(rows)}`);
  const row = rows.find((e) => e.name.includes('AP-10172'));
  assert.ok(row, 'the AP-10172 row is listed');
  assert.match(row.name, /AP-10172 Jordan Lee/, 'the name is the row\'s visible text');
  assert.equal(row.context, 'Search results', 'the table caption names the container');
  assert.equal(snap.snapshot.counts.clickable, 4, 'three rows plus the destructive div');

  // D-26: while the dialog is open the clickable div behind it is not reachable...
  const outside = await call('element_click', { target: { text: 'Outside clickable' }, timeoutMs: 400 });
  assert.equal(outside.error?.code, 'TARGET_NOT_FOUND', 'nothing behind the modal is targetable');
  assert.equal(await page('account-picker.html', `document.getElementById('outside-log').textContent`), 'Outside log empty');

  // ...but a cell inside a clickable row resolves to the row, and the click lands.
  const click = await call('element_click', { target: { text: 'AP-10172' }, expect: { text: 'Selected: AP-10172' } });
  assert.equal(click.ok, true, click.summary);
  assert.equal(click.element.role, 'clickable');
  assert.equal(await page('account-picker.html', `document.getElementById('selection-log').textContent`), 'Selected: AP-10172');
  assert.equal(await page('account-picker.html', `document.querySelector('tr[aria-selected="true"]').getAttribute('data-account')`), 'AP-10172');
});

e2e('a text shared by two clickable rows is TARGET_AMBIGUOUS and clicks nothing', async () => {
  await go('account-picker.html');
  const r = await call('element_click', { target: { text: 'Review' } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(r.state, 'ambiguous');
  assert.equal(r.candidates.length, 2, JSON.stringify(r.candidates));
  for (const c of r.candidates) assert.equal(c.role, 'clickable');
  assert.equal(await page('account-picker.html', `document.getElementById('selection-log').textContent`), 'Nothing selected',
    'an ambiguous request clicked nothing');
  // Scoping by the row's own text is the deterministic way through.
  const scoped = await call('element_click', { target: { text: 'AP-10188' }, expect: { text: 'Selected: AP-10188' } });
  assert.equal(scoped.ok, true, scoped.summary);
  assert.equal(await page('account-picker.html', `document.getElementById('selection-log').textContent`), 'Selected: AP-10188');
});

e2e('a destructive clickable div needs the same approval as a button', async () => {
  await go('account-picker.html');
  const ask = await call('element_click', { target: { text: 'Delete selected account' } });
  assert.equal(ask.ok, false);
  assert.equal(ask.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(ask.state, 'needs_user');
  assert.ok(ask.approvalId);
  assert.equal(await page('account-picker.html', `document.getElementById('delete-log').textContent`), 'Delete not pressed');

  await approveInPanel(ask.approvalId);
  const clicked = await call('element_click', {
    target: { text: 'Delete selected account' },
    approvalId: ask.approvalId,
    expect: { text: 'Delete pressed for' },
  });
  assert.equal(clicked.ok, true, clicked.summary);
  assert.equal(clicked.evidence.risk, 'destructive');
  assert.match(await page('account-picker.html', `document.getElementById('delete-log').textContent`), /^Delete pressed for/);
});

e2e('wait_for_state with a target matching two fields is TARGET_AMBIGUOUS at once, not TIMEOUT', async () => {
  await go('two-fields.html');
  const started = Date.now();
  const r = await call('wait_for_state', { target: { role: 'textbox' }, timeoutMs: 8000 });
  const took = Date.now() - started;
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(r.state, 'ambiguous');
  assert.equal(r.candidates.length, 2, JSON.stringify(r.candidates));
  assert.ok(took < 3000, `answered in ${took} ms, well under the 8 s timeout`);
  assert.match(r.summary, /Nothing was done/);

  // Naming one field is the fix, and it still waits/answers normally.
  const one = await call('wait_for_state', { target: { label: 'Email' } });
  assert.equal(one.ok, true, one.summary);
});

e2e('an injected long-poll that never finishes is not blamed for a slow page', async () => {
  await go('longpoll.html');
  // The page really did start the connection; the fixture server holds it open.
  assert.equal(await page('longpoll.html', `document.getElementById('poll-log').textContent`), 'Long-poll started');
  const r = await call('element_click', { target: { name: 'No such button' }, timeoutMs: 2000 });
  assert.equal(r.error.code, 'TARGET_NOT_FOUND');
  assert.notEqual(r.evidence.likelyCause, 'server_slow', JSON.stringify(r.evidence));
  assert.equal(r.evidence.pendingRequests, 0, 'the long-poll is not a pending request the page waits on');
  assert.equal(JSON.stringify(r.evidence).includes('longpooling'), false);
  assert.equal(String(r.summary).includes('server is slow'), false);
});

e2e('exact text in a row nothing marks as clickable selects the row (D-33)', async () => {
  await go('plain-rows.html');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.elements.filter((e) => e.role === 'clickable').length, 0,
    'nothing in the DOM marks these rows, so they are not listed');

  // The ID cell's own text, next to its badge: the click lands on the row.
  const click = await call('element_click', { target: { text: 'AP-10172' }, expect: { text: 'Selected: AP-10172' } });
  assert.equal(click.ok, true, click.summary);
  assert.equal(click.element.role, 'clickable');
  assert.match(click.element.name, /AP-10172/);
  assert.equal(await page('plain-rows.html', `document.getElementById('selection-log').textContent`), 'Selected: AP-10172');
  assert.equal(await page('plain-rows.html', `document.getElementById('change').disabled`), false);

  // A whole cell's text works too.
  const byName = await call('element_click', { target: { text: 'Akash Child Account 1' } });
  assert.equal(byName.ok, true, byName.summary);
});

e2e('plain text shared by two rows is TARGET_AMBIGUOUS, and a header cell is never a target', async () => {
  await go('plain-rows.html');
  const shared = await call('element_click', { target: { text: 'Shared Name' } });
  assert.equal(shared.error?.code, 'TARGET_AMBIGUOUS', shared.summary);
  assert.equal(shared.candidates.length, 2);
  assert.equal(await page('plain-rows.html', `document.getElementById('selection-log').textContent`), 'Nothing selected');

  const header = await call('element_click', { target: { text: 'ID' }, timeoutMs: 400 });
  assert.equal(header.error?.code, 'TARGET_NOT_FOUND', header.summary);
});

// ─── Popups drawn without dialog markup (0.9 backlog E-9) ───────────────────────

e2e('a plain <div> popup over the page is reported as a popup, and its "×" <div> is listed first as its close control', async () => {
  await go('popup.html?v=close');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.ok, true, snap.summary);
  assert.equal(snap.snapshot.modal?.kind, 'popup', 'the fixed full-page <div> is a popup');
  const close = snap.snapshot.modal.close;
  assert.ok(close?.ref, 'the popup names its close control');
  assert.equal(snap.snapshot.elements[0].ref, close.ref, 'the close control is listed first');
  const c = snap.snapshot.counts;
  assert.ok(c.returned - c.clickableReturned <= c.inScope && c.clickableReturned <= c.clickable, `counts add up: ${JSON.stringify(c)}`);
  for (const [, shown, total] of snap.summary.matchAll(/(\d+) of (\d+)/g)) assert.ok(Number(shown) <= Number(total), snap.summary);
  assert.match(snap.summary, /A popup .*covers the page.*close control/, snap.summary);
  assert.match(snap.nextAction ?? '', /element_click .*ref/, 'nextAction says how to close it');
  assert.ok(!snap.snapshot.elements.some((e) => e.name === 'Show more'), 'the page behind is not listed while the popup is open');

  // Behind the popup a person cannot click; neither can the agent.
  const behind = await call('element_click', { target: { name: 'Show more', role: 'button' }, timeoutMs: 400 });
  assert.equal(behind.ok, false, 'a control behind the popup is not reachable');
  assert.equal(await page('popup.html', 'window.__behindClicks'), 0);

  const closed = await call('element_click', { target: { ref: close.ref } });
  assert.equal(closed.ok, true, closed.summary);
  assert.equal(await page('popup.html', 'window.__closed'), 1, 'the page ran its own close handler');
  const after = await call('page_inspect', { includeText: false });
  assert.equal(after.snapshot.modal, null, 'no popup once it is closed');
  assert.ok(after.snapshot.elements.some((e) => e.name === 'Show more'), 'the page behind is reachable again');
});

e2e('a popup with no close control says so, and Escape closes it', async () => {
  await go('popup.html?v=noclose');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal?.kind, 'popup');
  assert.equal(snap.snapshot.modal.close, null, 'no close control is invented');
  assert.match(snap.nextAction ?? '', /Escape/, snap.nextAction);
  const key = await call('browser_press_key', { key: 'Escape' });
  assert.equal(key.ok, true, key.summary);
  assert.equal(await page('popup.html', 'window.__closed'), 1);
  assert.equal((await call('page_inspect', { includeText: false })).snapshot.modal, null);
});

e2e('a full-screen app shell that holds the whole page is not a popup', async () => {
  await go('popup.html?v=shell');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal, null, 'a fixed layout that holds every control is the page, not a popup');
  assert.ok(snap.snapshot.elements.some((e) => e.name === 'Show more'));
  const click = await call('element_click', { target: { name: 'Show more', role: 'button' } });
  assert.equal(click.ok, true, click.summary);
});

e2e('a cookie bar at the bottom: Reject, Accept and settings are named and listed first; Reject goes ahead', async () => {
  await go('popup.html?v=cookie-bar');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal, null, 'a bottom bar does not cover the page');
  const consent = snap.snapshot.consent;
  assert.ok(consent?.reject && consent.accept && consent.settings, JSON.stringify(consent));
  assert.deepEqual(snap.snapshot.elements.slice(0, 3).map((e) => e.ref), [consent.reject.ref, consent.accept.ref, consent.settings.ref]);
  assert.match(snap.summary, /cookie or consent banner/);
  const reject = await call('element_click', { target: { ref: consent.reject.ref } });
  assert.equal(reject.ok, true, `Reject needs no approval: ${reject.summary}`);
  assert.equal(await page('popup.html', 'window.__consent'), 'rejected');
});

e2e('a full-page cookie wall in French: a popup with its "✕" close control and both consent choices', async () => {
  await go('popup.html?v=cookie-wall');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal?.kind, 'popup');
  assert.ok(snap.snapshot.modal.close?.ref, 'the ✕ span is its close control');
  assert.equal(snap.snapshot.consent?.reject?.name, 'Continuer sans accepter');
  assert.equal(snap.snapshot.consent?.accept?.name, 'Accepter et fermer');
  const accept = await call('element_click', { target: { ref: snap.snapshot.consent.accept.ref }, timeoutMs: 400 });
  assert.equal(accept.error?.code, 'USER_CONFIRMATION_REQUIRED', 'accepting tracking is the person\'s choice: it asks');
  const reject = await call('element_click', { target: { ref: snap.snapshot.consent.reject.ref } });
  assert.equal(reject.ok, true, reject.summary);
  assert.equal(await page('popup.html', 'window.__consent'), 'rejected');
});

e2e('a consent popup whose Accept button sits far from the cookie text (Le Monde) still names Accept and Reject', async () => {
  await go('popup.html?v=cookie-deep');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.consent?.reject?.name, 'Reject all cookies');
  assert.equal(snap.snapshot.consent?.accept?.name, 'Accept');
  const reject = await call('element_click', { target: { ref: snap.snapshot.consent.reject.ref } });
  assert.equal(reject.ok, true, reject.summary);
  assert.equal(await page('popup.html', 'window.__consent'), 'rejected');
});

e2e('a canvas editor (like Google Docs): the page is listed to click, text is typed in one call, the result is honest', async () => {
  await go('canvas-editor.html');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.canvas?.app, 'a canvas editor');
  const surface = snap.snapshot.canvas.surface;
  assert.equal(surface?.name, 'Document canvas', 'the canvas is listed so the agent can put the caret there');
  assert.match(snap.snapshot.limits.note, /browser_press_key text/);
  const click = await call('element_click', { target: { ref: surface.ref } });
  assert.equal(click.ok, true, click.summary);

  const typed = await call('browser_press_key', { text: 'Hello\nWorld' });
  assert.equal(typed.ok, true, typed.summary);
  assert.equal(typed.evidence.canvasEditor, 'a canvas editor');
  assert.equal(typed.evidence.typedChars, 11);
  assert.equal(typed.evidence.lineBreaks, 1);
  assert.equal(typed.evidence.verified, false, 'BrowserZap cannot read a canvas back, and says so');
  assert.match(typed.summary, /screenshot_capture/);
  assert.ok(!JSON.stringify(typed).includes('Hello'), 'the typed text is never echoed');
  assert.equal(await page('canvas-editor.html', 'window.__typed'), 'Hello\nWorld');
  // No network wait in a canvas editor: a key costs well under the 5 s settle.
  const key = await call('browser_press_key', { key: 'ctrl+b' });
  assert.equal(key.ok, true, key.summary);
  assert.equal(key.evidence.canvasEditor, 'a canvas editor');
  assert.equal(key.evidence.waitedForSettleMs, undefined);
});

e2e('browser_press_key text: needs key or text (not both), never presses Enter into a form, types into the focused field', async () => {
  const neither = await call('browser_press_key', {});
  assert.equal(neither.error?.code, 'INVALID_ARGUMENT');
  const both = await call('browser_press_key', { key: 'a', text: 'b' });
  assert.equal(both.error?.code, 'INVALID_ARGUMENT');
  await go('canvas-editor.html?v=form');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.canvas, null, 'a plain form is not a canvas editor');
  const submit = await call('browser_press_key', { text: 'shoes\nnow' });
  assert.equal(submit.error?.code, 'INVALID_ARGUMENT', 'a line break would submit the form');
  assert.equal(await page('canvas-editor.html', 'window.__submitted'), 0);
  const typed = await call('browser_press_key', { text: 'shoes' });
  assert.equal(typed.ok, true, typed.summary);
  assert.equal(await page('canvas-editor.html', 'document.getElementById("q").value'), 'shoes');
});

e2e('removing a chip in a form is editing the form (no approval); "Delete account" still asks', async () => {
  await go('canvas-editor.html?v=form');
  const remove = await call('element_click', { target: { name: 'Remove Tool' } });
  assert.equal(remove.ok, true, remove.summary);
  assert.equal(await page('canvas-editor.html', 'document.getElementById("chip") === null'), true);
  const del = await call('element_click', { target: { name: 'Delete account' }, timeoutMs: 400 });
  assert.equal(del.error?.code, 'USER_CONFIRMATION_REQUIRED');
});

e2e('browser_scroll: reaching the bottom of a page that loads more is not "atEnd" (E-10)', async () => {
  await go('lazy.html');
  const first = await call('browser_scroll', { direction: 'down', amount: 5000 });
  assert.equal(first.ok, true, first.summary);
  assert.equal(first.evidence.pageGrew, true, first.summary);
  assert.equal(first.evidence.atEnd, false, 'the page grew: not the end yet');
  assert.match(first.summary, /scroll again/);
  const second = await call('browser_scroll', { direction: 'down', amount: 5000 });
  assert.equal(second.evidence.moved, true);
  assert.equal(second.evidence.atEnd, true);
  assert.equal(second.evidence.pageGrew, undefined);
});
