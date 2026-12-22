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

/**
 * Take an overlay host out of a screenshot for a moment, and bring it back. Restoring puts back the `display:block
 * !important` that `ensureHost` pins (D-0.9-1) instead of removing the property: without it a saved style fix such as
 * `div { display: none }` would hide the card after the first screenshot.
 */
export function suppressHost(host: Host | null): void {
  host?.el.style.setProperty('display', 'none', 'important');
}

export function restoreHost(host: Host | null): void {
  host?.el.style.setProperty('display', 'block', 'important');
}

/** The points trusted presses are landing at, each with the moment its step-aside ends. Shared by every part. */
let livePoints: Array<{ x: number; y: number; until: number }> = [];
/**
 * How far outside a part's box a point still counts as on it. Wide enough for the shift a vanishing scrollbar gives a
 * centred part, which fires neither scroll nor resize.
 */
const NEAR_PX = 16;

/** A trusted press is about to land at `point`: for `ms`, any interactive part that is (or comes to be) there takes no pointer events. */
export function noteYieldPoint(point: { x: number; y: number }, ms: number): void {
  const now = Date.now();
  livePoints = livePoints.filter((p) => p.until > now);
  livePoints.push({ x: point.x, y: point.y, until: now + ms });
}

/** The latest end of a live point that is on `rect`, or 0 when none is. */
function liveUntil(rect: DOMRect | null, now: number): number {
  let until = 0;
  for (const p of livePoints) {
    if (p.until > now && (rect === null || (p.x >= rect.left - NEAR_PX && p.x <= rect.right + NEAR_PX && p.y >= rect.top - NEAR_PX && p.y <= rect.bottom + NEAR_PX))) {
      until = Math.max(until, p.until);
    }
  }
  return until;
}

/**
 * The agent's own trusted click is about to land where an interactive overlay part (the Stop pill, the approval card,
 * the Done button) is. Input over CDP is trusted like the person's, so the part must stop taking pointer events for the
 * moment of that click: the page underneath then gets it. One yielder per part, shared by every way it is drawn.
 * The rule is "no live press point is on the part": `aside` and `apply` both test the part's rectangle now against every
 * live point (see `noteYieldPoint`), so
 *  - a part created, repainted, moved or resized (scroll and resize are listened for) onto a point that is still live
 *    is not clickable there either, not only a part that was there when the press was announced;
 *  - overlapping presses last until the newest one ends (an older timer never re-enables the part early).
 * The parts inside inherit `pointer-events` from the element handed in; they never set their own.
 *
 * `limit` is for the one part whose being pressed by the agent costs the person nothing: the Stop pill (the agent only
 * ends its own run). Presses that follow one another closer than the window (1.2 s) keep a part dead for as long as
 * they last, and an agent that does that near the pill would keep the person from pressing Stop at all. With a limit,
 * a part dead for `deadMs` without a break is live for the next `liveMs` whatever the presses, so the person can
 * always press it within `deadMs` + `liveMs`. A press that lands on the pill in that gap presses Stop: the safe way
 * round. The approval card and Done decide something for the person, so they have no limit.
 */
export interface PointerYield {
  aside(el: HTMLElement): void;
  apply(el: HTMLElement): void;
}

/** A part's own pointer events never reach the page's listeners (the Stop pill, the approval card, Done, the note's close). */
export function swallow(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

export interface YieldLimit { deadMs: number; liveMs: number }

export function pointerYield(limit?: YieldLimit): PointerYield {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let current: HTMLElement | null = null;
  let listening = false;
  /** When the part went dead without a break since, and until when it is held live by the limit. */
  let deadSince: number | null = null;
  let liveGapUntil = 0;
  /** When the part last stopped being held by a press; a gap shorter than `liveMs` does not restart the dead-time count. */
  let freeSince: number | null = null;
  const retest = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!current) return;
    const now = Date.now();
    // A part that is not in the page yet cannot be measured: while any press is live it waits, as if it were on it.
    let until = current.isConnected ? liveUntil(current.getBoundingClientRect(), now) : liveUntil(null, now);
    let wake = until;
    if (limit) {
      if (now < liveGapUntil) {
        freeSince = null;
        until = 0;
        wake = liveGapUntil;
      } else if (until > now) {
        // A press that follows a gap of a few milliseconds is the same unbroken run: only a gap the person could use
        // (`liveMs`) starts the count again, or an agent could re-arm the pill with a 1 ms pause between presses.
        if (freeSince !== null && now - freeSince >= limit.liveMs) deadSince = null;
        freeSince = null;
        deadSince ??= now;
        if (now - deadSince >= limit.deadMs) {
          liveGapUntil = now + limit.liveMs;
          deadSince = null;
          until = 0;
          wake = liveGapUntil;
        } else {
          wake = Math.min(until, deadSince + limit.deadMs);
        }
      } else {
        freeSince ??= now;
        if (now - freeSince >= limit.liveMs) deadSince = null;
      }
    }
    current.style.setProperty('pointer-events', until > now ? 'none' : 'auto');
    if (wake > now) timer = setTimeout(retest, wake - now + 1);
  };
  const onMoved = (): void => {
    const now = Date.now();
    livePoints = livePoints.filter((p) => p.until > now);
    if (livePoints.length) retest();
  };
  return {
    aside(el) {
      current = el;
      retest();
    },
    apply(el) {
      current = el;
      retest();
      if (!listening) {
        listening = true;
        addEventListener('scroll', onMoved, { capture: true, passive: true });
        addEventListener('resize', onMoved, { passive: true });
      }
    },
  };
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
    // The legacy `clip` and `offset-path` also draw a fixed host nowhere (`clip: rect(0,0,0,0)`, a far-away path).
    clip: 'auto',
    'offset-path': 'none',
    mask: 'none',
    'content-visibility': 'visible',
    // Inherited: `interactivity: inert` on the host would make Stop, the card and Done ignore the person's clicks.
    interactivity: 'auto',
    // The individual transform properties are not part of `transform`: a selector that reaches a host without naming
    // its attribute (`html > :last-child { scale: 0 }`) must not shrink or move it either.
    translate: 'none',
    scale: 'none',
    rotate: 'none',
    'max-width': 'none',
    'max-height': 'none',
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
