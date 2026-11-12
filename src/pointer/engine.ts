/**
 * Pointer feature, page side: turn offsets inside an element into viewport points (backlog E-15). Runs in the page
 * engine's isolated world; registered as the `pointerPoints` operation.
 */

import { fail, resolveRef } from '../engine/match';
import { offsetProblem, type Point } from './rules';

/**
 * Both ends of a drag at once (`fromRef` and `toRef`, each with an optional offset; the middle otherwise). Resolving
 * the drop target scrolled the page after the start point was measured, so the press landed on the wrong element
 * (seen on SortableJS, backlog E-22). Here both are measured after one scroll that puts both on screen.
 */
export function pointerPair(args: Record<string, unknown>) {
  const a = resolveRef(String(args.fromRef ?? ''));
  if ('ok' in a) return a;
  const b = resolveRef(String(args.toRef ?? ''));
  if ('ok' in b) return b;
  const offsetOf = (value: unknown, r: DOMRect): Point => {
    const o = value as Point | undefined;
    return o && Number.isFinite(o.x) && Number.isFinite(o.y) ? o : { x: r.width / 2, y: r.height / 2 };
  };
  const visible = (r: DOMRect, o: Point) => {
    const x = r.left + o.x;
    const y = r.top + o.y;
    return x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight;
  };
  let ra = a.el.getBoundingClientRect();
  let rb = b.el.getBoundingClientRect();
  let oa = offsetOf(args.fromOffset, ra);
  let ob = offsetOf(args.toOffset, rb);
  for (const [o, r] of [[oa, ra], [ob, rb]] as Array<[Point, DOMRect]>) {
    const problem = offsetProblem(o, r.width, r.height);
    if (problem) return fail('INVALID_ARGUMENT', `Offset ${problem}.`);
  }
  if (!visible(ra, oa) || !visible(rb, ob)) {
    // One scroll that centres the span from the start point to the drop point.
    const top = Math.min(ra.top + oa.y, rb.top + ob.y);
    const bottom = Math.max(ra.top + oa.y, rb.top + ob.y);
    if (bottom - top > innerHeight - 40) {
      return fail('TARGET_NOT_INTERACTABLE', 'The two elements are too far apart to be on screen together; drag in steps (by { dx, dy }) or bring them closer first.');
    }
    window.scrollBy({ top: top - (innerHeight - (bottom - top)) / 2, behavior: 'instant' });
    ra = a.el.getBoundingClientRect();
    rb = b.el.getBoundingClientRect();
    oa = offsetOf(args.fromOffset, ra);
    ob = offsetOf(args.toOffset, rb);
    if (!visible(ra, oa) || !visible(rb, ob)) {
      return fail('TARGET_NOT_INTERACTABLE', 'Could not get both elements on screen together (a scrolled box?); drag in steps with by { dx, dy }.');
    }
  }
  const point = (r: DOMRect, o: Point) => ({ x: Math.round(r.left + o.x), y: Math.round(r.top + o.y) });
  return { ok: true, start: point(ra, oa), end: point(rb, ob) };
}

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
