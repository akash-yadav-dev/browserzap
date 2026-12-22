/**
 * Input fidelity (0.8.5, F-1…F-6 and the tab rule D-0.8-11).
 *
 * The Medium failure was not a targeting bug: BrowserZap selected a
 * contenteditable editor's whole document and replaced it. These tests read
 * each fixture's OWN model, not only the DOM text, so a page that shows the
 * words but rejects them cannot pass.
 *
 * Every relevant action runs in a background tab (the common case for an agent)
 * and, where it matters, in a visible one. Headless Chromium renders background
 * pages, so the headed `npm run demo` remains the proof that focus emulation
 * works in a real browser; these tests prove the delivery path.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, sleep, until } from './harness.mjs';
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
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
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

e2e('field_fill types trusted key events: suggestions, counter and a controlled input', async () => {
  await go('input-events.html');
  await stack.background('input-events.html');

  const filled = await call('field_fill', { target: { label: 'Search' }, value: 'hel' });
  assert.equal(filled.ok, true, filled.summary);
  assert.equal(filled.evidence.input, 'trusted');
  assert.equal(filled.evidence.method, 'trustedTyping');
  assert.equal(filled.evidence.verified, true);

  const state = JSON.parse(await page('input-events.html', `JSON.stringify(window.__state)`));
  assert.ok(state.keydowns >= 3, `the page saw the typed keydowns (${state.keydowns})`);
  assert.ok(state.keyups >= 3, `and the keyups (${state.keyups})`);
  assert.ok(state.inputs >= 1, 'and input events');
  assert.equal(state.suggestions.length, 3, 'search-as-you-type produced suggestions');
  assert.match(await page('input-events.html', `document.getElementById('counter').textContent`), /3 characters/);
  assert.equal(await page('input-events.html', `document.getElementById('suggestions').hidden`), false);

  // A controlled field that uppercases its own value: the page kept the text,
  // reformatted. The result says so instead of claiming an exact match.
  const controlled = await call('field_fill', { target: { label: 'Controlled field (the page uppercases it)' }, value: 'hello' });
  assert.equal(controlled.ok, true, controlled.summary);
  assert.equal(controlled.evidence.note, 'reformatted by the page');
  assert.equal(await page('input-events.html', `document.getElementById('controlled').value`), 'HELLO');

  // A phone mask: digits become "(555) 123-4567" and the page's own model keeps it.
  const phone = await call('field_fill', { target: { label: 'Phone number' }, value: '5551234567' });
  assert.equal(phone.ok, true, phone.summary);
  assert.equal(phone.evidence.note, 'reformatted by the page');
  assert.equal(await page('input-events.html', `window.__state.phone`), '(555) 123-4567');
});

e2e('a field the page swaps for a new one on focus is read back from the new one (Wikipedia search)', async () => {
  await go('swap-on-focus.html');
  await stack.background('swap-on-focus.html');

  const filled = await call('field_fill', { target: { label: 'Search the site' }, value: 'model context' });
  assert.equal(await page('swap-on-focus.html', `window.__swap.swapped`), 1);
  assert.equal(await page('swap-on-focus.html', `window.__swap.value`), 'model context', 'the page kept the typed text');
  assert.equal(filled.ok, true, filled.summary);
  assert.equal(filled.evidence.verified, true);
});

e2e('a single-block rich editor is replaced, never a wider document', async () => {
  await go('editor-single.html');
  await stack.background('editor-single.html');

  const filled = await call('field_fill', { target: { role: 'textbox', name: 'Comment' }, value: 'New comment' });
  assert.equal(filled.ok, true, filled.summary);
  assert.equal(filled.evidence.fieldKind, 'rich');
  assert.equal(filled.evidence.mode, 'replace');
  assert.equal(filled.evidence.blockExists, true);
  assert.equal(await page('editor-single.html', `window.__model.text.trim()`), 'New comment');
  assert.ok(await page('editor-single.html', `window.__model.inputEvents`) >= 1);
});

e2e('a Medium-style multi-block editor appends and its own model saves (B-27)', async () => {
  await go('editor-medium.html');
  await stack.background('editor-medium.html');

  const filled = await call('field_fill', { target: { role: 'textbox', name: 'Title' }, value: 'Draft line' });
  assert.equal(filled.ok, true, filled.summary);
  assert.equal(filled.evidence.fieldKind, 'rich');
  assert.equal(filled.evidence.mode, 'append', 'a multi-block document is never replaced');
  assert.equal(filled.evidence.blockExists, true);
  assert.equal(filled.evidence.blockCount, 2, 'the editor kept both blocks');
  assert.match(filled.summary, /appended at the end of the last block/);

  const model = JSON.parse(await page('editor-medium.html', `JSON.stringify(window.__model)`));
  assert.equal(model.corrupt, false, 'the editor saw no foreign structural change');
  assert.equal(model.blocks.length, 2, 'both of the editor\'s blocks survived');
  assert.match(model.blocks[1].text, /Draft line$/, 'the text is in the last block');
  assert.ok(model.saveCount >= 1, 'the editor accepted it and saved');
  assert.doesNotMatch(await page('editor-medium.html', `document.getElementById('save').textContent`), /cannot save/);
});

e2e('a live-Medium-shaped story: title at the caret, body after, both kept by the editor (B-30)', async () => {
  await go('editor-medium-live.html');
  await stack.background('editor-medium-live.html');

  // A person clicks the title, types, then clicks the body and types.
  const titleClick = await call('element_click', { target: { role: 'heading', text: 'Title' } });
  assert.equal(titleClick.ok, true, titleClick.summary);
  const title = await call('field_fill', { target: { role: 'textbox' }, value: 'Hello: a test title!' });
  assert.equal(title.ok, true, title.summary);
  assert.equal(title.evidence.mode, 'caret', 'typed where the caret was, not at the end of the story');

  const bodyClick = await call('element_click', { target: { text: 'Tell your story…' } });
  assert.equal(bodyClick.ok, true, bodyClick.summary);
  const body = await call('field_fill', { target: { role: 'textbox' }, value: 'First line of the body.' });
  assert.equal(body.ok, true, body.summary);
  assert.equal(body.evidence.mode, 'caret');

  const model = JSON.parse(await page('editor-medium-live.html', `JSON.stringify(window.__model)`));
  assert.equal(model.title, 'Hello: a test title!', 'the title block holds the title, placeholder gone');
  assert.equal(model.body, 'First line of the body.', 'the body block holds the body');
  assert.equal(model.ignoredInputs, 0, 'every character arrived as a real keystroke (keypress), none as bare text');
  assert.ok(model.keypresses >= 'Hello: a test title!'.length, 'shifted characters (H, :, !) were keystrokes too');
  assert.ok(model.saveCount >= 1, 'the editor saved');
});

e2e('a live-Medium-shaped story with no caret appends to the innermost last block (B-30)', async () => {
  await go('editor-medium-live.html');
  await stack.background('editor-medium-live.html');

  const filled = await call('field_fill', { target: { role: 'textbox' }, value: 'Body text' });
  assert.equal(filled.ok, true, filled.summary);
  assert.equal(filled.evidence.mode, 'append');
  assert.match(filled.summary, /click it first, then fill/);
  const model = JSON.parse(await page('editor-medium-live.html', `JSON.stringify(window.__model)`));
  assert.equal(model.body, 'Body text', 'the body paragraph, not the section wrapper');
  assert.equal(model.title, '');
  assert.equal(model.ignoredInputs, 0);
});

e2e('"1. " that the editor turns into a list is reported as converted, not as lost text', async () => {
  await go('editor-medium-live.html');
  await stack.background('editor-medium-live.html');
  const bodyClick = await call('element_click', { target: { text: 'Tell your story…' } });
  assert.equal(bodyClick.ok, true, bodyClick.summary);
  const marker = await call('field_fill', { target: { role: 'textbox' }, value: '1. ' });
  assert.equal(marker.ok, true, marker.summary);
  assert.match(marker.evidence.note, /converted by the page/);
  const item = await call('field_fill', { target: { role: 'textbox' }, value: 'First item' });
  assert.equal(item.ok, true, item.summary);
  const model = JSON.parse(await page('editor-medium-live.html', `JSON.stringify(window.__model)`));
  assert.equal(model.lists, 1, 'the editor made a list');
  assert.equal(model.body, 'First item', 'the item text is in the list item');
});

e2e('clicking text inside an editor never asks for approval, whatever its words say', async () => {
  await go('editor-medium-live.html');
  await stack.background('editor-medium-live.html');
  await call('element_click', { target: { text: 'Tell your story…' } });
  const typed = await call('field_fill', { target: { role: 'textbox' }, value: 'I post updates and delete old drafts.' });
  assert.equal(typed.ok, true, typed.summary);
  const click = await call('element_click', { target: { text: 'I post updates and delete old drafts.' } });
  assert.equal(click.ok, true, `a caret placement, not an action: ${click.summary}`);
  assert.equal(click.evidence.risk, 'reversible');
});

e2e('icon-only toolbar buttons get a name from their icon title or hint attribute, marked as a hint', async () => {
  await go('editor-medium-live.html');
  const snap = await call('page_inspect', { includeText: false });
  const byName = (name) => snap.snapshot.elements.find((e) => e.role === 'button' && e.name === name);
  assert.ok(byName('Bold'), 'named by its icon title');
  assert.equal(byName('create link')?.nameSource, 'hint', 'from data-action, turned into words');
  const click = await call('element_click', { target: { role: 'button', name: 'create link' } });
  assert.equal(click.ok, true, click.summary);
});

e2e('a printable browser_press_key is a real keystroke the editor acts on (B-30)', async () => {
  await go('editor-medium-live.html');
  await stack.background('editor-medium-live.html');

  const clicked = await call('element_click', { target: { role: 'heading', text: 'Title' } });
  assert.equal(clicked.ok, true, clicked.summary);
  for (const key of ['B', 'z', '!']) {
    const pressed = await call('browser_press_key', { key });
    assert.equal(pressed.ok, true, pressed.summary);
  }
  const model = JSON.parse(await page('editor-medium-live.html', `JSON.stringify(window.__model)`));
  assert.equal(model.title, 'Bz!');
  assert.equal(model.keypresses, 3);
  assert.equal(model.ignoredInputs, 0);
});

e2e('element_hover opens a menu and reveals a row action', async () => {
  await go('hover.html');
  await stack.background('hover.html');

  const menu = await call('element_hover', { target: { role: 'button', name: 'Products' } });
  assert.equal(menu.ok, true, menu.summary);
  assert.equal(menu.evidence.input, 'trusted');
  assert.ok((menu.evidence.appeared ?? []).some((item) => item.name === 'Pricing'), 'the submenu link appeared');
  assert.equal(await page('hover.html', `document.getElementById('menu').hidden`), false);
  assert.equal(await page('hover.html', `window.__hover.menuOpened`), 1);

  const row = await call('element_hover', { target: { text: 'Invoice 0042' } });
  assert.equal(row.ok, true, row.summary);
  assert.ok(await page('hover.html', `window.__hover.rowRevealed`) >= 1);
  assert.equal(await page('hover.html', `getComputedStyle(document.getElementById('row-actions')).visibility`), 'visible');
});

e2e('a button that ignores untrusted clicks receives a trusted one', async () => {
  await go('untrusted-click.html');
  await stack.background('untrusted-click.html');

  const clicked = await call('element_click', { target: { role: 'button', name: 'Run the check' } });
  assert.equal(clicked.ok, true, clicked.summary);
  assert.equal(clicked.evidence.clickVia, 'trusted');
  assert.equal(await page('untrusted-click.html', `window.__trustedClicks`), 1);
  assert.equal(await page('untrusted-click.html', `window.__untrustedClicks`), 0);
});

e2e('browser_scroll sends a wheel event, so an infinite list loads more', async () => {
  await go('wheel-list.html');
  await stack.background('wheel-list.html');
  assert.equal(await page('wheel-list.html', `window.__list.loaded.length`), 10);

  const scrolled = await call('browser_scroll', { direction: 'down', amount: 600 });
  assert.equal(scrolled.ok, true, scrolled.summary);
  assert.equal(scrolled.evidence.input, 'trusted');
  assert.equal(scrolled.evidence.moved, true);
  await until(() => page('wheel-list.html', `window.__list.loaded.length > 10`), { what: 'the wheel listener to load more' });
  assert.ok(await page('wheel-list.html', `window.__list.wheelEvents`) >= 1);
});

e2e('browser_press_key accepts printable characters and chords, and refuses a bad key first', async () => {
  await go('input-events.html');
  await stack.background('input-events.html');
  const filled = await call('field_fill', { target: { label: 'Search' }, value: 'hel' });
  assert.equal(filled.ok, true, filled.summary);

  const typed = await call('browser_press_key', { key: 'd' });
  assert.equal(typed.ok, true, typed.summary);
  assert.equal(await page('input-events.html', `document.getElementById('search').value`), 'held');

  const selectAll = await call('browser_press_key', { key: 'ctrl+a' });
  assert.equal(selectAll.ok, true, selectAll.summary);
  const replaced = await call('browser_press_key', { key: 'z' });
  assert.equal(replaced.ok, true, replaced.summary);
  assert.equal(await page('input-events.html', `document.getElementById('search').value`), 'z');

  // A bad grammar is refused before the page is touched.
  const before = await page('input-events.html', `window.__state.keydowns`);
  const bad = await call('browser_press_key', { key: 'F12' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'INVALID_ARGUMENT');
  assert.match(bad.summary, /single printable character/);
  assert.equal(await page('input-events.html', `window.__state.keydowns`), before, 'nothing reached the page');
});

e2e('the agent keeps acting on its own tab when the person looks at another one (rule a)', async () => {
  await go('tab-rules.html');
  const filled = await call('field_fill', { target: { label: 'Agent note' }, value: 'agent' });
  assert.equal(filled.ok, true, filled.summary);

  const opened = await call('browser_new_tab', { url: `${base}/input-events.html` });
  assert.equal(opened.ok, true, opened.summary);
  // The person brings the first tab to the front; the agent's tab is the helper.
  await stack.activate('tab-rules.html');

  const acted = await call('field_fill', { target: { label: 'Search' }, value: 'helper' });
  assert.equal(acted.ok, true, acted.summary);
  assert.notEqual(acted.error?.code, 'NO_ACTIVE_TAB');
  assert.equal(await page('input-events.html', `document.getElementById('search').value`), 'helper');

  const closed = await call('browser_close_tab', {});
  assert.equal(closed.ok, true, closed.summary);
});

e2e('the person\'s change is reported as tabChanges, without a value (rule a)', async () => {
  await go('tab-rules.html');
  const first = await call('field_fill', { target: { label: 'Agent note' }, value: 'agent' });
  assert.equal(first.ok, true, first.summary);

  // The person types in the other field, through Chrome's own input pipeline.
  await stack.userInput('tab-rules.html', [{ click: '#person-note' }, { type: 'zebra42' }]);
  await until(() => page('tab-rules.html', `window.__tabRules.personInputs > 0`), { what: 'the person\'s typing' });

  const second = await call('field_fill', { target: { label: 'Agent note' }, value: 'agent again' });
  assert.equal(second.ok, true, second.summary);
  const changes = second.evidence.tabChanges;
  assert.ok(changes, 'the result carries a "since you were last here" note');
  assert.ok(changes.fieldsChanged >= 1, `a field moved between filled and empty (${changes.fieldsChanged})`);
  assert.match(second.summary, /field\(s\) changed/);
  assert.equal(JSON.stringify(changes).includes('zebra42'), false, 'never a value');
});

e2e('a reconnect never replays an input action (keep last: it restarts the bridge)', async () => {
  await go('input-events.html');
  const filled = await call('field_fill', { target: { label: 'Search' }, value: 'once' });
  assert.equal(filled.ok, true, filled.summary);
  const before = JSON.parse(await page('input-events.html', `JSON.stringify({ value: document.getElementById('search').value, inputs: window.__state.inputs, keys: window.__state.keydowns })`));

  await stack.stopBridge();
  await stack.restartBridge();
  await until(async () => {
    const status = await call('browser_status', {});
    return status.ok && status.evidence.extension === 'connected' ? status : null;
  }, { timeout: 20000, interval: 500, what: 'reconnect after bridge restart' });
  await sleep(500);

  const after = JSON.parse(await page('input-events.html', `JSON.stringify({ value: document.getElementById('search').value, inputs: window.__state.inputs, keys: window.__state.keydowns })`));
  assert.deepEqual(after, before, 'nothing was typed again after the reconnect');

  const again = await call('field_fill', { target: { label: 'Search' }, value: 'twice' });
  assert.equal(again.ok, true, again.summary);
  assert.equal(await page('input-events.html', `document.getElementById('search').value`), 'twice');
});

// ─── Right, double and modifier clicks (A10, 0.9.3) ───────────────────────────────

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

e2e('A10: right, double and modifier clicks arrive as trusted events with the asked-for button and keys', async () => {
  const mcp = await connect();
  try {
    await go(mcp, 'perf1/variants.html?t1=variants');
    const right = await mcp.call('element_click', { target: { name: 'Probe button' }, button: 'right' });
    assert.equal(right.ok, true, right.summary);
    assert.equal(right.evidence.button, 'right');
    const dbl = await mcp.call('element_click', { target: { name: 'Probe button' }, clickCount: 2 });
    assert.equal(dbl.ok, true, dbl.summary);
    const shift = await mcp.call('element_click', { target: { name: 'Probe button' }, modifiers: ['Shift'] });
    assert.equal(shift.ok, true, shift.summary);
    const events = await stack.pageEval('t1=variants', 'window.__events');
    assert.ok(events.some((e) => e.type === 'contextmenu' && e.button === 2 && e.trusted), JSON.stringify(events));
    assert.ok(events.some((e) => e.type === 'dblclick' && e.detail === 2 && e.trusted));
    assert.ok(events.some((e) => e.type === 'click' && e.shift && e.trusted));
    assert.ok(!events.some((e) => e.type === 'click' && e.button === 2), 'a right click is not also a left click');
  } finally {
    await mcp.stop();
  }
});
}
