/**
 * Page engine: the synthetic cursor, its click ripple, the action label and the
 * field outline.
 *
 * Visual only. Trusted input still goes through CDP at the resolved point, so
 * the OS pointer never moves. Everything lives in a closed shadow root, is
 * pointer-transparent, animates with transform/opacity only, and removes itself
 * shortly after the last action. It never reads page text or a field's value:
 * the label is built by the action layer from the resolved target's accessible
 * name, and a target that is sensitive is named only by its verb.
 */

import { stepAside } from './indicator';
import { type Box, CURSOR_HOST_ATTR, type Host, accent, ensureHost, reducedMotion, setStyle } from './overlay';
import { state } from './state';

const MOVE_MIN_MS = 90;
const MOVE_MAX_MS = 240;
const HIDE_AFTER_MS = 900;

type Point = { x: number; y: number };

interface Parts {
  cursor: HTMLElement;
  ripple: HTMLElement;
  label: HTMLElement;
  outline: HTMLElement;
}

let host: Host | null = null;
let parts: Parts | null = null;
let lastPoint: Point | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

/** Position the arrow so its tip sits exactly on the resolved point. */
function at(point: Point): string {
  return `translate3d(${point.x - 1}px, ${point.y - 1}px, 0)`;
}

function clearHideTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function cancelAnimations(el: HTMLElement): void {
  el.getAnimations().forEach((animation) => animation.cancel());
}

function createParts(root: ShadowRoot): Parts {
  const accentColors = accent();

  const cursor = document.createElement('div');
  setStyle(cursor, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '18px',
    height: '22px',
    'transform-origin': '1px 1px',
    'will-change': 'transform, opacity',
    opacity: '0',
    'pointer-events': 'none',
  });

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '22');
  svg.setAttribute('viewBox', '0 0 18 22');
  svg.setAttribute('aria-hidden', 'true');
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  arrow.setAttribute('d', 'M1 1v16.2l4.4-4 2.7 7.2 2.9-1.2-2.7-7.1 5.9-.5z');
  arrow.setAttribute('fill', '#ffffff');
  arrow.setAttribute('stroke', '#111111');
  arrow.setAttribute('stroke-width', '1.4');
  arrow.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(arrow);
  cursor.appendChild(svg);

  const ripple = document.createElement('div');
  setStyle(ripple, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '30px',
    height: '30px',
    'border-radius': '50%',
    'box-sizing': 'border-box',
    border: `2px solid ${accentColors.strong}`,
    background: accentColors.soft,
    opacity: '0',
    'pointer-events': 'none',
  });

  const label = document.createElement('div');
  setStyle(label, {
    position: 'absolute',
    left: '0',
    top: '0',
    'max-width': '160px',
    padding: '2px 7px',
    'border-radius': '5px',
    background: 'rgba(17, 17, 17, 0.9)',
    color: '#ffffff',
    'box-shadow': '0 2px 8px rgba(0, 0, 0, 0.28)',
    font: '600 10px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'white-space': 'nowrap',
    'text-overflow': 'ellipsis',
    overflow: 'hidden',
    opacity: '0',
    'pointer-events': 'none',
  });
  label.textContent = 'click';

  // Drawn over the field being typed into: an outline only, never a style on
  // the page's own element.
  const outline = document.createElement('div');
  setStyle(outline, {
    position: 'absolute',
    left: '0',
    top: '0',
    'box-sizing': 'border-box',
    border: `2px solid ${accentColors.strong}`,
    'border-radius': '6px',
    'box-shadow': `0 0 0 3px ${accentColors.soft}`,
    opacity: '0',
    'will-change': 'opacity',
    'pointer-events': 'none',
  });

  root.append(outline, ripple, cursor, label);
  return { cursor, ripple, label, outline };
}

/** Build the overlay on demand. A page that removes it gets a fresh one. */
function ensureOverlay(): Parts | null {
  if (host?.el.isConnected && parts) return parts;
  const fresh = ensureHost(host, CURSOR_HOST_ATTR);
  host = fresh;
  if (!fresh) {
    parts = null;
    return null;
  }
  parts = createParts(fresh.root);
  return parts;
}

/**
 * Send the arrow to `point`. Returns the running glide, or null when it was
 * placed instantly (first appearance, reduced motion, or a negligible move).
 */
function glide(p: Parts, point: Point): Animation | null {
  const from = lastPoint;
  lastPoint = point;
  cancelAnimations(p.cursor);
  p.cursor.style.opacity = '1';
  if (!from || reducedMotion() || Math.hypot(point.x - from.x, point.y - from.y) < 2) {
    p.cursor.style.transform = at(point);
    return null;
  }
  const distance = Math.hypot(point.x - from.x, point.y - from.y);
  const duration = Math.max(MOVE_MIN_MS, Math.min(MOVE_MAX_MS, distance / 3));
  p.cursor.style.transform = at(from);
  return p.cursor.animate(
    [{ transform: at(from) }, { transform: at(point) }],
    { duration, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
  );
}

async function move(point: Point): Promise<void> {
  const p = ensureOverlay();
  if (!p) return;
  // The click the agent is about to make lands here: keep Stop out of its way.
  stepAside(point);
  clearHideTimer();
  const first = lastPoint === null;
  const running = glide(p, point);
  if (first && !reducedMotion()) {
    cancelAnimations(p.cursor);
    p.cursor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
  }
  if (!running) return;
  const duration = Number(running.effect?.getTiming().duration) || MOVE_MAX_MS;
  // The bound only covers a frame that never arrives; the glide itself wins.
  await Promise.race([
    running.finished.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, duration + 120)),
  ]);
  p.cursor.style.transform = at(point);
  running.cancel();
}

/** Drop the label beside the arrow, fade it in and out. */
function showLabel(p: Parts, point: Point, text: string): void {
  cancelAnimations(p.label);
  p.label.textContent = text || 'click';
  p.label.style.transform = `translate3d(${point.x + 12}px, ${point.y + 14}px, 0)`;
  if (reducedMotion()) {
    p.label.style.opacity = '1';
    return;
  }
  p.label.animate(
    [
      { opacity: 0, transform: `translate3d(${point.x + 12}px, ${point.y + 20}px, 0)` },
      { opacity: 1, transform: `translate3d(${point.x + 12}px, ${point.y + 14}px, 0)`, offset: 0.18 },
      { opacity: 1, transform: `translate3d(${point.x + 12}px, ${point.y + 14}px, 0)`, offset: 0.7 },
      { opacity: 0, transform: `translate3d(${point.x + 12}px, ${point.y + 10}px, 0)` },
    ],
    { duration: 700, easing: 'ease-out' },
  );
}

/** Outline the target's own box (page coordinates, as `resolve` reports it). */
function showOutline(p: Parts, box: Box): void {
  cancelAnimations(p.outline);
  const x = Math.round(box.x - scrollX);
  const y = Math.round(box.y - scrollY);
  setStyle(p.outline, {
    width: `${Math.max(1, Math.round(box.width))}px`,
    height: `${Math.max(1, Math.round(box.height))}px`,
    transform: `translate3d(${x}px, ${y}px, 0)`,
  });
  if (reducedMotion()) {
    p.outline.style.opacity = '1';
    return;
  }
  p.outline.animate(
    [
      { opacity: 0 },
      { opacity: 1, offset: 0.15 },
      { opacity: 1, offset: 0.7 },
      { opacity: 0 },
    ],
    { duration: 900, easing: 'ease-out' },
  );
}

function click(point: Point, labelText: string): void {
  const p = ensureOverlay();
  if (!p) return;
  stepAside(point);
  clearHideTimer();
  cancelAnimations(p.cursor);
  cancelAnimations(p.ripple);
  cancelAnimations(p.outline);
  p.outline.style.opacity = '0';
  p.cursor.style.opacity = '1';
  p.cursor.style.transform = at(point);
  showLabel(p, point, labelText);

  if (!reducedMotion()) {
    p.cursor.animate(
      [
        { transform: `${at(point)} scale(1)` },
        { transform: `${at(point)} scale(0.86)`, offset: 0.35 },
        { transform: `${at(point)} scale(1)` },
      ],
      { duration: 180, easing: 'ease-out' },
    );
    p.ripple.animate(
      [
        {
          transform: `translate3d(${point.x - 15}px, ${point.y - 15}px, 0) scale(0.25)`,
          opacity: 0.9,
        },
        {
          transform: `translate3d(${point.x - 15}px, ${point.y - 15}px, 0) scale(1.3)`,
          opacity: 0,
        },
      ],
      { duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
  }

  lastPoint = point;
  hideTimer = setTimeout(() => hide(false), HIDE_AFTER_MS);
}

/**
 * A fill or a choice: the arrow glides to the target and the label appears
 * there. The glide is not awaited — the page has already been written to, and
 * the caller should not pay for the animation.
 */
function flash(point: Point, labelText: string, box: Box | null): void {
  const p = ensureOverlay();
  if (!p) return;
  clearHideTimer();
  cancelAnimations(p.outline);
  p.outline.style.opacity = '0';
  glide(p, point);
  showLabel(p, point, labelText);
  if (box) showOutline(p, box);
  hideTimer = setTimeout(() => hide(false), HIDE_AFTER_MS);
}

function hide(immediate: boolean): void {
  clearHideTimer();
  if (!host) return;
  const node = host;
  host = null;
  parts = null;
  lastPoint = null;
  if (immediate || reducedMotion() || typeof node.el.animate !== 'function') {
    node.el.remove();
    return;
  }
  const fade = node.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out' });
  const done = () => node.el.remove();
  fade.finished.then(done).catch(done);
  setTimeout(done, 220);
}

/**
 * Engine operation. `move` waits for the glide so the click lands after the
 * cursor arrives; `click` starts the press and ripple and returns at once;
 * `type` glides, labels and outlines without blocking; `hide` clears the
 * overlay (immediate when a screenshot is about to be taken).
 */
export async function cursor(args: Record<string, unknown>): Promise<unknown> {
  const phase = String(args.phase ?? 'move');
  if (phase === 'hide') {
    hide(args.immediate === true);
    return { ok: true };
  }
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };

  const point = args.point as Point | undefined;
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { ok: true, skipped: true };
  }
  const label = typeof args.label === 'string' ? args.label.slice(0, 24) : '';
  if (phase === 'click' || phase === 'press') {
    click(point, label);
    return { ok: true };
  }
  if (phase === 'type' || phase === 'label') {
    const box = args.rect as Box | undefined;
    const rect = box && Number.isFinite(box.width) && Number.isFinite(box.height)
      ? { x: box.x, y: box.y, width: box.width, height: box.height }
      : null;
    flash(point, label || 'type', rect);
    return { ok: true };
  }
  await move(point);
  return { ok: true, mutations: state.mutations };
}
