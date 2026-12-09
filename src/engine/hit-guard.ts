/**
 * Page engine: the dispatch-time hit guard (perf wave 1 fix, R1-05).
 *
 * The worker measures the target (hitCheck), then sends Chrome's trusted press. Between the two a layout shift can
 * put another element under the click point, and nothing would notice: the click lands on a neighbour or on nothing,
 * and the result still says it clicked. The guard closes that gap in the page itself. The last hitCheck before a click
 * arms it with the element and the point; the first trusted press that arrives at that point is checked against the
 * element (or its label / click proxy). A press that would reach something else is cancelled before the page sees
 * it, together with its release and click, and the worker reads `blocked` and refuses the click ("nothing was
 * clicked"), so its retry-by-ref loop looks the target up again. A press that reaches the target disarms the guard
 * and goes through untouched. Playwright's hit-target check works the same way.
 *
 * Limits: the listeners sit on `window` in the capture phase, so a page listener registered on `window` before them
 * still runs first; only a press at the armed point (±2 px) is looked at, so the person's own clicks elsewhere are
 * never touched; the guard lasts GUARD_MS.
 */

import { composedContains } from './dom';
import { labelsOf } from './names';

/** How long an armed guard waits for the press. Re-armed by every hitCheck of the same click. */
const GUARD_MS = 1500;
/** After a cancelled press, the rest of its sequence (release, click, a second press of a double click) is cancelled too, this long after the last one. */
const SEQUENCE_TAIL_MS = 300;
/** CDP sends the press at the armed point; allow for rounding. */
const POINT_SLACK_PX = 2;

const PRESSES = new Set(['pointerdown', 'mousedown']);
const SEQUENCE = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu'];

export type GuardOutcome = 'none' | 'waiting' | 'hit' | 'blocked';

interface Guard {
  el: Element;
  proxy: Element | null;
  point: { x: number; y: number };
  timer: ReturnType<typeof setTimeout>;
}

let guard: Guard | null = null;
/** How the last guard ended, until the worker reads it. */
let ended: GuardOutcome = 'none';
/** Points of cancelled presses whose release and click may still arrive; kept even when a new guard is armed. */
let tails: Array<{ point: { x: number; y: number }; until: number }> = [];
let listening = false;

/** The listeners are on only while a guard or a tail needs them. */
function sync(): void {
  tails = tails.filter((tail) => tail.until > performance.now());
  const want = guard !== null || tails.length > 0;
  if (want === listening) return;
  listening = want;
  for (const type of SEQUENCE) {
    if (want) window.addEventListener(type, onEvent, { capture: true });
    else window.removeEventListener(type, onEvent, { capture: true });
  }
}

function end(outcome: GuardOutcome): void {
  if (!guard) return;
  clearTimeout(guard.timer);
  guard = null;
  ended = outcome;
  sync();
}

function near(event: MouseEvent, point: { x: number; y: number }): boolean {
  return Math.abs(event.clientX - point.x) <= POINT_SLACK_PX && Math.abs(event.clientY - point.y) <= POINT_SLACK_PX;
}

function reaches(g: Guard, event: Event): boolean {
  const first = event.composedPath()[0];
  const hit = first instanceof Element ? first : event.target instanceof Element ? event.target : null;
  if (!hit) return false;
  return composedContains(g.el, hit) || (g.proxy !== null && composedContains(g.proxy, hit)) ||
    (hit instanceof HTMLLabelElement && labelsOf(g.el).includes(hit));
}

function cancel(event: Event, point: { x: number; y: number }): void {
  event.preventDefault();
  event.stopImmediatePropagation();
  const until = performance.now() + SEQUENCE_TAIL_MS;
  const tail = tails.find((t) => t.point.x === point.x && t.point.y === point.y);
  if (tail) tail.until = until;
  else tails.push({ point, until });
  setTimeout(sync, SEQUENCE_TAIL_MS + 10);
}

function onEvent(event: Event): void {
  if (!event.isTrusted || !(event instanceof MouseEvent)) return;
  const now = performance.now();
  const tail = tails.find((t) => t.until > now && near(event, t.point));
  if (tail) {
    cancel(event, tail.point);
    return;
  }
  const g = guard;
  // Only a press at the armed point decides; a stray release or click before it is not this click.
  if (!g || !PRESSES.has(event.type) || !near(event, g.point)) return;
  if (reaches(g, event)) {
    end('hit');
    return;
  }
  cancel(event, g.point);
  end('blocked');
}

/** Arm (or re-arm) the guard for a click about to be sent at `point`. */
export function armHitGuard(el: Element, proxy: Element | null, point: { x: number; y: number }): void {
  if (guard) clearTimeout(guard.timer);
  ended = 'none';
  guard = { el, proxy, point, timer: setTimeout(() => end('none'), GUARD_MS) };
  sync();
}

/** The click will not be sent (refused, or the element is gone): no guard is left armed. */
export function disarmHitGuard(): void {
  if (!guard) return;
  clearTimeout(guard.timer);
  guard = null;
  sync();
}

/**
 * What became of the click: `hit` (it reached the target), `blocked` (cancelled: nothing was clicked), `waiting` (no
 * press has arrived yet; the guard stays armed) or `none` (no guard, or it expired with no press). A decided outcome
 * is reported once.
 */
export function hitGuardOutcome(): GuardOutcome {
  if (guard) return 'waiting';
  const outcome = ended;
  ended = 'none';
  return outcome;
}
