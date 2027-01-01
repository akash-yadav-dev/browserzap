/**
 * What a press, a typed line and an upload may do on their own, in real Chromium (0.9.3).
 *
 *   npm run build:e2e && node scripts/run-tests.mjs tests/e2e press-safety.e2e.mjs --test-concurrency=1 --e2e-limits
 *
 * Two groups. A dropdown and an upload widget as shadcn-style sites build them (found filling in a real directory
 * form): the open list was invisible, the hidden file input was refused, and a file the page had taken was reported as
 * lost. And the ways round an approval that the security review found: a control under the pointer that is not the
 * named target, a drag of no distance, a text selection on a button, a file chooser button that sends, and typed lines
 * that carry on somewhere else, the last ones with bypass mode on. Every assertion is checked against the page itself.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let mcp;
let base;
let skipReason = null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-press-'));
const logo = path.join(dir, 'logo.png');
fs.writeFileSync(logo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));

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
  fs.rmSync(dir, { recursive: true, force: true });
});

function e2e(name, fn) {
  test(name, async (t) => {
    if (skipReason) {
      t.skip(skipReason);
      return;
    }
    attachFailureBundle(t, () => stack, { mcp: () => mcp });
    const opened = await call('browser_navigate', { url: `${base}/press-safety.html` });
    assert.equal(opened.ok, true, opened.summary);
    await fn(t);
  });
}

const call = (tool, args = {}) => mcp.call(tool, args);
const page = (expression) => stack.pageEval('press-safety.html', expression);
const log = () => page('window.__log');

/** Turn bypass mode on for `fn`, the way the person does in Settings, and always off again. */
async function withBypass(fn) {
  const set = (enabled) => stack.panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'set_bypass_mode', enabled: ${enabled} })`);
  assert.equal((await set(true)).bypass.enabled, true);
  try {
    await fn();
  } finally {
    await set(false);
  }
}

/** A click, drag or selection that must stop for the person, with nothing done. */
async function mustAsk(tool, args, risk, name) {
  const result = await call(tool, { ...args, timeoutMs: 400 });
  assert.equal(result.error?.code, 'USER_CONFIRMATION_REQUIRED', `${tool} ${JSON.stringify(args)}: ${result.summary}`);
  assert.match(result.summary, name);
  assert.deepEqual(await log(), [], 'nothing was pressed');
}

e2e('a dropdown with an empty sheet behind it (Base UI, shadcn): its options are listed and can be picked', async () => {
  assert.equal((await call('element_click', { target: { name: 'Pricing', role: 'combobox' } })).ok, true);
  const snap = await call('page_inspect', { includeText: false });
  assert.equal(snap.snapshot.modal, null, 'an empty sheet is not a popup');
  assert.ok(snap.snapshot.elements.some((e) => e.role === 'option' && e.name === 'Freemium'), JSON.stringify(snap.snapshot.elements));
  const pick = await call('element_click', { target: { name: 'Freemium', role: 'option' } });
  assert.equal(pick.ok, true, pick.summary);
  assert.equal(await page(`document.getElementById('pricing').textContent`), 'Freemium');
});

e2e('a dropdown and a switch built from a <button> are named by their label, not by the value they show', async () => {
  const snap = await call('page_inspect', { includeText: false });
  const named = (role) => snap.snapshot.elements.filter((e) => e.role === role).map((e) => e.name);
  assert.deepEqual([named('combobox'), named('switch')], [['Pricing'], ['Email alerts']]);
  const flipped = await call('element_click', { target: { label: 'Email alerts' } });
  assert.equal(flipped.ok, true, flipped.summary);
  assert.equal(await page(`document.getElementById('alerts').getAttribute('aria-checked')`), 'true', 'pressed once');
});

e2e('file_upload: a file input hidden in a 1 px box under a heading, emptied by the page at once, is reported as taken', async () => {
  const done = await call('file_upload', { target: { label: 'Upload logo' }, path: logo });
  assert.equal(done.ok, true, done.summary);
  assert.equal(done.evidence.takenByPage, true);
  assert.equal(done.evidence.filesOnInput, 0);
  assert.match(done.nextAction, /Do not attach it again/);
  assert.deepEqual(await log(), ['logo logo.png'], 'the page got it once');
});

e2e('file_upload never presses a button that sends to see whether it opens a file chooser', async () => {
  const refused = await call('file_upload', { target: { name: 'Send message', role: 'button' }, path: logo });
  assert.equal(refused.error?.code, 'TARGET_NOT_INTERACTABLE', refused.summary);
  assert.deepEqual(await log(), []);
  const picked = await call('file_upload', { target: { name: 'Pick a picture', role: 'button' }, path: logo });
  assert.equal(picked.ok, true, picked.summary);
  assert.deepEqual(await log(), ['picture logo.png']);
});

e2e('a click asks for the control it would really press: one in the middle of the target, one under the offset', async () => {
  await mustAsk('element_click', { target: { name: 'Invoice 12' } }, 'destructive', /Delete invoice/);
  await mustAsk('element_click', { target: { name: 'Order summary' }, offset: { x: 30, y: 16 } }, 'financial', /Pay now/);
  // Beside the button the same target asks nothing.
  const beside = await call('element_click', { target: { name: 'Order summary' }, offset: { x: 250, y: 70 } });
  assert.equal(beside.ok, true, beside.summary);
  assert.deepEqual(await log(), ['board']);
});

e2e('a drag that goes nowhere, and selecting the words on a button, do not press it unasked', async () => {
  await mustAsk('element_drag', { from: { name: 'Delete account' }, by: { dx: 0, dy: 0 } }, 'destructive', /Delete account/);
  await mustAsk('element_drag', { from: { name: 'Delete account' }, by: { dx: 6, dy: 2 } }, 'destructive', /Delete account/);
  const selected = await call('text_select', { target: { name: 'Delete account', role: 'button' }, text: 'Delete account' });
  assert.deepEqual(await log(), [], `selecting text pressed nothing: ${selected.summary}`);
});

e2e('bypass mode: a delete goes ahead and says so, a payment still asks', async () => {
  await withBypass(async () => {
    await mustAsk('element_click', { target: { name: 'Order summary' }, offset: { x: 30, y: 16 } }, 'financial', /Pay now/);
    const gone = await call('element_click', { target: { name: 'Delete account' } });
    assert.equal(gone.ok, true, gone.summary);
    assert.equal(gone.evidence.risk, 'destructive');
    assert.equal(gone.evidence.allowedByBypass, true);
    assert.deepEqual(await log(), ['account deleted']);
  });
  await page('window.__log.length = 0');
  await mustAsk('element_click', { target: { name: 'Delete account' } }, 'destructive', /Delete account/);
});

e2e('bypass mode: typed lines stop where the focus moves to a password field, and never carry on after a submit', async () => {
  await withBypass(async () => {
    await page(`document.getElementById('user').focus()`);
    const typed = await call('browser_press_key', { text: 'ana\nnot-a-password' });
    assert.equal(typed.error?.code, 'POSTCONDITION_NOT_MET', typed.summary);
    assert.equal(typed.evidence.typedChars, 4);
    assert.equal(await page(`document.getElementById('user').value`), 'ana');
    assert.equal(await page(`document.getElementById('password').value`), '', 'nothing reached the password field');

    await page(`document.getElementById('q').focus()`);
    const through = await call('browser_press_key', { text: 'shoes\nand more' });
    assert.equal(through.error?.code, 'INVALID_ARGUMENT', through.summary);
    assert.equal(await page(`document.getElementById('q').value`), '');
    const last = await call('browser_press_key', { text: 'shoes\n' });
    assert.equal(last.ok, true, last.summary);
    assert.equal(last.evidence.risk, 'external_side_effect');
    assert.deepEqual(await log(), ['searched shoes']);

    await page(`document.getElementById('notes').focus()`);
    const notes = await call('browser_press_key', { text: 'one\ntwo words\n\nfour' });
    assert.equal(notes.ok, true, notes.summary);
    assert.equal(await page(`document.getElementById('notes').value`), 'one\ntwo words\n\nfour');
  });
});

/** The login and card page: `run` gets a reader for the page and its log. */
async function onSecrets(run) {
  const opened = await call('browser_navigate', { url: `${base}/secrets.html` });
  assert.equal(opened.ok, true, opened.summary);
  const read = (expression) => stack.pageEval('secrets.html', expression);
  await run({ value: (id) => read(`document.getElementById('${id}').value`), read, sent: () => read('window.__log') });
}

/** End a hand-off from the side panel, once the panel shows it. */
const pressDone = async () => {
  await until(() => stack.panelEval(`(() => { const b = document.querySelector('.user-done-btn'); b?.click(); return Boolean(b); })()`), { what: 'the Done button in the panel' });
  await until(() => stack.panelEval(`!document.querySelector('.user-done-btn')`), { what: 'control back with the agent' });
};

e2e('default mode: a password is the person\'s to type, and the answer says which mode would type it', async () => {
  await onSecrets(async ({ value }) => {
    const refused = await call('field_fill', { target: { label: 'Password' }, value: 'local-test-1' });
    assert.equal(refused.error?.code, 'USER_ACTION_REQUIRED', refused.summary);
    assert.match(refused.summary, /only in bypass mode/);
    assert.equal(await value('password'), '');
    // The person takes it from here: end the hand-off so the next test starts free.
    await pressDone();
  });
});

e2e('bypass mode: a whole login goes through, password and code included, and no result repeats them', async () => {
  await withBypass(() => onSecrets(async ({ value, sent }) => {
    const login = await call('form_fill', {
      fields: [
        { target: { label: 'Email' }, value: 'ana@example.test' },
        { target: { label: 'Password' }, value: 'local-test-1' },
        { target: { label: 'Verification code' }, value: '246810' },
      ],
      submit: true,
    });
    assert.equal(login.ok, true, login.summary);
    assert.deepEqual([await value('password'), await value('code')], ['local-test-1', '246810']);
    assert.deepEqual(await sent(), ['login sent']);
    assert.doesNotMatch(JSON.stringify(login), /local-test-1|246810/);
    // The same field through the keyboard, and what page_inspect shows of it.
    await stack.pageEval('secrets.html', `document.getElementById('password').value = ''; document.getElementById('password').focus()`);
    const typed = await call('browser_press_key', { text: 'local-test-2' });
    assert.equal(typed.ok, true, typed.summary);
    assert.equal(await value('password'), 'local-test-2');
    const seen = await call('page_inspect');
    assert.doesNotMatch(JSON.stringify([typed, seen]), /local-test-2|246810/);
  }));
});

e2e('bypass mode: card fields stay the person\'s, a card form is a payment whatever its button says, and so is "bezahlen"', async () => {
  await withBypass(() => onSecrets(async ({ value, read, sent }) => {
    for (const name of ['Continue', 'Jetzt bezahlen', 'Pagar ahora', 'अभी भुगतान करें']) {
      const asked = await call('element_click', { target: { name, role: 'button' } });
      assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', `${name}: ${asked.summary}`);
      assert.equal(asked.risk, 'financial', name);
    }
    assert.deepEqual(await sent(), []);
    assert.equal((await call('element_click', { target: { name: 'Konto löschen' } })).ok, true);
    assert.deepEqual(await sent(), ['gelöscht']);
    for (const id of ['number', 'cvc', 'pin']) {
      await read(`document.getElementById('${id}').focus()`);
      const typed = await call('browser_press_key', { text: '4242' });
      assert.equal(typed.error?.code, 'USER_ACTION_REQUIRED', `${id}: ${typed.summary}`);
      assert.match(typed.summary, /never typed by an agent/);
      assert.equal(await value(id), '');
      // Each one asks the person, also after a hand-off they finished and the agent never picked up again.
      await pressDone();
    }
    const refused = await call('field_fill', { target: { label: 'CVC' }, value: '123' });
    assert.equal(refused.error?.code, 'USER_ACTION_REQUIRED', refused.summary);
    assert.equal(await value('cvc'), '');
    await pressDone();
  }));
});

e2e('bypass mode: card forms that give the browser no hints are still card forms, and the same words elsewhere are not', async () => {
  await withBypass(async () => {
    const opened = await call('browser_navigate', { url: `${base}/checkout.html` });
    assert.equal(opened.ok, true, opened.summary);
    const read = (expression) => stack.pageEval('checkout.html', expression);
    for (const name of ['Confirm', '€49 today', 'Weiter']) {
      const asked = await call('element_click', { target: { name, role: 'button' } });
      assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', `${name}: ${asked.summary}`);
      assert.equal(asked.risk, 'financial', name);
    }
    assert.deepEqual(await read('window.__log'), []);
    for (const id of ['number', 'holder', 'expiry', 'sort', 'nummer', 'bis']) {
      await read(`document.getElementById('${id}').focus()`);
      const typed = await call('browser_press_key', { text: '12' });
      assert.equal(typed.error?.code, 'USER_ACTION_REQUIRED', `${id}: ${typed.summary}`);
      assert.equal(await read(`document.getElementById('${id}').value`), '');
      await pressDone();
    }
    const food = await call('form_fill', { fields: [{ target: { label: 'Product' }, value: 'Milk' }, { target: { label: 'Expiry date' }, value: '2027-01-04' }] });
    assert.equal(food.ok, true, food.summary);
    for (const name of ['Next', 'Back']) assert.equal((await call('element_click', { target: { name, role: 'button' } })).ok, true, name);
    assert.deepEqual(await read('window.__log'), ['Next', 'Back']);
  });
});

e2e("the agent's own click, sent late, never presses Approve once; the person's click at the same spot does", async () => {
  const asked = await call('element_click', { target: { name: 'Delete account' }, timeoutMs: 400 });
  assert.equal(asked.error?.code, 'USER_CONFIRMATION_REQUIRED', asked.summary);
  const approve = await until(() => stack.overlays('press-safety.html', ({ tree, call: callNode }) => {
    const find = (node, match) => (match(node) ? node : (node.children ?? []).reduce((hit, child) => hit ?? find(child, match), null));
    const host = find(tree, (node) => Object.hasOwn(node.attrs, 'data-browserzap-approve'));
    const button = host && find(host, (node) => node.nodeName === 'BUTTON' && /Approve once/.test(JSON.stringify(node)));
    return button && callNode(button.backendNodeId, 'function () { const r = this.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }');
  }), { what: 'the approval card' });
  const deleted = () => page(`window.__log.length`);
  // The agent names its point, and the computer is so slow that the press leaves after the card is back (1.2 s).
  const announced = await stack.panelEval(`(async () => {
    const [tab] = await chrome.tabs.query({ url: '*://*/press-safety.html*' });
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [${JSON.stringify(approve)}],
      func: (point) => globalThis.__browserzapEngine.run('cursor', { phase: 'yield', points: [point] }) });
    return frame.result;
  })()`);
  assert.equal(announced.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await stack.clickAt('press-safety.html', approve.x, approve.y);
  const repeat = () => call('element_click', { target: { name: 'Delete account' }, approvalId: asked.approvalId, timeoutMs: 400 });
  const again = await repeat();
  assert.equal(again.error?.code, 'USER_CONFIRMATION_REQUIRED', `the agent approved itself: ${again.summary}`);
  assert.equal(await deleted(), 0);
  await stack.clickAt('press-safety.html', approve.x, approve.y);
  const done = await repeat();
  assert.equal(done.ok, true, `the person's click counts: ${done.summary}`);
  assert.equal(await deleted(), 1);
});

e2e('a style fix cannot hide the page with one of the page\'s own animations', async () => {
  const refused = await call('style_apply', { css: 'html { animation: gone 1ms forwards; }', label: 'fade' });
  assert.equal(refused.ok, false, refused.summary);
  assert.equal(await page('getComputedStyle(document.documentElement).animationName + getComputedStyle(document.documentElement).opacity'), 'none1');
  const box = await call('style_apply', { css: '.card { animation: gone 9s; border-color: rgb(1, 2, 3); }', label: 'card' });
  assert.equal(box.ok, true, 'an element\'s own animation is fine');
  await call('style_remove', { id: box.style.id });
});

e2e('FAQ disclosures and in-page help links describe a topic, even inside a POST form', async () => {
  await page(`(() => {
    document.body.innerHTML = '<form method="post"><h3><button type="button" id="credits" slot="trigger" aria-expanded="false" aria-controls="answer"><span>When do my ElevenLabs credits reset, do they roll over, and can I top up?</span></button></h3><div id="answer" role="group" aria-labelledby="credits" aria-hidden="true" hidden>Monthly</div></form>' +
      '<details><summary>How do I delete my account?</summary>Instructions</details>' +
      '<a href="#sharing">How can I share a recording?</a><h2 id="sharing">Instructions</h2>';
    const button = document.querySelector('button');
    button.onclick = () => {
      const panel = document.getElementById('answer');
      panel.hidden = !panel.hidden;
      panel.setAttribute('aria-hidden', String(panel.hidden));
      button.setAttribute('aria-expanded', String(!panel.hidden));
    };
    document.querySelector('form').onsubmit = e => { e.preventDefault(); window.__log.push('submit'); };
  })()`);
  const click = async (name) => {
    const result = await call('element_click', { target: { name } });
    assert.equal(result.ok, true, result.summary);
    assert.equal(result.evidence.risk, 'reversible');
  };
  await click('When do my ElevenLabs credits reset, do they roll over, and can I top up?');
  assert.equal(await page('document.getElementById("answer").hidden'), false);
  const close = await call('browser_press_key', { key: 'Enter' });
  assert.equal(close.ok, true, close.summary);
  assert.equal(await page('document.getElementById("answer").hidden'), true);
  await click('How do I delete my account?');
  assert.equal(await page('document.querySelector("details").open'), true);
  await click('How can I share a recording?');
  assert.equal(await page('location.hash'), '#sharing');
  assert.deepEqual(await log(), []);
});

e2e('disclosure clues cannot excuse a commit, a missing panel or a payment in bypass', async () => {
  await page(`(() => {
    document.body.innerHTML = '<div id="panel" hidden>Answer</div><form id="save" method="post"></form>' +
      '<h3><button form="save" aria-expanded="false" aria-controls="panel">How do I share this?</button></h3>' +
      '<h3><button type="button" aria-expanded="false" aria-controls="missing">How can I delete this?</button></h3>' +
      '<h3><button type="button" aria-expanded="false" aria-controls="panel">Pay now?</button></h3>' +
      '<h3><button type="button" aria-expanded="false" aria-controls="panel">Delete account</button></h3>' +
      '<h3><button type="button" aria-expanded="false" aria-controls="visible">How do I pay?</button></h3><div id="visible" aria-hidden="false">Open</div>' +
      '<h3><button type="button" id="other" aria-expanded="false" aria-controls="wrong">How can I buy credits?</button></h3><div id="wrong" aria-labelledby="credits" hidden>Other panel</div>' +
      '<h3><button type="button" aria-expanded="true" aria-controls="panel">Where can I pay?</button></h3>' +
      '<button form="owner" formmethod="post">Continue now</button><form id="owner" method="get"><input id="focus" name="elements"></form><form method="post"><input name="method"><button>Finish editing</button></form>';
    document.getElementById('focus').focus();
    document.addEventListener('click', e => { e.preventDefault(); window.__log.push('pressed'); });
  })()`);
  const check = async (name, risk) => {
    const result = await call('element_click', { target: { name } });
    assert.equal(result.error?.code, 'USER_CONFIRMATION_REQUIRED', result.summary);
    assert.equal(result.risk, risk, name);
    assert.equal(result.category, ({ financial: 'payment', destructive: 'delete', external_side_effect: 'submit' })[risk]);
    assert.deepEqual(await log(), []);
  };
  const enter = await call('browser_press_key', { key: 'Enter' });
  assert.equal(enter.error?.code, 'USER_CONFIRMATION_REQUIRED', enter.summary);
  assert.deepEqual(await log(), []);
  await check('Where can I pay?', 'financial');
  await check('How can I buy credits?', 'financial');
  await check('How do I pay?', 'financial');
  await check('How do I share this?', 'external_side_effect');
  await check('How can I delete this?', 'destructive');
  await check('Delete account', 'destructive');
  await check('Finish editing', 'external_side_effect');
  await check('Continue now', 'external_side_effect');
  await withBypass(() => check('Pay now?', 'financial'));
});

async function disclosureFixture(after = '') {
  await page(`(() => {
    document.body.innerHTML = '<h3><button id="toggle" type="button" aria-expanded="false" aria-controls="answer">More information</button></h3>' +
      '<div id="answer" hidden>Details here</div><button id="next" type="button">Next section</button>';
    const button = document.querySelector('#toggle');
    const panel = document.querySelector('#answer');
    document.querySelector('#next').onclick = () => window.__log.push('next');
    button.onclick = () => {
      panel.hidden = !panel.hidden;
      button.setAttribute('aria-expanded', String(!panel.hidden));
      fetch('/__count', {method:'POST', body:'{}'}).then(r => r.text());
      ${after}
    };
  })()`);
}

const toggleInfo = () => call('element_click', { target: { name: 'More information' } });

e2e('verified disclosure with a POST finishes without a blocking navigation follow', async () => {
  await disclosureFixture();
  for (const expanded of [true, false]) {
    const result = await toggleInfo();
    assert.ok(result.ok, result.summary);
    assert.equal(result.evidence.disclosureExpanded, expanded);
    assert.equal(result.evidence.timings.follow, undefined);
    assert.equal(result.evidence.navigationPending, true);
    assert.equal(await page('document.querySelector("#answer").hidden'), !expanded);
  }
});

e2e('a replaced disclosure panel cannot shorten the POST follow', async () => {
  await disclosureFixture('panel.replaceWith(panel.cloneNode(true));');
  const result = await toggleInfo();
  assert.ok(result.ok, result.summary);
  assert.equal(result.evidence.disclosureExpanded, undefined);
  assert.equal(result.evidence.disclosureFallback, 'panel-replaced');
  assert.ok(result.evidence.timings.follow > 0);
});

e2e('a delayed route change after disclosure prevents the next press', async () => {
  await disclosureFixture("setTimeout(() => history.pushState({}, '', '#new-route'), 650);");
  const result = await toggleInfo();
  assert.ok(result.ok, result.summary);
  const second = await call('element_click', { target: { name: 'Next section' } });
  assert.equal(second.error?.code, 'NAVIGATION_FAILED', second.summary);
  assert.deepEqual(await log(), []);
});

e2e('native disclosure verifies the same details element after a POST', async () => {
  await page(`(() => {
    document.body.innerHTML = '<details><summary>Read the guide</summary>Helpful text</details>';
    document.querySelector('summary').onclick = () => fetch('/__count', {method:'POST',body:'{}'}).then(r => r.text());
  })()`);
  const result = await call('element_click', { target: { name: 'Read the guide' } });
  assert.ok(result.ok, result.summary);
  assert.equal(await page("document.querySelector('details').open"), true);
  assert.equal(result.evidence.disclosureExpanded, true);
});

e2e('an explicit expectation on a disclosure wins over the toggle', async () => {
  await disclosureFixture("setTimeout(() => panel.textContent = 'Loaded answer', 800);");
  const result = await call('element_click', { target: { name: 'More information' }, expect: { text: 'Loaded answer' } });
  assert.ok(result.ok, result.summary);
  assert.equal(result.evidence.expectationMet, true);
  assert.equal(result.evidence.navigationPending, undefined);
  assert.equal(await page("document.querySelector('#answer').textContent"), 'Loaded answer');
});

e2e('a full redirect after disclosure never presses a button on the destination', async () => {
  await disclosureFixture("setTimeout(() => location.href = '/about.html', 800);");
  const result = await toggleInfo();
  assert.ok(result.ok, result.summary);
  if (result.evidence.navigationPending) {
    const second = await call('element_click', { target: { name: 'Next section' } });
    assert.equal(second.error?.code, 'NAVIGATION_FAILED', second.summary);
  } else {
    assert.equal(result.evidence.navigated, true);
  }
});

e2e('a panel that animates into view can finish inside the original POST window', async () => {
  await disclosureFixture("panel.style.opacity = '0'; setTimeout(() => panel.style.opacity = '1', 480);");
  const result = await toggleInfo();
  assert.equal(result.evidence.disclosureExpanded, true, JSON.stringify(result.evidence));
  assert.equal(result.evidence.timings.follow, undefined);
  assert.equal(result.evidence.disclosureFallback, undefined);
});

e2e('measuring during a pending navigation leaves the next press protected', async () => {
  await disclosureFixture("setTimeout(() => history.pushState({}, '', '#later'), 750);");
  const result = await toggleInfo();
  assert.equal(result.evidence.navigationPending, true);
  const measured = await call('page_measure', { target: { name: 'Next section' } });
  assert.ok(measured.ok, measured.summary);
  const next = await call('element_click', { target: { name: 'Next section' } });
  assert.equal(next.error?.code, 'NAVIGATION_FAILED');
  assert.deepEqual(await log(), []);
});

e2e('unrelated page activity cannot stand in for a disclosure opening', async () => {
  await disclosureFixture();
  await page(`document.querySelector('#toggle').onclick = () => {
    window.__log.push('clicked');
    document.querySelector('#next').textContent = 'Updated elsewhere';
  }; true`);
  const result = await toggleInfo();
  assert.match(result.summary, /disclosure state did not change/);
  assert.equal(result.evidence.disclosureFallback, 'state-unchanged');
  assert.deepEqual(await log(), ['clicked']);
});

e2e('a delayed disclosure handler gets the existing observation window', async () => {
  await disclosureFixture();
  await page(`document.querySelector('#toggle').onclick = () => {
    document.querySelector('#next').textContent = 'Updated elsewhere';
    setTimeout(() => {
      document.querySelector('#toggle').setAttribute('aria-expanded', 'true');
      document.querySelector('#answer').hidden = false;
    }, 550);
  }; true`);
  const result = await toggleInfo();
  assert.ok(result.ok, result.summary);
  assert.equal(result.evidence.disclosureFallback, undefined);
  assert.equal(await page('document.querySelector("#answer").hidden'), false);
});
