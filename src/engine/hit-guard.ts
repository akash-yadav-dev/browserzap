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
 *
 * Ids (fix round 3, V3-1): every click attempt arms its guard under its own id, which only grows. Arming with an older
 * id, and disarming or reading with an id that is not the current guard's, do nothing to the current guard, so a late
 * aim or disarm from a refused attempt can never end or replace the guard a retry has just armed. A call without an
 * id acts on whatever guard is armed (the engine tests use it).
 *
 * A disarm also retires its id for good (fix round 4, V4-1): the worker sends it when an aim did not answer in time,
 * and it can reach the page while that same aim is still gliding, before the aim has armed anything. The aim's arm
 * that follows carries a retired id and is ignored, so no guard is left armed to cancel the person's own press. A
 * retry has a newer id and arms normally.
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
  id: number | undefined;
  el: Element;
  proxy: Element | null;
  point: { x: number; y: number };
  timer: ReturnType<typeof setTimeout>;
}

let guard: Guard | null = null;
/** How the last guard ended, and under which id, until the worker reads it. */
let ended: { id: number | undefined; outcome: GuardOutcome } = { id: undefined, outcome: 'none' };
/** The newest id ever armed: an arm with an older id is a late call from a refused attempt and is ignored. */
let newestId = -Infinity;
/** The highest id ever disarmed: that attempt was refused, so an arm with this id or an older one is ignored (V4-1). */
let retiredId = -Infinity;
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
  ended = { id: guard.id, outcome };
  guard = null;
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

/** Whether a call with `id` is about the current guard (no id: any guard). */
function current(id: number | undefined): boolean {
  return guard !== null && (id === undefined || guard.id === id);
}

/**
 * Arm (or re-arm) the guard for a click about to be sent at `point`. Returns false when `id` is older than the newest
 * armed id, or was already disarmed: a late call from an attempt that was already refused, which must not replace a
 * newer guard nor arm one that nothing will ever press or disarm.
 */
export function armHitGuard(el: Element, proxy: Element | null, point: { x: number; y: number }, id?: number): boolean {
  if (id !== undefined) {
    if (id < newestId || id <= retiredId) return false;
    newestId = id;
  }
  if (guard) clearTimeout(guard.timer);
  ended = { id, outcome: 'none' };
  guard = { id, el, proxy, point, timer: setTimeout(() => end('none'), GUARD_MS) };
  sync();
  return true;
}

/**
 * The click will not be sent (refused, or the element is gone): its guard is not left armed, and its id is retired,
 * so its own aim arriving later cannot arm it again (V4-1). Another id's guard stays.
 */
export function disarmHitGuard(id?: number): void {
  if (id !== undefined) retiredId = Math.max(retiredId, id);
  const g = guard;
  if (!g || !current(id)) return;
  clearTimeout(g.timer);
  guard = null;
  sync();
}

/**
 * What became of the click with `id`: `hit` (it reached the target), `blocked` (cancelled: nothing was clicked),
 * `waiting` (no press has arrived yet; the guard stays armed) or `none` (no such guard, it was replaced or disarmed,
 * or it expired with no press: the guard never saw the press). A decided outcome is reported once.
 */
export function hitGuardOutcome(id?: number): GuardOutcome {
  if (current(id)) return 'waiting';
  if (id !== undefined && ended.id !== id) return 'none';
  const outcome = ended.outcome;
  ended = { id: undefined, outcome: 'none' };
  return outcome;
}
