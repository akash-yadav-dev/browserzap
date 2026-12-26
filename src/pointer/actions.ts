/**
 * Pointer feature, service-worker side (0.9, backlog E-15): `element_drag` and the point an `element_click` offset
 * names. Everything goes through Chrome's trusted input: press, move through the points, release. A page that uses the
 * browser's own drag and drop (`draggable`, drop zones) gets Chrome's drag events too, through
 * `Input.setInterceptDrags`, the way a real drag would deliver them.
 *
 * The rules a drag shares with a click (target resolution, verification pages, approvals) come in through the kit,
 * so this module imports no other feature.
 */

import { onCdpEvent } from '../actions/cdp-events';
import type { ActionResult } from '../types/protocol';
import type { ResolvedTarget, Target } from '../types/engine';
import type { ActionContext, ApprovalRequest } from '../actions/context';
import { pageState } from '../actions/context';
import { engine } from '../actions/engine-client';
import { cdp, ensureDebuggerAttached } from '../actions/debugger';
import { sendInput, yieldAt } from '../actions/input';
import { ActionFailure, completed, fromEngine } from '../actions/results';
import { observeAfter, type Observation } from '../actions/verify';
import { dragAsks, type DragEnds, expandPath, interpolate, lateDragWaitMs, MAX_PATH_POINTS, type Point } from './rules';
import { poll } from '../actions/polling';

type Params = Record<string, unknown>;

/** What the drag borrows from the action dispatcher. */
export interface PointerKit {
  checkPage(ctx: ActionContext): Promise<{ origin: string; url: string }>;
  settle(ctx: ActionContext): Promise<{ settledMs: number; canvas: string | null; watchMs: number }>;
  resolve(ctx: ActionContext, target: Target, waitMs: number): Promise<ResolvedTarget>;
  targetWait(params: Params): number;
  gate(ctx: ActionContext, resolved: ResolvedTarget): void;
  approve(ctx: ActionContext, request: ApprovalRequest, approvalId: string | undefined, ref: string | undefined): Promise<void>;
  describe(r: { role: string; name: string; context?: string }): string;
  caveat(app: string): string;
}

/** Viewport points for offsets inside the element behind `ref`. */
export async function offsetPoints(ctx: ActionContext, ref: string, offsets: Point[]): Promise<{ points: Point[]; width: number; height: number }> {
  const result = await engine<{ ok: true; points: Point[]; width: number; height: number } | { ok: false; code: string; message: string }>(
    ctx.tabId, 'pointerPoints', { ref, offsets },
  );
  if (!result.ok) throw fromEngine(result as never);
  return result;
}

function pointOf(value: unknown, name: string): Point {
  const p = value as Point | undefined;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new ActionFailure('INVALID_ARGUMENT', `${name} needs numeric x and y.`);
  return { x: p.x, y: p.y };
}

function onScreen(p: Point): boolean {
  return p.x >= 0 && p.y >= 0;
}

/** The controls under the first and last point of a drag. */
async function underEnds(ctx: ActionContext, waypoints: Point[]): Promise<DragEnds> {
  const { start, end, same } = await engine<{ ok: true } & DragEnds>(ctx.tabId, 'pressTarget', { start: waypoints[0], end: waypoints[waypoints.length - 1] });
  return { start, end, same };
}

export async function doDrag(id: string, ctx: ActionContext, params: Params, kit: PointerKit): Promise<ActionResult> {
  const t0 = Date.now();
  const page = await kit.checkPage(ctx);
  const { settledMs, canvas, watchMs } = await kit.settle(ctx);
  const wait = Math.max(0, kit.targetWait(params) - settledMs);
  const from = await kit.resolve(ctx, params.from as Target, wait);
  kit.gate(ctx, from);

  const path = Array.isArray(params.path) ? (params.path as unknown[]) : null;
  let to: ResolvedTarget | null = null;
  let waypoints: Point[] = [];
  /** Both ends of a drag onto an element, measured now (the page engine resolves each ref by role and name again). */
  let pair: (() => Promise<{ start: Point; end: Point }>) | null = null;
  const measurePair = (target: ResolvedTarget) => async () => {
    const measured = await engine<{ ok: true; start: Point; end: Point } | { ok: false; code: string; message: string }>(ctx.tabId, 'pointerPair', {
      fromRef: from.ref, toRef: target.ref,
      ...(params.fromOffset ? { fromOffset: pointOf(params.fromOffset, 'fromOffset') } : {}),
      ...(params.toOffset ? { toOffset: pointOf(params.toOffset, 'toOffset') } : {}),
    });
    if (!measured.ok) throw fromEngine(measured as never);
    return measured;
  };
  if (path) {
    if (path.length < 2 || path.length > MAX_PATH_POINTS) {
      throw new ActionFailure('INVALID_ARGUMENT', `path needs 2 to ${MAX_PATH_POINTS} points (offsets inside the "from" element).`);
    }
    waypoints = (await offsetPoints(ctx, from.ref, path.map((p, i) => pointOf(p, `path[${i}]`)))).points;
  } else {
    const start = params.fromOffset ? (await offsetPoints(ctx, from.ref, [pointOf(params.fromOffset, 'fromOffset')])).points[0] : from.point;
    if (!start) throw new ActionFailure('TARGET_NOT_INTERACTABLE', `${kit.describe(from)} has no visible point to press.`);
    let end: Point | undefined;
    if (params.to) {
      to = await kit.resolve(ctx, params.to as Target, wait);
      // Resolving the drop target may have scrolled the page: measure both ends again, together (E-22).
      pair = measurePair(to);
      const measured = await pair();
      waypoints = [measured.start, measured.end];
      end = measured.end;
    } else if (params.by) {
      const by = params.by as { dx?: number; dy?: number };
      if (!Number.isFinite(by.dx ?? 0) || !Number.isFinite(by.dy ?? 0)) throw new ActionFailure('INVALID_ARGUMENT', 'by needs numeric dx and dy.');
      end = { x: Math.round(start.x + (by.dx ?? 0)), y: Math.round(start.y + (by.dy ?? 0)) };
      if (!onScreen(end)) throw new ActionFailure('INVALID_ARGUMENT', 'The drag would end off screen; use a smaller dx/dy.');
    } else {
      throw new ActionFailure('INVALID_ARGUMENT', 'Say where to drag: to (an element), by ({ dx, dy } pixels) or path (points inside "from").');
    }
    if (!to) waypoints = [start, end];
  }

  // Dropping onto something that deletes, pays or sends is that action: it asks first (`dragAsks`). The ends are judged
  // by what is under the pointer too, not only by the names the agent gave: a drag that comes back to where it started
  // is a click, and one that ends on a menu item can choose it.
  const ends = await underEnds(ctx, waypoints);
  const asks = dragAsks({ from, to, ...ends }, kit.describe);
  if (asks.length > 1) {
    throw new ActionFailure('INVALID_ARGUMENT', `This drag would do two things that each need the user's approval (${asks.map((a) => a.summary).join('; ')}), so nothing was dragged.`, {
      nextAction: 'Start or end the drag somewhere else, or do the two things one at a time.',
    });
  }
  const ask = asks[0];
  if (ask) {
    await kit.approve(ctx, { fingerprint: ask.fingerprint, origin: page.origin, summary: ask.summary, risk: ask.risk, docId: from.docId, url: page.url }, params.approvalId as string | undefined, ask.ref);
    // The approval may have been held for a while: both ends are measured again, and a page that renamed, replaced
    // or removed either element in the meantime is STALE_SNAPSHOT, so the drop never goes where the person did not look.
    if (pair) {
      const measured = await pair();
      waypoints = [measured.start, measured.end];
    }
    const now = dragAsks({ from, to, ...await underEnds(ctx, waypoints) }, kit.describe);
    if (now.length !== 1 || now[0].fingerprint !== ask.fingerprint) {
      throw new ActionFailure('STALE_SNAPSHOT', 'The page changed while waiting for approval, so the drag would do something else now. Nothing was dragged.', {
        nextAction: 'Run page_inspect and start the drag again.',
      });
    }
  }

  try {
    await ensureDebuggerAttached(ctx.tabId);
  } catch (err) {
    if (err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED') {
      throw new ActionFailure('PERMISSION_REQUIRED', 'A drag needs Chrome\'s trusted input, and the debugger could not attach to this tab.', {
        nextAction: 'Allow BrowserZap to control the tab and retry.',
      });
    }
    throw err;
  }

  const tFound = Date.now();
  const before = await engine<Observation>(ctx.tabId, 'observe', {});
  const start = waypoints[0];
  const end = waypoints[waypoints.length - 1];
  if (!from.hidden) {
    const moved = await engine<{ mutations?: number }>(ctx.tabId, 'cursor', { phase: 'move', point: start, marker: 'arrow' }, 1500).catch(() => null);
    if (moved && typeof moved.mutations === 'number') before.mutations = moved.mutations;
  }
  const moves = path ? expandPath(waypoints).slice(1) : interpolate(start, end);
  // The arrow rides along: about 30 updates for the whole drag, not awaited, so the person sees it pull the shape.
  const every = Math.max(1, Math.ceil(moves.length / 30));
  const onMove = from.hidden ? undefined : (p: Point, i: number) => {
    if (i % every === 0 || i === moves.length - 1) engine(ctx.tabId, 'cursor', { phase: 'follow', point: p, marker: 'arrow' }, 1500).catch(() => {});
  };
  const tStart = Date.now();
  const html5 = await dispatchDrag(ctx.tabId, start, moves, onMove);
  const tDropped = Date.now();
  if (!from.hidden) engine(ctx.tabId, 'cursor', { phase: 'click', point: end, label: 'drop', marker: 'arrow' }, 1500).catch(() => {});

  const evidence = await observeAfter(ctx, { docId: before.docId, mutations: before.mutations, at: before.at, url: before.url }, undefined, watchMs);
  evidence.input = 'trusted';
  if (ask) evidence.risk = ask.risk;
  evidence.drag = html5 ? 'html5' : 'mouse';
  evidence.points = moves.length + 1;
  // Where the time went, so a slow drag can be told apart from a slow page (milliseconds).
  evidence.timing = { find: tFound - t0, prepare: tStart - tFound, drag: tDropped - tStart, watch: Date.now() - tDropped };
  if (settledMs > 0) evidence.waitedForSettleMs = settledMs;
  const what = to ? `${kit.describe(from)} onto ${kit.describe(to)}`
    : path ? `along ${waypoints.length} points in ${kit.describe(from)}` : `${kit.describe(from)} by (${end.x - start.x}, ${end.y - start.y}) px`;
  const payload = { ref: from.ref, element: { role: from.role, name: from.name }, ...(to ? { to: { ref: to.ref, role: to.role, name: to.name } } : {}) };
  if (canvas) {
    evidence.canvasEditor = canvas;
    evidence.verified = false;
    return completed(id, `Dragged ${what}.${kit.caveat(canvas)}`, { evidence, payload }, await pageState(ctx.tabId));
  }
  const summary = evidence.noObservableChange ? `Dragged ${what}, but no page change was observed.` : `Dragged ${what}; the page changed.`;
  return completed(id, summary, {
    evidence,
    payload,
    ...(evidence.noObservableChange ? { nextAction: 'Check with page_inspect or screenshot_capture; some widgets need the press on a handle (fromOffset) or a slower path.' } : {}),
  }, await pageState(ctx.tabId));
}

/**
 * Press at `start`, move through `moves`, release at the last one. Each event waits at most INPUT_ACK_MS for Chrome's
 * acknowledgement (sendInput): a tab in the background renders rarely, and waiting for every frame made a drag there
 * take minutes. The events stay in order on the debugger channel. Returns true when the page started a browser drag
 * and drop: Chrome hands it to us (`Input.dragIntercepted`) and we deliver dragenter/dragover/drop like a real drag.
 */
async function dispatchDrag(tabId: number, start: Point, moves: Point[], onMove?: (p: Point, i: number) => void): Promise<boolean> {
  let data: unknown = null;
  const listener = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
    if (source.tabId === tabId && method === 'Input.dragIntercepted') data = (params as { data?: unknown } | undefined)?.data ?? null;
  };
  const stopListening = onCdpEvent(['Input.dragIntercepted'], listener);
  await cdp(tabId, 'Input.setInterceptDrags', { enabled: true }).catch(() => {});
  let dragging = false;
  const last = moves[moves.length - 1] ?? start;
  try {
    // Stop, the approval card and Done step aside where the button goes down. A release over one of them after a press
    // elsewhere is no click on it (a click needs both on the same element), so only the press needs it.
    await yieldAt(tabId, [start]);
    await sendInput(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y });
    await sendInput(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
    // Each move waits for Chrome's acknowledgement (bounded): a fast page moves at full speed, a slow one paces it.
    let ackTotal = 0;
    let acks = 0;
    for (const [i, p] of moves.entries()) {
      onMove?.(p, i);
      const sent = Date.now();
      if (data) {
        // The page started a browser drag: it needs to see the pointer enter, move over the target and drop, not every
        // pixel. Each dragover waits for Chrome, so only every third point and the last one are sent (E-22: a drop on
        // SortableJS took 6 s).
        if (dragging && i % 3 !== 0 && i !== moves.length - 1) continue;
        await sendInput(tabId, 'Input.dispatchDragEvent', { type: dragging ? 'dragOver' : 'dragEnter', x: p.x, y: p.y, data });
        dragging = true;
      } else {
        await sendInput(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 });
      }
      ackTotal += Date.now() - sent;
      acks += 1;
    }
    // A slow machine may report the browser drag only after the pointer stopped: give it a moment (scaled to how
    // slow the moves were, nothing on a fast one) before letting go, so the drop is not lost.
    const lateMs = data ? 0 : lateDragWaitMs(acks ? ackTotal / acks : 0);
    if (lateMs > 0) await poll<true>({ budgetMs: lateMs, intervalMs: 20 }, async () => (data ? { done: true, value: true } : { done: false }));
    if (data) {
      if (!dragging) await sendInput(tabId, 'Input.dispatchDragEvent', { type: 'dragEnter', x: last.x, y: last.y, data });
      await sendInput(tabId, 'Input.dispatchDragEvent', { type: 'drop', x: last.x, y: last.y, data });
    }
    await sendInput(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, button: 'left', buttons: 0, clickCount: 1 });
  } finally {
    stopListening();
    await cdp(tabId, 'Input.setInterceptDrags', { enabled: false }).catch(() => {});
  }
  return data !== null;
}
