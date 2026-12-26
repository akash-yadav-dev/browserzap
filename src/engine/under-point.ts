/**
 * Page engine: which control a press at one point of the page acts on.
 *
 * A click is judged by its target, but a press goes to whatever is under the pointer: a "Delete" button in the middle
 * of a card, the control under a click's `offset`, the place where a drag starts and ends. A press and a release on one
 * control is a click on it, however the pointer got there, so those points are judged by the same words as a click.
 */

import { CONFIRMATION_RISKS, outranks, type PressedControl, type Risk } from '../types/engine';
import { effectiveName, effectiveRole, isClickableElement } from './clickable';
import { nearestContainer } from './context';
import { clip, parentOf } from './dom';
import { refFor, riskOf } from './entries';
import { accessibleName, isInteractive, roleOf } from './names';
import { isOverlayNode } from './overlay';
import { MAX_CONTEXT, MAX_NAME } from './vocabulary';

/** Bounds on the walks: nested shadow roots on the way down, ancestors on the way up. */
const MAX_SHADOW_DEPTH = 20;
const MAX_ANCESTORS = 40;

/** The innermost element at a viewport point, open shadow roots entered, BrowserZap's own overlays looked through. */
function deepHit(x: number, y: number): Element | null {
  let root: Document | ShadowRoot = document;
  let hit: Element | null = null;
  for (let depth = 0; depth < MAX_SHADOW_DEPTH; depth += 1) {
    const next: Element | undefined = root.elementsFromPoint(x, y).find((el) => !isOverlayNode(el));
    if (!next || next === hit) return hit;
    hit = next;
    if (!next.shadowRoot) return hit;
    root = next.shadowRoot;
  }
  return hit;
}

/**
 * The control under a point: the innermost control or clickable region there (a label counts as its field), or the
 * control around it when that one commits to more, because the press bubbles up to it.
 */
function controlAt(x: number, y: number): { el: Element; role: string; name: string; risk: Risk } | null {
  let found: { el: Element; role: string; name: string; risk: Risk } | null = null;
  let el = deepHit(x, y);
  for (let i = 0; el && i < MAX_ANCESTORS; i += 1, el = parentOf(el)) {
    const control: Element = (el instanceof HTMLLabelElement && el.control) || el;
    const semantic = isInteractive(control);
    if (!semantic && (found || !isClickableElement(control))) continue;
    const role = semantic ? roleOf(control) : effectiveRole(control);
    const { name } = semantic ? accessibleName(control) : effectiveName(control, role);
    const risk = riskOf(control, role, name);
    if (!found || outranks(risk, found.risk)) found = { el: control, role, name, risk };
  }
  return found;
}

function report(found: { el: Element; role: string; name: string; risk: Risk }): PressedControl {
  const context = nearestContainer(found.el);
  const handle = found.el.closest('[draggable="true"],[aria-roledescription]');
  return {
    ref: refFor(found.el, found.role, found.name, context),
    role: found.role,
    name: clip(found.name, MAX_NAME),
    ...(context ? { context: clip(context, MAX_CONTEXT) } : {}),
    risk: found.risk,
    draggable: handle !== null && (handle.getAttribute('draggable') === 'true' || /drag|sort/i.test(handle.getAttribute('aria-roledescription') ?? '')),
  };
}

/** The control a click at `point` would press instead of `target`, when it needs an approval and commits to more. */
export function riskierUnder(target: Element, risk: Risk, point: { x: number; y: number }): PressedControl | null {
  const under = controlAt(point.x, point.y);
  return under && under.el !== target && CONFIRMATION_RISKS.has(under.risk) && outranks(under.risk, risk) ? report(under) : null;
}

/** Operation `pressTarget { start, end? }`: the controls under the two points, and whether they are the same one. */
export function pressTarget(args: Record<string, unknown>) {
  const at = (value: unknown) => {
    const p = value as { x?: number; y?: number } | undefined;
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? controlAt(Number(p.x), Number(p.y)) : null;
  };
  const start = at(args.start);
  const end = at(args.end);
  return {
    ok: true,
    start: start ? report(start) : null,
    end: end ? report(end) : null,
    same: start !== null && end !== null && start.el === end.el,
  };
}
