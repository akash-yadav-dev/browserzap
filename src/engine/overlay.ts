/**
 * Page engine: the person-facing overlays share their plumbing here.
 *
 * The cursor and the "agent in control" indicator are visual only. Each lives
 * in a closed shadow root inside one host element that the page sees as an
 * empty, attribute-only div: no role, no tab stop, no readable text. Both hosts
 * sit at the top z-index, are pointer-transparent (the Stop button is the one
 * element that opts back in), animate transform and opacity only, and are named
 * by an attribute so change tracking can ignore them.
 */

export const CURSOR_HOST_ATTR = 'data-browserzap-cursor';
export const CONTROL_HOST_ATTR = 'data-browserzap-control';
export const APPROVAL_HOST_ATTR = 'data-browserzap-approval';
export const TOP_Z = '2147483647';

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

export interface Host {
  el: HTMLElement;
  root: ShadowRoot;
}

/** True for any overlay host. Change tracking ignores these nodes. */
export function isOverlayNode(node: Node | null): boolean {
  return node instanceof Element && (
    node.hasAttribute(CURSOR_HOST_ATTR) ||
    node.hasAttribute(CONTROL_HOST_ATTR) ||
    node.hasAttribute(APPROVAL_HOST_ATTR)
  );
}

export function setStyle(el: HTMLElement, props: Record<string, string>): void {
  for (const [key, value] of Object.entries(props)) el.style.setProperty(key, value);
}

export function reducedMotion(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Mean sRGB brightness of a computed colour, or null when it is transparent. */
function brightness(el: Element | null): number | null {
  if (!el) return null;
  let colour = '';
  try {
    colour = getComputedStyle(el).backgroundColor;
  } catch {
    return null;
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(colour);
  if (!parts) return null;
  const values = parts[1].split(',').map((v) => Number(v.trim()));
  const [r, g, b] = values;
  const alpha = values.length > 3 ? values[3] : 1;
  if (![r, g, b, alpha].every(Number.isFinite) || alpha < 0.5) return null;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The brand accent, lightened on a dark page so it stays visible. Read from the
 * page's own background colour only — never from its text or form values.
 */
export function accent(): { strong: string; soft: string; ink: string } {
  const page = brightness(document.body) ?? brightness(document.documentElement) ?? 255;
  return page < 110
    ? { strong: '#ff922b', soft: 'rgba(255, 146, 43, 0.30)', ink: '#1a0d04' }
    : { strong: '#d9480f', soft: 'rgba(217, 72, 15, 0.18)', ink: '#ffffff' };
}

export function element(props: Record<string, string>, text?: string): HTMLElement {
  const el = document.createElement('div');
  setStyle(el, props);
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * Build the overlay on demand, in the fullscreen element when there is one. A
 * page that removes the host, or a root that changed, gets a fresh one.
 */
export function ensureHost(current: Host | null, attr: string): Host | null {
  if (current?.el.isConnected) return current;
  current?.el.remove();
  const parent = document.fullscreenElement ?? document.documentElement;
  if (!parent) return null;
  const el = document.createElement('div');
  el.setAttribute(attr, '');
  el.setAttribute('aria-hidden', 'true');
  setStyle(el, {
    position: 'fixed',
    inset: '0',
    'z-index': TOP_Z,
    'pointer-events': 'none',
    overflow: 'visible',
  });
  const root = el.attachShadow({ mode: 'closed' });
  parent.appendChild(el);
  return { el, root };
}
