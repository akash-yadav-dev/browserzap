/**
 * Page engine: the synthetic cursor and click ripple.
 *
 * Visual only. Trusted clicks still go through CDP at the resolved point, so
 * the OS pointer never moves. The overlay lives in a closed shadow root, is
 * pointer-transparent, animates with transform/opacity only, and removes itself
 * shortly after the last action. It never reads page text or field values.
 */

import { state } from './state';

const HOST_ATTR = 'data-browserzap-cursor';
const TOP_Z = '2147483647';
const MOVE_MIN_MS = 90;
const MOVE_MAX_MS = 240;
const HIDE_AFTER_MS = 900;

type Point = { x: number; y: number };

/**
 * True for the overlay host. The change tracker ignores these nodes so drawing
 * the cursor cannot be mistaken for the page reacting to a click.
 */
export function isCursorNode(node: Node | null): boolean {
  return node instanceof Element && node.hasAttribute(HOST_ATTR);
}

interface Parts {
  cursor: HTMLElement;
  ripple: HTMLElement;
  label: HTMLElement;
}

let host: HTMLElement | null = null;
let parts: Parts | null = null;
let lastPoint: Point | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function setStyle(el: HTMLElement, props: Record<string, string>): void {
  for (const [key, value] of Object.entries(props)) el.style.setProperty(key, value);
}

function reducedMotion(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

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
    border: '2px solid rgba(63, 95, 232, 0.9)',
    background: 'rgba(63, 95, 232, 0.12)',
    opacity: '0',
    'pointer-events': 'none',
  });

  const label = document.createElement('div');
  setStyle(label, {
    position: 'absolute',
    left: '0',
    top: '0',
    'max-width': '120px',
    padding: '2px 6px',
    'border-radius': '5px',
    background: 'rgba(17, 17, 17, 0.86)',
    color: '#ffffff',
    font: '600 10px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'white-space': 'nowrap',
    'text-overflow': 'ellipsis',
    overflow: 'hidden',
    opacity: '0',
    'pointer-events': 'none',
  });
  label.textContent = 'click';

  root.append(ripple, cursor, label);
  return { cursor, ripple, label };
}

/** Build the overlay on demand. A page that removes it gets a fresh one. */
function ensureOverlay(): Parts | null {
  if (host?.isConnected && parts) return parts;
  const parent = document.fullscreenElement ?? document.documentElement;
  if (!parent) return null;
  host?.remove();
  host = document.createElement('div');
  host.setAttribute(HOST_ATTR, '');
  host.setAttribute('aria-hidden', 'true');
  setStyle(host, {
    position: 'fixed',
    inset: '0',
    'z-index': TOP_Z,
    'pointer-events': 'none',
    overflow: 'visible',
  });
  const root = host.attachShadow({ mode: 'closed' });
  parts = createParts(root);
  parent.appendChild(host);
  return parts;
}

async function move(point: Point): Promise<void> {
  const p = ensureOverlay();
  if (!p) return;
  clearHideTimer();
  cancelAnimations(p.cursor);
  p.cursor.style.opacity = '1';

  const from = lastPoint;
  lastPoint = point;

  if (!from) {
    p.cursor.style.transform = at(point);
    if (!reducedMotion()) {
      p.cursor.animate(
        [
          { opacity: 0, transform: `${at(point)} scale(0.7)` },
          { opacity: 1, transform: `${at(point)} scale(1)` },
        ],
        { duration: 120, easing: 'ease-out' },
      );
    }
    return;
  }

  const distance = Math.hypot(point.x - from.x, point.y - from.y);
  if (reducedMotion() || distance < 2) {
    p.cursor.style.transform = at(point);
    return;
  }

  const duration = Math.max(MOVE_MIN_MS, Math.min(MOVE_MAX_MS, distance / 3));
  p.cursor.style.transform = at(from);
  const glide = p.cursor.animate(
    [{ transform: at(from) }, { transform: at(point) }],
    { duration, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
  );
  await Promise.race([
    glide.finished.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, duration + 120)),
  ]);
  p.cursor.style.transform = at(point);
  glide.cancel();
}

function click(point: Point, labelText: string): void {
  const p = ensureOverlay();
  if (!p) return;
  clearHideTimer();
  cancelAnimations(p.cursor);
  cancelAnimations(p.ripple);
  cancelAnimations(p.label);
  p.cursor.style.opacity = '1';
  p.cursor.style.transform = at(point);
  p.label.textContent = labelText || 'click';
  p.label.style.transform = `translate3d(${point.x + 12}px, ${point.y + 14}px, 0)`;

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

  lastPoint = point;
  hideTimer = setTimeout(() => hide(false), HIDE_AFTER_MS);
}

function hide(immediate: boolean): void {
  clearHideTimer();
  if (!host) return;
  const node = host;
  host = null;
  parts = null;
  if (immediate || reducedMotion() || typeof node.animate !== 'function') {
    node.remove();
    return;
  }
  const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out' });
  const done = () => node.remove();
  fade.finished.then(done).catch(done);
  setTimeout(done, 220);
}

/**
 * Engine operation. `move` waits for the glide so the click lands after the
 * cursor arrives; `click` starts the press and ripple and returns at once;
 * `hide` clears the overlay (immediate when a screenshot is about to be taken).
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
  await move(point);
  return { ok: true, mutations: state.mutations };
}
