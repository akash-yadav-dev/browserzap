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
  expectPress(point);
}

/**
 * Presses the agent has announced and this page has not seen yet. The step-aside above ends by a timer, and a page can hold
 * every timer and event back for longer than that (a slow computer, or a script that blocks on purpose when the mouse
 * moves): the agent's own press then arrives after the card is back. So a button that decides something also asks whose
 * press it was (`pressedByAgent`). An event's `timeStamp` is when it was sent, not when the page got round to it.
 */
let expected: Array<{ x: number; y: number; at: number }> = [];
/** The agent's press that arrived last; its click belongs to it. */
let arrived: { x: number; y: number; at: number } | null = null;
let watchingPresses = false;
/** The press follows its announcement at once; this is room for a slow extension, not for a slow page. */
const PRESS_FOLLOWS_MS = 5000;
/** A press and its click are sent together. */
const CLICK_FOLLOWS_MS = 1000;
/** The press is sent to the announced point; allow for rounding. */
const PRESS_SLACK_PX = 2;

const atPoint = (event: MouseEvent, p: { x: number; y: number }): boolean =>
  Math.abs(event.clientX - p.x) <= PRESS_SLACK_PX && Math.abs(event.clientY - p.y) <= PRESS_SLACK_PX;

function expectPress(point: { x: number; y: number }): void {
  expected = expected.filter((p) => performance.now() - p.at < 60_000 && !(p.x === point.x && p.y === point.y));
  expected.push({ x: point.x, y: point.y, at: performance.now() });
  if (watchingPresses) return;
  watchingPresses = true;
  addEventListener('pointerdown', (event) => {
    if (!event.isTrusted) return;
    const mine = expected.find((p) => event.timeStamp - p.at < PRESS_FOLLOWS_MS && atPoint(event, p));
    // Seen once: the person's own press at the same spot a moment later is theirs.
    if (mine) expected = expected.filter((p) => p !== mine);
    arrived = mine ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
  }, { capture: true, passive: true });
}

/** Whether this trusted press or click is the agent's own, landing on a part of ours: it decides nothing. */
export function pressedByAgent(event: MouseEvent): boolean {
  if (arrived && event.timeStamp - arrived.at < CLICK_FOLLOWS_MS && atPoint(event, arrived)) return true;
  // The page kept the press from the listener above.
  return expected.some((p) => event.timeStamp - p.at < PRESS_FOLLOWS_MS && atPoint(event, p));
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
  delayBeforeAim(point: { x: number; y: number }): number;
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
    delayBeforeAim(point) {
      if (!limit || !current?.isConnected) return 0;
      const now = Date.now();
      if (now >= liveGapUntil && (deadSince === null || now - deadSince < limit.deadMs - 200
        || (freeSince !== null && now - freeSince >= limit.liveMs))) return 0;
      const rect = current.getBoundingClientRect();
      if (point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom) return 0;
      // Don't register an expected agent press during the person's Stop window.
      // If the next press could straddle the boundary, start that window early.
      if (now >= liveGapUntil) {
        liveGapUntil = now + limit.liveMs;
        deadSince = null;
        retest();
      }
      return liveGapUntil - now;
    },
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

/** The website's type, with the fonts every computer has: a page part cannot load a font of its own. */
export const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** A button on one of our cards. `primary` is the one solid button, `ghost` the outlined one, `risky` a red, underlined link: it lifts a safety. */
export function cardButton(text: string, kind: 'primary' | 'ghost' | 'risky'): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  // Never in the tab order: a trusted Tab + Enter from the agent must not press it.
  el.tabIndex = -1;
  el.textContent = text;
  setStyle(el, {
    appearance: 'none',
    'box-sizing': 'border-box',
    margin: '0',
    padding: kind === 'risky' ? '4px 8px' : '6px 12px',
    border: kind === 'ghost' ? '1px solid var(--bz-line)' : '1px solid transparent',
    'border-radius': '8px',
    background: kind === 'primary' ? 'var(--bz-primary)' : 'transparent',
    color: kind === 'primary' ? 'var(--bz-primaryFg)' : kind === 'risky' ? 'var(--bz-bad)' : 'var(--bz-fg)',
    font: `500 ${kind === 'risky' ? 12 : 12.5}px/1.5 ${FONT}`,
    'text-decoration': kind === 'risky' ? 'underline' : 'none',
    'text-underline-offset': '3px',
    cursor: 'pointer',
    // No `pointer-events` here: a button that opts in itself stays clickable while its card has stepped aside. It
    // inherits the card's value, so the card yielding makes it dead too.
  });
  return el;
}

/** The small round label on top of a card: what this card is about, in the colour of its meaning. */
export function cardBadge(text: string, tone: 'warn' | 'brand'): HTMLElement {
  return element({
    'align-self': 'flex-start',
    padding: '1px 9px',
    border: `1px solid var(--bz-${tone}Line)`,
    'border-radius': '999px',
    background: `var(--bz-${tone}Soft)`,
    color: `var(--bz-${tone})`,
    font: `500 11.5px/1.6 ${FONT}`,
  }, text);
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
