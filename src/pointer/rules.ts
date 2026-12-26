/**
 * Pointer feature (0.9, backlog E-15): drag and click-at-a-point. Pure rules, so tests/pointer-rules.test.mjs can pin
 * them; the page side is engine.ts, the action is actions.ts.
 *
 * A drag is what a person does with a mouse: press at one point, move through the points in between, release at the
 * last. Sliders, sortable lists, kanban cards, drop zones and whiteboards all need it. Offsets are CSS pixels from the
 * element's top-left corner, so an agent can aim inside a canvas whose size page_inspect reports.
 */

import { CONFIRMATION_RISKS, outranks, type Risk } from '../types/engine';

export interface Point { x: number; y: number }

/** Most points one drag may pass through (a stroke on a whiteboard). */
export const MAX_PATH_POINTS = 200;
/** Moves between two points: enough for a page to see a drag, not a jump. */
export const DRAG_STEPS = 12;
/** Pixels between interpolated moves on a long drag (at most this far per move). */
export const MAX_STEP_PX = 40;

/** The moves from `from` to `to`, excluding `from`: at least DRAG_STEPS, more for a long distance. */
export function interpolate(from: Point, to: Point, minSteps = DRAG_STEPS): Point[] {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(minSteps, Math.ceil(distance / MAX_STEP_PX));
  const out: Point[] = [];
  for (let i = 1; i <= steps; i += 1) {
    out.push({ x: Math.round(from.x + ((to.x - from.x) * i) / steps), y: Math.round(from.y + ((to.y - from.y) * i) / steps) });
  }
  return out;
}

/** A whole path: start, then every waypoint reached through short moves. */
export function expandPath(points: Point[]): Point[] {
  if (points.length === 0) return [];
  const out: Point[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) out.push(...interpolate(points[i - 1], points[i], 2));
  return out;
}

/**
 * How long to watch after an action in a canvas editor, from how fast the page answered just before (`rttMs`, one
 * round trip into the page). A fast page gets the short watch; a slow laptop or a busy tab gets more, up to the normal
 * watch, so a slow page is never cut short.
 */
export function adaptiveWatchMs(rttMs: number, baseMs: number, maxMs: number): number {
  const rtt = Number.isFinite(rttMs) && rttMs > 0 ? rttMs : 0;
  return Math.round(Math.min(maxMs, Math.max(baseMs, baseMs + 3 * rtt)));
}

/**
 * After the last move, how long to wait for Chrome to report a browser drag-and-drop that started late (a slow
 * machine reports it after the pointer stopped). Scaled to how slowly Chrome acknowledged the moves; 0 on a fast one.
 */
export function lateDragWaitMs(averageAckMs: number, capMs = 300): number {
  const ack = Number.isFinite(averageAckMs) && averageAckMs > 0 ? averageAckMs : 0;
  return ack < 20 ? 0 : Math.round(Math.min(capMs, 2 * ack));
}

/** A control at one end of a drag: a target the agent named, or what lies under the pointer. */
export interface DragControl { ref: string; role: string; name: string; context?: string; risk: Risk; draggable?: boolean }

/** What lies under the first and the last point of a drag, and whether it is one and the same control. */
export interface DragEnds { start: DragControl | null; end: DragControl | null; same: boolean }

export interface DragAsk { fingerprint: string; summary: string; risk: Risk; ref: string }

/**
 * Dropping onto something that deletes, pays or sends ("Trash", "Archive") is that action. Only a control that is
 * itself an action counts: a button or link, or a short-labelled zone ("Delete item", "Move to trash"). A content card
 * whose text happens to hold a risky word ("Beta invite list · Jordan") is a place in a list, not a command (found
 * making the 0.9 store screenshots).
 */
function actsOnDrop(control: DragControl): boolean {
  return ['button', 'link', 'menuitem'].includes(control.role) || control.name.trim().split(/\s+/).length <= 4;
}

/**
 * What a drag would do beyond moving something, each of which needs the person's approval:
 * - it starts and ends on one control: that is a click on it, whatever path the pointer took;
 * - it is dropped on an action (above), named by the agent or found under the last point;
 * - it presses a payment button that is not a thing to drag: some act on the press alone.
 */
export function dragAsks(
  drag: { from: DragControl; to: DragControl | null } & DragEnds, describe: (control: DragControl) => string,
): DragAsk[] {
  const risky = (control: DragControl | null): control is DragControl => control !== null && CONFIRMATION_RISKS.has(control.risk);
  const ask = (kind: string, control: DragControl, summary: string): DragAsk => ({
    fingerprint: `${kind}|${control.role}|${control.name.replace(/\s+/g, ' ').trim().toLowerCase()}`, summary, risk: control.risk, ref: control.ref,
  });
  if (drag.same) return risky(drag.start) ? [ask('drag-click', drag.start, `Click ${describe(drag.start)} (the drag starts and ends on it)`)] : [];
  const asks: DragAsk[] = [];
  if (risky(drag.start) && drag.start.risk === 'financial' && drag.start.role === 'button' && !drag.start.draggable) {
    asks.push(ask('drag-press', drag.start, `Press ${describe(drag.start)} to start a drag`));
  }
  const named = risky(drag.to) && actsOnDrop(drag.to) ? drag.to : null;
  const under = risky(drag.end) && !drag.end.draggable && actsOnDrop(drag.end) ? drag.end : null;
  const drop = named && under ? (outranks(under.risk, named.risk) ? under : named) : named ?? under;
  if (drop) asks.push(ask('drag', drop, `Drag ${describe(drag.from)} onto ${describe(drop)}`));
  return asks;
}

/** Why an offset cannot be used inside a box of `width` × `height`, or null when it can. */
export function offsetProblem(offset: Point, width: number, height: number): string | null {
  if (!Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return 'x and y must be numbers';
  if (offset.x < 0 || offset.y < 0 || offset.x > width || offset.y > height) {
    return `(${offset.x}, ${offset.y}) is outside the element, which is ${Math.round(width)}×${Math.round(height)} px`;
  }
  return null;
}
