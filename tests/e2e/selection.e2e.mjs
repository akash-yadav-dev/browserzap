/**
 * Selection feature (src/selection/, 0.9 backlog E-1, E-2, E-3) in real Chromium: select a phrase, format it, link it.
 *
 *   npm run build:e2e && BROWSERZAP_E2E_LIMITS=1 node --test tests/e2e/selection.e2e.mjs
 *
 * A Medium-like editor: a toolbar of icon-only buttons appears over a selection; the same phrase twice; a textarea.
 * Every assertion is checked against the page itself.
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


const selection = () => page('editor.html', 'getSelection().toString()');

e2e('text_select selects a phrase like a person (the editor shows its toolbar); ctrl+b reports bold at the caret (E-2, E-3)', async () => {
  await go('editor.html');
  const sel = await call('text_select', { target: { name: 'Story' }, text: 'your own browser' });
  assert.equal(sel.ok, true, sel.summary);
  assert.equal(sel.evidence.selectedChars, 'your own browser'.length);
  assert.ok(['mouse', 'set'].includes(sel.evidence.method));
  assert.ok(!JSON.stringify(sel).includes('lets an agent'), 'the page text is never echoed');
  assert.equal(await selection(), 'your own browser');
  assert.ok(await page('editor.html', 'window.__toolbar') > 0, 'the editor saw a selection and showed its toolbar');
  const bold = await call('browser_press_key', { key: 'ctrl+b' });
  assert.equal(bold.ok, true, bold.summary);
  assert.equal(bold.evidence.format?.bold, true, bold.summary);
  assert.match(bold.summary, /bold/);
  assert.match(await page('editor.html', 'document.getElementById("story").innerHTML'), /<(b|strong)>your own browser<\/(b|strong)>/);
});

e2e('the toolbar\'s icon-only Link button is named, so a selected phrase can be linked without guessing (E-1)', async () => {
  await go('editor.html');
  await call('text_select', { target: { name: 'Story' }, text: 'every editor' });
  const link = await call('element_click', { target: { name: 'Link' } });
  assert.equal(link.ok, true, link.summary);
  assert.match(await page('editor.html', 'document.getElementById("story").innerHTML'), /<a href="https:\/\/browserzap.com\/">every editor<\/a>/);
  const again = await call('text_select', { target: { name: 'Story' }, text: 'every editor' });
  assert.equal(again.evidence.format?.link, true, 'the selection reports its link');
});

e2e('occurrence picks the second match; a text field selects in place; missing text is TARGET_NOT_FOUND', async () => {
  await go('editor.html');
  const second = await call('text_select', { target: { name: 'Story' }, text: 'through Chrome', occurrence: 2 });
  assert.equal(second.ok, true, second.summary);
  const offset = await page('editor.html', 'getSelection().getRangeAt(0).startContainer.data.indexOf("through Chrome", 20) === getSelection().getRangeAt(0).startOffset');
  assert.equal(offset, true, 'the second "through Chrome" is selected');
  const notes = await call('text_select', { target: { name: 'Notes' }, text: 'first', occurrence: 2 });
  assert.equal(notes.ok, true, notes.summary);
  assert.equal(notes.evidence.method, 'field');
  assert.deepEqual(await page('editor.html', '(() => { const t = document.querySelector("textarea"); return [t.selectionStart, t.selectionEnd]; })()'), [26, 31]);
  const missing = await call('text_select', { target: { name: 'Story' }, text: 'not in the story' });
  assert.equal(missing.error?.code, 'TARGET_NOT_FOUND');
});

e2e('a fill typed while bold is on says so, so the agent can turn it off (E-3)', async () => {
  await go('editor.html');
  await call('text_select', { target: { name: 'Story' }, text: 'again here' });
  await call('browser_press_key', { key: 'End' });
  await call('browser_press_key', { key: 'ctrl+b' });
  const fill = await call('field_fill', { target: { name: 'Story' }, value: ' Bold tail.' });
  assert.equal(fill.ok, true, fill.summary);
  assert.match(fill.summary, /typed bold/);
  assert.equal(fill.evidence.format?.bold, true);
});
