/**
 * Pointer feature, page side: turn offsets inside an element into viewport points (backlog E-15). Runs in the page
 * engine's isolated world; registered as the `pointerPoints` operation.
 */

import { fail, resolveRef } from '../engine/match';
import { offsetProblem, type Point } from './rules';

export function pointerPoints(args: Record<string, unknown>) {
  const found = resolveRef(String(args.ref ?? ''));
  if ('ok' in found) return found;
  const el = found.el;
  const offsets = Array.isArray(args.offsets) ? (args.offsets as Point[]) : [];
  let rect = el.getBoundingClientRect();
  // Bring the element on screen first when it is not (a drop zone further down the page).
  if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    rect = el.getBoundingClientRect();
  }
  const points: Point[] = [];
  for (const offset of offsets) {
    const problem = offsetProblem(offset, rect.width, rect.height);
    if (problem) return fail('INVALID_ARGUMENT', `Offset ${problem}.`);
    const point = { x: Math.round(rect.left + offset.x), y: Math.round(rect.top + offset.y) };
    if (point.x < 0 || point.y < 0 || point.x > innerWidth || point.y > innerHeight) {
      return fail('TARGET_NOT_INTERACTABLE', `Offset (${offset.x}, ${offset.y}) is off screen; scroll so that part of the element is visible.`);
    }
    points.push(point);
  }
  return { ok: true, points, width: Math.round(rect.width), height: Math.round(rect.height) };
}
