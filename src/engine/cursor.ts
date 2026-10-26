/**
 * Page engine: the synthetic cursor, its click ripple, the action label, the
 * field outline, and the text caret.
 *
 * Visual only. Trusted input still goes through CDP at the resolved point, so
 * the OS pointer never moves. Everything lives in a closed shadow root, is
 * pointer-transparent, animates with transform/opacity only, and ignores the
 * page entirely. It never reads page text or a field's value: the label is
 * built by the action layer from the resolved target's accessible name, and a
 * target that is sensitive is named only by its verb. (The caret measures the
 * field's own text to find its end; the measurement never leaves the page.)
 *
 * The marker stays parked at the last action point while the session is working
 * — it used to remove itself 900 ms after the click, so the person could never
 * see where the agent was — and goes with the same idle timing as the "agent in
 * control" indicator. When the agent's focus is in a text field the marker is a
 * blinking I-beam caret at the end of that field's text instead of an arrow, so
 * the person can see typing is about to happen there.
 */

import { INDICATOR_IDLE_MS, stepAside } from './indicator';
import { deepActiveElement, editableOf } from './interact';
import {
  type Box, type Host, type Point, CURSOR_HOST_ATTR, accent, element, ensureHost, reducedMotion, setStyle,
} from './overlay';
import { state } from './state';

const MOVE_MIN_MS = 90;
const MOVE_MAX_MS = 240;
/** A caret blinks like the one the browser draws in a field. */
const BLINK_MS = 560;

interface Parts {
  cursor: HTMLElement;
  ripple: HTMLElement;
  label: HTMLElement;
  outline: HTMLElement;
  caret: HTMLElement;
}

/** One drawing request, kept so a tab that becomes visible can show it again. */
interface Draw {
  phase: string;
  point: Point;
  label: string;
  rect: Box | null;
  marker: 'arrow' | 'caret';
}

let host: Host | null = null;
let parts: Parts | null = null;
let lastPoint: Point | null = null;
let lastDraw: Draw | null = null;
/** The session is working: keep the marker parked. */
let live = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

/** Position the arrow so its tip sits exactly on the resolved point. */
function at(point: Point): string {
  return `translate3d(${point.x - 1}px, ${point.y - 1}px, 0)`;
}

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function cancelAnimations(el: HTMLElement): void {
  el.getAnimations().forEach((animation) => animation.cancel());
}

function createParts(root: ShadowRoot): Parts {
  const accentColors = accent();

  const cursor = document.createElement('div');
  cursor.setAttribute('data-bz-marker', 'arrow');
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

  // A text caret: a thin I-beam coloured with the brand accent, outlined in
  // white so it reads on any field background.
  const caret = element({
    position: 'absolute',
    left: '0',
    top: '0',
    width: '9px',
    height: '18px',
    display: 'none',
    opacity: '0',
    'pointer-events': 'none',
    'will-change': 'transform, opacity',
  });
  caret.setAttribute('data-bz-marker', 'caret');
  const ink = `${accentColors.strong}`;
  const outline = '0 0 0 0.5px rgba(255, 255, 255, 0.85), 0 0 0 1.5px rgba(17, 17, 17, 0.35)';
  const stem = element({
    position: 'absolute',
    left: '4px',
    top: '0',
    width: '1.5px',
    height: '100%',
    background: ink,
    'box-shadow': outline,
  });
  const top = element({
    position: 'absolute',
    left: '0',
    top: '0',
    width: '9px',
    height: '2px',
    background: ink,
    'box-shadow': outline,
  });
  const bottom = element({
    position: 'absolute',
    left: '0',
    bottom: '0',
    width: '9px',
    height: '2px',
    background: ink,
    'box-shadow': outline,
  });
  caret.append(stem, top, bottom);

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
  const box = document.createElement('div');
  setStyle(box, {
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

  root.append(box, ripple, cursor, caret, label);
  return { cursor, ripple, label, outline: box, caret };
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

// ─── Text caret ──────────────────────────────────────────────────────────────

interface CaretBox { x: number; y: number; height: number }

const TEXTUAL = new Set(['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number']);

/** Width of `text` as the field would draw it. Local only: nothing is returned. */
function textWidth(field: Element, text: string): number {
  if (!text) return 0;
  const style = getComputedStyle(field);
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.font = style.font && style.font !== ''
        ? style.font
        : `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return ctx.measureText(text).width;
    }
  } catch {
    // No canvas: fall back to a rough advance width.
  }
  return text.length * (parseFloat(style.fontSize) || 13) * 0.55;
}

/**
 * Where the caret would be in a focused text field: after its text (masked for
 * a password, so not even its length is drawn as anything but bullets), or at
 * its left edge when it is empty.
 */
function caretBox(field: Element): CaretBox | null {
  const rect = field.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const style = getComputedStyle(field);
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 13) * 1.35;
  const left = rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0);
  const right = rect.right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0);
  const maxX = Math.max(left, right - 1);
  const height = Math.min(Math.max(lineHeight, 12), Math.max(rect.height - 2, 12));

  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const type = field instanceof HTMLInputElement ? field.type : 'textarea';
    const textual = field instanceof HTMLTextAreaElement || TEXTUAL.has(type);
    let text = '';
    if (textual) {
      const raw = field instanceof HTMLInputElement && type === 'password'
        ? '•'.repeat(field.value.length)
        : field.value;
      text = field instanceof HTMLTextAreaElement ? raw.slice(raw.lastIndexOf('\n') + 1) : raw;
    }
    const x = Math.min(Math.max(left + textWidth(field, text) - field.scrollLeft, left), maxX);
    return { x, y: rect.top + (rect.height - height) / 2, height };
  }

  // contenteditable: use the collapsed caret the browser is showing, when it is
  // in this element; otherwise the field's own left edge.
  const selection = getSelection();
  const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
  if (range && selection?.isCollapsed && within(field, range.startContainer)) {
    const caret = range.getBoundingClientRect();
    if (caret.height > 0) {
      return {
        x: Math.min(Math.max(caret.left, left), maxX),
        y: caret.top,
        height: Math.min(Math.max(caret.height, 12), rect.height),
      };
    }
  }
  return { x: left, y: rect.top + (rect.height - height) / 2, height };
}

/** Whether `node` is inside `host` (works across a shadow boundary). */
function within(host: Element, node: Node): boolean {
  for (let current: Node | null = node; current; current = current.parentNode) {
    if (current === host) return true;
  }
  return false;
}

/** The text field the agent's own focus is in, if any. */
function focusedTextField(): Element | null {
  const active = deepActiveElement();
  if (!active || active === document.body || active === document.documentElement) return null;
  return editableOf(active) ? active : null;
}

function showCaret(p: Parts): boolean {
  const field = focusedTextField();
  const box = field ? caretBox(field) : null;
  if (!field || !box) return false;
  cancelAnimations(p.caret);
  p.caret.style.display = 'block';
  p.caret.style.height = `${Math.round(box.height)}px`;
  p.caret.style.transform = `translate3d(${Math.round(box.x - 4)}px, ${Math.round(box.y)}px, 0)`;
  p.caret.style.opacity = '1';
  p.cursor.style.display = 'none';
  p.cursor.style.opacity = '0';
  if (!reducedMotion()) {
    p.caret.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: BLINK_MS, iterations: Infinity, direction: 'alternate', easing: 'steps(1, end)' },
    );
  }
  return true;
}

function showArrow(p: Parts): void {
  cancelAnimations(p.caret);
  p.caret.style.display = 'none';
  p.caret.style.opacity = '0';
  p.cursor.style.display = 'block';
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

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

async function move(point: Point, allowCaret: boolean): Promise<void> {
  const p = ensureOverlay();
  if (!p) return;
  // The click the agent is about to make lands here: keep Stop out of its way.
  stepAside(point);
  clearIdleTimer();
  const first = lastPoint === null;
  // A key press that moved focus into a field shows the caret, not an arrow.
  if (allowCaret && showCaret(p)) {
    lastPoint = point;
    return;
  }
  showArrow(p);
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
  clearIdleTimer();
  cancelAnimations(p.ripple);
  cancelAnimations(p.outline);
  p.outline.style.opacity = '0';
  showArrow(p);
  p.cursor.style.opacity = '1';
  p.cursor.style.transform = at(point);
  showLabel(p, point, labelText);

  if (!reducedMotion()) {
    cancelAnimations(p.cursor);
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
}

/**
 * A fill or a choice: the arrow glides to the target and the label appears
 * there. The glide is not awaited — the page has already been written to, and
 * the caller should not pay for the animation. In a text field the caret goes
 * to the end of the text instead of the arrow.
 */
function flash(point: Point, labelText: string, box: Box | null, allowCaret: boolean): void {
  const p = ensureOverlay();
  if (!p) return;
  clearIdleTimer();
  cancelAnimations(p.outline);
  p.outline.style.opacity = '0';
  if (!allowCaret || !showCaret(p)) {
    showArrow(p);
    glide(p, point);
  }
  showLabel(p, point, labelText);
  if (box) showOutline(p, box);
}

function hide(immediate: boolean): void {
  clearIdleTimer();
  live = false;
  lastDraw = null;
  lastPoint = null;
  if (!host) return;
  const node = host;
  host = null;
  parts = null;
  if (immediate || reducedMotion() || typeof node.el.animate !== 'function') {
    node.el.remove();
    return;
  }
  const fade = node.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out' });
  const done = () => node.el.remove();
  fade.finished.then(done).catch(done);
  setTimeout(done, 220);
}

/** The same idle timing the "agent in control" indicator uses. */
function linger(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => hide(false), INDICATOR_IDLE_MS);
}

/** Draw one request. `move` waits for its glide; the others return at once. */
function paint(draw: Draw, allowCaret: boolean): Promise<void> {
  if (draw.phase === 'click' || draw.phase === 'press') {
    click(draw.point, draw.label);
    return Promise.resolve();
  }
  if (draw.phase === 'type' || draw.phase === 'label') {
    flash(draw.point, draw.label || 'type', draw.rect, allowCaret);
    return Promise.resolve();
  }
  return move(draw.point, allowCaret);
}

// A marker for a tab that was in the background when the agent acted is drawn
// as soon as the person looks at it.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !live || !lastDraw) return;
  if (document.fullscreenElement && host && host.el.parentElement !== document.fullscreenElement) {
    // The page entered fullscreen: rebuild so the marker stays visible.
    host.el.remove();
    host = null;
    parts = null;
  }
  const drawing = lastDraw;
  paint(drawing, drawing.marker !== 'arrow').catch(() => {});
});

/**
 * Engine operation. `move` waits for the glide so the click lands after the
 * cursor arrives; `click` starts the press and ripple and returns at once;
 * `type` parks the marker at the field without blocking; `idle` lets it linger
 * and then go; `hide` clears the overlay (immediate when a screenshot is about
 * to be taken). `marker: 'arrow'` forces an arrow — a click is never a caret.
 */
export async function cursor(args: Record<string, unknown>): Promise<unknown> {
  const phase = String(args.phase ?? 'move');
  if (phase === 'hide') {
    hide(args.immediate === true);
    return { ok: true };
  }
  if (phase === 'idle') {
    linger();
    return { ok: true };
  }

  const point = args.point as Point | undefined;
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return { ok: true, skipped: true };
  }
  const rect = args.rect as Box | undefined;
  const draw: Draw = {
    phase,
    point,
    label: typeof args.label === 'string' ? args.label.slice(0, 24) : '',
    rect: rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)
      ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      : null,
    marker: args.marker === 'arrow' ? 'arrow' : 'caret',
  };
  lastDraw = draw;
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  live = true;
  clearIdleTimer();
  await paint(draw, draw.marker !== 'arrow');
  return phase === 'move' ? { ok: true, mutations: state.mutations } : { ok: true };
}
