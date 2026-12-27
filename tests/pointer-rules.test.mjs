/**
 * Pointer feature rules (src/pointer/rules.ts, 0.9 backlog E-15): the moves of a drag and which offsets are usable.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { DRAG_STEPS, MAX_STEP_PX, adaptiveWatchMs, dragAsks, expandPath, interpolate, lateDragWaitMs, offsetProblem } = await import('../src/pointer/rules.ts');

test('a drag moves in short steps and ends exactly at the target', () => {
  const moves = interpolate({ x: 0, y: 0 }, { x: 100, y: 0 });
  assert.equal(moves.length, DRAG_STEPS);
  assert.deepEqual(moves.at(-1), { x: 100, y: 0 });
  const long = interpolate({ x: 0, y: 0 }, { x: 1000, y: 0 });
  assert.ok(long.length >= 1000 / MAX_STEP_PX, 'a long drag gets more moves');
  for (let i = 1; i < long.length; i += 1) assert.ok(long[i].x - long[i - 1].x <= MAX_STEP_PX);
});

test('a path keeps every waypoint and starts at the first', () => {
  const path = expandPath([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 60 }]);
  assert.deepEqual(path[0], { x: 10, y: 10 });
  assert.ok(path.some((p) => p.x === 50 && p.y === 10));
  assert.deepEqual(path.at(-1), { x: 50, y: 60 });
});

test('offsets must be numbers inside the element', () => {
  assert.equal(offsetProblem({ x: 10, y: 10 }, 100, 50), null);
  assert.equal(offsetProblem({ x: 100, y: 50 }, 100, 50), null, 'the far edge is inside');
  assert.match(offsetProblem({ x: 101, y: 10 }, 100, 50), /outside the element, which is 100×50 px/);
  assert.match(offsetProblem({ x: -1, y: 10 }, 100, 50), /outside/);
  assert.match(offsetProblem({ x: Number.NaN, y: 1 }, 100, 50), /numbers/);
});

test('the watch after an action adapts: short on a fast page, longer on a slow one, never past the normal watch', () => {
  assert.equal(adaptiveWatchMs(5, 300, 1500), 315, 'a fast page: about the base');
  assert.equal(adaptiveWatchMs(0, 300, 1500), 300);
  assert.equal(adaptiveWatchMs(200, 300, 1500), 900, 'a slow page gets three round trips more');
  assert.equal(adaptiveWatchMs(2000, 300, 1500), 1500, 'capped at the normal watch');
  assert.equal(adaptiveWatchMs(Number.NaN, 300, 1500), 300);
});

test('a late browser drag gets a moment only when Chrome was slow to acknowledge the moves', () => {
  assert.equal(lateDragWaitMs(8), 0, 'a fast machine waits nothing');
  assert.equal(lateDragWaitMs(60), 120);
  assert.equal(lateDragWaitMs(150), 300, 'capped');
  assert.equal(lateDragWaitMs(Number.NaN), 0);
});

const card = { ref: 'e1', role: 'clickable', name: 'Card one', risk: 'reversible' };
const ctl = (role, name, risk, over = {}) => ({ ref: 'e2', role, name, risk, ...over });
const say = (c) => `${c.role} "${c.name}"`;
const asks = (over) => dragAsks({ from: card, to: null, start: null, end: null, same: false, ...over }, say);

test('a drag that comes back to one risky control is a click on it', () => {
  const pay = ctl('button', 'Pay now', 'financial');
  assert.deepEqual(asks({ start: pay, end: pay, same: true }).map((a) => a.risk), ['financial']);
  assert.match(asks({ start: pay, end: pay, same: true })[0].summary, /^Click button "Pay now"/);
  const thumb = ctl('slider', 'Volume', 'reversible');
  assert.deepEqual(asks({ start: thumb, end: thumb, same: true }), [], 'a slider thumb asks nothing');
});

test('dropping on an action asks, whether the agent named it or it lies under the last point', () => {
  const trash = ctl('clickable', 'Move to trash and delete', 'destructive');
  const bin = ctl('clickable', 'Delete item', 'destructive');
  assert.equal(asks({ to: bin }).length, 1);
  assert.equal(asks({ end: bin }).length, 1, 'reached with by { dx, dy } or a path');
  assert.equal(asks({ to: bin, end: bin }).length, 1, 'one question, not two');
  assert.equal(asks({ to: trash }).length, 0, 'five words read as a card, as before');
  assert.equal(asks({ end: ctl('menuitem', 'Delete the whole project now please', 'destructive') }).length, 1, 'menu items act on release');
  assert.equal(asks({ end: ctl('button', 'Pay rent', 'financial', { draggable: true }) }).length, 0, 'another card of the same list');
});

test('pressing a payment button to start a drag asks; a draggable card does not', () => {
  assert.equal(asks({ start: ctl('button', 'Buy now', 'financial') }).length, 1);
  assert.equal(asks({ start: ctl('button', 'Pay rent', 'financial', { draggable: true }) }).length, 0);
  assert.equal(asks({ start: ctl('button', 'Delete', 'destructive') }).length, 0, 'letting go elsewhere is no click');
  assert.equal(asks({ start: ctl('button', 'Buy now', 'financial'), end: ctl('button', 'Delete', 'destructive') }).length, 2, 'two things to approve: refused by the action');
});
