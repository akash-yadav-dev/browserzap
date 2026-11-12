/**
 * Page engine: the person-facing overlays share their plumbing here.
 *
 * The cursor, the "agent in control" indicator and the hand-off prompt are
 * visual only. Each lives in a closed shadow root inside one host element that
 * the page sees as an empty, attribute-only div: no tab stop, no readable text.
 * Any host sits at the top z-index, is pointer-transparent (only the Stop and
 * Done buttons opt back in), animates transform and opacity only, and is named
 * by an attribute so change tracking, snapshots and targeting ignore it.
 *
 * One host is announced to assistive technology instead of hidden from it: the
 * hand-off prompt, which the person has to read and act on.
 */

export const CURSOR_HOST_ATTR = 'data-browserzap-cursor';
export const CONTROL_HOST_ATTR = 'data-browserzap-control';
export const APPROVAL_HOST_ATTR = 'data-browserzap-approval';
export const APPROVE_HOST_ATTR = 'data-browserzap-approve';
export const NOTE_HOST_ATTR = 'data-browserzap-note';
export const HANDOFF_HOST_ATTR = 'data-browserzap-handoff';
export const COMMENT_HOST_ATTR = 'data-browserzap-comment';
export const TOP_Z = '2147483647';

const OVERLAY_HOST_ATTRS = [
  CURSOR_HOST_ATTR, CONTROL_HOST_ATTR, APPROVAL_HOST_ATTR, APPROVE_HOST_ATTR,
  NOTE_HOST_ATTR, HANDOFF_HOST_ATTR, COMMENT_HOST_ATTR,
];

/**
 * A fresh engine on a page that stayed open across an extension reload finds
 * the old engine's overlays still in the DOM, frozen: a second cursor parked
 * where the last action was, a stale card. Remove them; whatever is still
 * needed is drawn again by this engine.
 */
export function removeStaleOverlays(): void {
  for (const attr of OVERLAY_HOST_ATTRS) document.querySelectorAll(`[${attr}]`).forEach((el) => el.remove());
}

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
    node.hasAttribute(APPROVAL_HOST_ATTR) ||
    node.hasAttribute(APPROVE_HOST_ATTR) ||
    node.hasAttribute(NOTE_HOST_ATTR) ||
    node.hasAttribute(HANDOFF_HOST_ATTR) ||
    node.hasAttribute(COMMENT_HOST_ATTR)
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
 *
 * `announce` is for the one overlay the person must perceive with a screen
 * reader (the hand-off prompt): it becomes a labelled dialog instead of an
 * aria-hidden box. Everything else stays invisible to assistive technology and
 * to the page.
 */
export function ensureHost(current: Host | null, attr: string, announce?: { role: string; label: string }): Host | null {
  if (current?.el.isConnected) return current;
  current?.el.remove();
  const parent = document.fullscreenElement ?? document.documentElement;
  if (!parent) return null;
  // One host per kind: a copy left by an earlier engine (the extension was
  // reloaded while this page stayed open) is frozen and would show a second,
  // wrong cursor or card.
  document.querySelectorAll(`[${attr}]`).forEach((stale) => stale.remove());
  const el = document.createElement('div');
  el.setAttribute(attr, '');
  if (announce) {
    el.setAttribute('role', announce.role);
    el.setAttribute('aria-label', announce.label);
  } else {
    el.setAttribute('aria-hidden', 'true');
  }
  // D-0.9-1: a saved style fix must never hide or bury the controls the person
  // needs (the Stop pill, an approval card, the hand-off prompt). The selector
  // guard keeps `data-browserzap-*` out of page CSS, and style fixes are
  // inserted with every declaration !important (src/styles/rules.ts
  // importantize), which beats a normal inline style. So every property that
  // could hide, move, shrink or bury the host is set inline !important: an
  // inline !important still beats any style sheet.
  const HOST_STYLE: Record<string, string> = {
    position: 'fixed',
    inset: '0',
    'z-index': TOP_Z,
    'pointer-events': 'none',
    overflow: 'visible',
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    transform: 'none',
    filter: 'none',
    'clip-path': 'none',
    mask: 'none',
    'content-visibility': 'visible',
    width: 'auto',
    height: 'auto',
    margin: '0',
    zoom: '1',
  };
  for (const [name, value] of Object.entries(HOST_STYLE)) el.style.setProperty(name, value, 'important');
  const root = el.attachShadow({ mode: 'closed' });
  parent.appendChild(el);
  return { el, root };
}
