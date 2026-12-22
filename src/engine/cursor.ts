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
 * see where the agent was. It stays when the session goes idle too, and goes
 * only when the session ends, the person takes control, or a screenshot is taken. When the agent's focus is in a text field the marker is a
 * blinking I-beam caret at the end of that field's text instead of an arrow, so
 * the person can see typing is about to happen there.
 */

import { yieldOverlays } from './yield';
import { deepActiveElement, editableOf } from './interact';
import {
  type Box, type Host, type Point, CURSOR_HOST_ATTR, element, ensureHost, reducedMotion, setStyle,
} from './overlay';
import { state } from './state';

/**
 * The agent's cursor: white, with an orange outline and glow (owner request
 * 2026-11-05). One style on every page: it reads on light and dark backgrounds
 * alike, so it does not switch with the page's brightness.
 */
const CURSOR_FILL = '#ffffff';
const CURSOR_ORANGE = '#f97316';
const CURSOR_ORANGE_SOFT = 'rgba(249, 115, 22, 0.22)';

const MOVE_MIN_MS = 90;
const MOVE_MAX_MS = 240;
/**
 * An `aim` (the glide before a trusted click) answers after at most this long: the click goes out while the arrow
 * finishes its last stretch, and the ripple lands when the glide ends (perf wave 1, A6 / audit F5). A bound on a
 * visual, never a wait for the page.
 */
const AIM_MAX_MS = 80;

interface Parts {
  cursor: HTMLElement;
  ripple: HTMLElement;
  label: HTMLElement;
  outline: HTMLElement;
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

/** Position the arrow so its tip sits exactly on the resolved point. */
function at(point: Point): string {
  return `translate3d(${point.x - 1}px, ${point.y - 1}px, 0)`;
}

function cancelAnimations(el: HTMLElement): void {
  el.getAnimations().forEach((animation) => animation.cancel());
}

function createParts(root: ShadowRoot): Parts {

  const cursor = document.createElement('div');
  cursor.setAttribute('data-bz-marker', 'arrow');
  setStyle(cursor, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '20px',
    height: '20px',
    'transform-origin': '1px 1px',
    'will-change': 'transform, opacity',
    opacity: '0',
    'pointer-events': 'none',
  });

  // Lucide "mouse-pointer-2" (ISC, the same icon set as the side panel), filled
  // white with an orange outline and a soft orange glow, so it reads on light
  // and dark pages. The viewBox starts at the icon's tip, so the tip sits on the
  // 1px transform origin.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('viewBox', '3.5 3.5 18.5 18.5');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.overflow = 'visible';
  svg.style.filter = `drop-shadow(0 0 2px ${CURSOR_ORANGE}) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35))`;
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  arrow.setAttribute('d', 'M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z');
  arrow.setAttribute('fill', CURSOR_FILL);
  arrow.setAttribute('stroke', CURSOR_ORANGE);
  arrow.setAttribute('stroke-width', '1.5');
  arrow.setAttribute('stroke-linejoin', 'round');
  arrow.setAttribute('stroke-linecap', 'round');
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
    border: `2px solid ${CURSOR_ORANGE}`,
    background: CURSOR_ORANGE_SOFT,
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
    border: `2px solid ${CURSOR_ORANGE}`,
    'border-radius': '6px',
    'box-shadow': `0 0 0 3px ${CURSOR_ORANGE_SOFT}`,
    opacity: '0',
    'will-change': 'opacity',
    'pointer-events': 'none',
  });

  root.append(box, ripple, cursor, label);
  return { cursor, ripple, label, outline: box };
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

// ─── In a text field ─────────────────────────────────────────────────────────

/** The text field the agent's own focus is in, if any. */
function focusedTextField(): Element | null {
  const active = deepActiveElement();
  if (!active || active === document.body || active === document.documentElement) return null;
  return editableOf(active) ? active : null;
}

/**
 * In a text field the agent is typing in, nothing of ours is drawn: the field's
 * own blinking caret already shows where the text goes (owner, 2026-11-02).
 * The arrow steps away and comes back on the next action outside a field.
 */
function showCaret(p: Parts): boolean {
  if (!focusedTextField()) return false;
  cancelAnimations(p.cursor);
  p.cursor.style.display = 'none';
  p.cursor.style.opacity = '0';
  return true;
}

function showArrow(p: Parts): void {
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
  // The click the agent is about to make lands here: keep Stop and the approval card out of its way.
  yieldOverlays(point);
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
  yieldOverlays(point);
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
  cancelAnimations(p.outline);
  p.outline.style.opacity = '0';
  if (allowCaret) {
    // Typing into a field: the field's own caret is the marker. Decided by the
    // step itself, not by focus — the marker is drawn just before the text goes in.
    cancelAnimations(p.cursor);
    p.cursor.style.display = 'none';
    p.cursor.style.opacity = '0';
    lastPoint = point;
    // The field's name still appears beside it (never the value), so the person sees what is being filled.
    showLabel(p, point, labelText);
    if (box) showOutline(p, box);
    return;
  }
  showArrow(p);
  glide(p, point);
  showLabel(p, point, labelText);
  if (box) showOutline(p, box);
}

function hide(immediate: boolean): void {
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

/** Put the arrow on `point` at once, no glide: it rides along a drag that is in progress. */
function follow(point: Point): void {
  const p = ensureOverlay();
  if (!p) return;
  yieldOverlays(point);
  showArrow(p);
  cancelAnimations(p.cursor);
  p.cursor.style.opacity = '1';
  p.cursor.style.transform = at(point);
  lastPoint = point;
}

/**
 * Before a trusted click: keep Stop and the approval card out of the click's way first, synchronously, so neither can
 * be pressed by it (Known traps), then start the glide and answer after at most AIM_MAX_MS. The press and ripple play
 * when the glide arrives. In a tab nobody can see, nothing is drawn now; the click is remembered for when it shows.
 */
async function aim(draw: Draw): Promise<void> {
  yieldOverlays(draw.point);
  if (document.visibilityState !== 'visible') return;
  const p = ensureOverlay();
  if (!p) return;
  showArrow(p);
  const first = lastPoint === null;
  const running = glide(p, draw.point);
  if (first && !reducedMotion()) {
    cancelAnimations(p.cursor);
    p.cursor.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
  }
  if (!running) {
    click(draw.point, draw.label);
    return;
  }
  // The ripple lands where the glide ends; a newer drawing that cancelled this glide has its own.
  running.finished.then(() => {
    if (lastPoint === draw.point) click(draw.point, draw.label);
  }).catch(() => undefined);
  const duration = Number(running.effect?.getTiming().duration) || MOVE_MAX_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    running.finished.catch(() => undefined),
    new Promise((resolve) => { timer = setTimeout(resolve, Math.min(duration, AIM_MAX_MS)); }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

/** Draw one request. `move` waits for its glide; the others return at once. */
function paint(draw: Draw, allowCaret: boolean): Promise<void> {
  if (draw.phase === 'follow') {
    follow(draw.point);
    return Promise.resolve();
  }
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

// The overlay is fixed to the viewport, but the point the agent acted on belongs
// to the page. When the window scrolls (the person reads on, an editor grows),
// move the parked arrow with the page so it stays on that element instead of
// pointing at whatever slid under it. A scroll inside an element cannot be
// followed from here: the arrow is hidden until the next action draws it.
let scrollAnchor = { x: scrollX, y: scrollY };

function shift(point: Point, dx: number, dy: number): Point {
  return { x: point.x - dx, y: point.y - dy };
}

document.addEventListener('scroll', (event) => {
  const dx = scrollX - scrollAnchor.x;
  const dy = scrollY - scrollAnchor.y;
  scrollAnchor = { x: scrollX, y: scrollY };
  if (!parts || !lastPoint) return;
  cancelAnimations(parts.label);
  parts.label.style.opacity = '0';
  cancelAnimations(parts.outline);
  parts.outline.style.opacity = '0';
  const windowScrolled = event.target === document || event.target === document.documentElement || event.target === document.body;
  if (!windowScrolled) {
    cancelAnimations(parts.cursor);
    parts.cursor.style.opacity = '0';
    lastPoint = null;
    lastDraw = null;
    return;
  }
  if (dx === 0 && dy === 0) return;
  lastPoint = shift(lastPoint, dx, dy);
  if (lastDraw) lastDraw = { ...lastDraw, point: shift(lastDraw.point, dx, dy) };
  cancelAnimations(parts.cursor);
  parts.cursor.style.transform = at(lastPoint);
}, { capture: true, passive: true });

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
 * Engine operation. `aim` steps Stop and the approval card aside, starts the glide and answers within AIM_MAX_MS,
 * playing the press where the glide ends (a trusted click goes out meanwhile). `move` waits for the whole glide; `click` starts the press and ripple and returns at once;
 * `type` parks the marker at the field without blocking; `idle` leaves it parked; `hide` clears the overlay (immediate when a screenshot is about
 * to be taken). `marker: 'arrow'` forces an arrow — a click is never a caret.
 */
export async function cursor(args: Record<string, unknown>): Promise<unknown> {
  const phase = String(args.phase ?? 'move');
  if (phase === 'hide') {
    hide(args.immediate === true);
    return { ok: true };
  }
  // Idle: the marker stays where the agent last acted, so the person always sees it.
  if (phase === 'idle') return { ok: true };
  // Yield: a trusted press with no glide is about to land at these points (a caret click in an editor, a text
  // selection, a drag's two ends, a file chooser). Nothing is drawn; Stop, the approval card and Done step aside.
  if (phase === 'yield') {
    const points = Array.isArray(args.points) ? args.points : [];
    for (const p of points as Array<Partial<Point>>) {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) yieldOverlays(p as Point);
    }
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
  // A tab that becomes visible later shows the click itself, not the glide to it.
  lastDraw = phase === 'aim' ? { ...draw, phase: 'click' } : draw;
  // The point is in today's viewport: a scroll event still queued from the
  // engine's own scrollIntoView must not move it again.
  scrollAnchor = { x: scrollX, y: scrollY };
  if (phase === 'aim') {
    if (document.visibilityState === 'visible') live = true;
    await aim(draw);
    return { ok: true, mutations: state.mutations };
  }
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  live = true;
  await paint(draw, draw.marker !== 'arrow');
  return phase === 'move' ? { ok: true, mutations: state.mutations } : { ok: true };
}
