/**
 * Pointer feature (src/pointer/, 0.9 backlog E-15) in real Chromium: drag and click-at-a-point.
 *
 *   npm run build:e2e && BROWSERZAP_E2E_LIMITS=1 node --test tests/e2e/pointer.e2e.mjs
 *
 * A sortable list with the browser's own drag and drop, a custom pointer-event slider, a drawing canvas and a drop
 * zone that deletes. Every assertion is checked against the page itself.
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

e2e('a sortable list with the browser\'s drag and drop: Card A dropped on Card C moves after it', async () => {
  await go('drag.html');
  const snap = await call('page_inspect', { includeText: false });
  const card = snap.snapshot.elements.find((e) => e.name === 'Card A');
  assert.ok(card, 'a draggable card is listed, so an agent can target it by ref');
  const drag = await call('element_drag', { from: { ref: card.ref }, to: { text: 'Card C' } });
  assert.equal(drag.ok, true, drag.summary);
  assert.equal(drag.evidence.drag, 'html5', 'Chrome\'s drag events were delivered');
  assert.equal(await page('drag.html', 'window.__order'), 'BCA');
});

e2e('a custom slider: dragging its handle by 150 px moves it about half way', async () => {
  await go('drag.html');
  const drag = await call('element_drag', { from: { name: 'Volume handle' }, by: { dx: 150, dy: 0 } });
  assert.equal(drag.ok, true, drag.summary);
  assert.equal(drag.evidence.drag, 'mouse');
  const value = await page('drag.html', 'window.__value');
  assert.ok(value >= 45 && value <= 60, `value ${value}`);
});

e2e('a canvas: a path draws one stroke through the points, and a click lands at its offset', async () => {
  await go('drag.html');
  const path = [{ x: 20, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 150 }, { x: 20, y: 150 }];
  const drag = await call('element_drag', { from: { name: 'Drawing area' }, path });
  assert.equal(drag.ok, true, drag.summary);
  const stroke = await page('drag.html', 'window.__strokes[0]');
  assert.ok(stroke && stroke.length >= 4, 'one stroke with its points');
  assert.ok(Math.abs(stroke[0].x - 20) <= 1 && Math.abs(stroke[0].y - 20) <= 1, `starts at the first offset: ${JSON.stringify(stroke[0])}`);
  assert.ok(Math.abs(stroke.at(-1).x - 20) <= 1 && Math.abs(stroke.at(-1).y - 150) <= 1, 'ends at the last offset');

  const click = await call('element_click', { target: { name: 'Drawing area' }, offset: { x: 50, y: 60 } });
  assert.equal(click.ok, true, click.summary);
  const clicked = await page('drag.html', 'window.__clicks.at(-1)');
  assert.ok(Math.abs(clicked.x - 50) <= 1 && Math.abs(clicked.y - 60) <= 1, JSON.stringify(clicked));
});

e2e('dropping onto "Delete item" asks first; bad offsets and a drag with no end are refused', async () => {
  await go('drag.html');
  const drop = await call('element_drag', { from: { text: 'Card B' }, to: { name: 'Delete item' }, timeoutMs: 400 });
  assert.equal(drop.error?.code, 'USER_CONFIRMATION_REQUIRED', 'a drop that deletes is the person\'s call');
  assert.equal(await page('drag.html', 'window.__deleted'), 0);
  const outside = await call('element_drag', { from: { name: 'Drawing area' }, path: [{ x: 10, y: 10 }, { x: 900, y: 10 }] });
  assert.equal(outside.error?.code, 'INVALID_ARGUMENT');
  const noEnd = await call('element_drag', { from: { text: 'Card A' } });
  assert.equal(noEnd.error?.code, 'INVALID_ARGUMENT');
});

e2e('field_fill in a CodeMirror-style editor (one block per line, brackets closed) is verified (E-14)', async () => {
  await go('drag.html');
  const fill = await call('field_fill', { target: { name: 'Diagram source' }, value: 'flowchart TD\n  A[Agent] --> B[Bridge]\n  B --> C[Extension]' });
  assert.equal(fill.ok, true, fill.summary);
  assert.match(await page('drag.html', 'window.__source'), /B --> C\[Extension\]/);
});

e2e('a drop target below the fold: the start is measured again after the page scrolls, so the right card is dragged (E-22)', async () => {
  await go('drag.html');
  const drag = await call('element_drag', { from: { text: 'Card B' }, to: { name: 'Far bin' } });
  assert.equal(drag.ok, true, drag.summary);
  assert.equal(drag.evidence.drag, 'html5');
  assert.equal(await page('drag.html', 'window.__far'), 'B', 'Card B, not whatever slid under its old position');
});

e2e('the agent works in the background; browser_switch_tab without a tabId brings its tab to the front for the person', async () => {
  await go('drag.html');
  await stack.background('drag.html');
  const drag = await call('element_drag', { from: { name: 'Volume handle' }, by: { dx: 60, dy: 0 } });
  assert.equal(drag.ok, true, drag.summary);
  assert.equal(await stack.tabActive('drag.html'), false, 'acting does not pull the tab forward');
  const shown = await call('browser_switch_tab', {});
  assert.equal(shown.ok, true, shown.summary);
  await until(() => stack.tabActive('drag.html'), { what: 'the session tab in front' });
});

e2e('a saved workflow can drag: Card A onto Card C, replayed by name (no refs)', async () => {
  const saved = await call('workflow_save', {
    name: 'drag-card',
    steps: [
      { tool: 'browser_navigate', args: { url: `${base}/drag.html` } },
      { tool: 'element_drag', args: { from: { text: 'Card A' }, to: { text: 'Card C' } } },
    ],
  });
  assert.equal(saved.ok, true, saved.summary);
  const run = await call('workflow_run', { name: 'drag-card' });
  assert.equal(run.ok, true, run.summary);
  assert.equal(await page('drag.html', 'window.__order'), 'BCA');
  await call('workflow_delete', { name: 'drag-card' });
});
