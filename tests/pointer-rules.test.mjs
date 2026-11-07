/**
 * Pointer feature rules (src/pointer/rules.ts, 0.9 backlog E-15): the moves of a drag and which offsets are usable.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { DRAG_STEPS, MAX_STEP_PX, adaptiveWatchMs, expandPath, interpolate, lateDragWaitMs, offsetProblem } from '../src/pointer/rules.ts';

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
