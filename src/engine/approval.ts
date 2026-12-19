/**
 * Page engine: the on-page approval card — "Approve once" / "Deny".
 *
 * A consequential action (submit, pay, delete…) stops and asks. Until 0.6.1 the
 * only place to answer was the side panel, which Chrome never opens by itself,
 * so in a real Chrome window the person saw a pulsing ring and pressed the
 * page's own button instead. The ask now appears where they are looking: a card
 * beside the ringed element, in the same closed shadow root style as the
 * hand-off prompt.
 *
 * The two buttons follow the Done rule exactly. They act only on a trusted
 * click (`event.isTrusted`), they are never in the tab order (`tabIndex = -1`),
 * and they only tell the service worker the id it already knows — the worker
 * re-checks that the approval is still pending for this session and tab before
 * it decides anything. An agent therefore cannot approve its own action, not
 * even with its own trusted input: while a click is due to land on the card it
 * turns pointer-transparent for a moment (`stepAside`), exactly like the Stop
 * pill.
 *
 * Nothing here reads or stores page content beyond the summary the service
 * worker chose to show.
 */

import { state } from './state';
import { APPROVE_HOST_ATTR, type Host, accent, element, ensureHost, pointerYield, reducedMotion, restoreHost, setStyle, suppressHost } from './overlay';

const CARD_MAX_WIDTH = 300;
const CARD_GAP = 8;
const SUMMARY_MAX = 200;
/** A card never outlives the question (the approval itself expires in 5 min). */
const CARD_MAX_MS = 5 * 60_000;
/** The card's step-aside, shared by every repaint (see `pointerYield`). */
const yielder = pointerYield();

interface Parts {
  card: HTMLElement;
  summary: HTMLElement;
  risk: HTMLElement;
  approve: HTMLButtonElement;
  deny: HTMLButtonElement;
  /** "Always allow on this site" (Settings → Permissions); hidden for payments. */
  always: HTMLButtonElement;
}

interface Pending {
  approvalId: string;
  summary: string;
  risk: string;
  ref?: string;
  canRemember: boolean;
}

let host: Host | null = null;
let parts: Parts | null = null;
let pending: Pending | null = null;
let follow: (() => void) | null = null;
/** The animation frame a scroll or resize has asked a placement for; one placement per frame however many events fire. */
let followFrame = 0;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function swallow(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function riskWords(risk: string): string {
  const clean = risk.replace(/_/g, ' ').trim();
  return clean ? `Risk: ${clean}` : 'Needs your OK';
}

function decide(approvalId: string, approve: boolean, remember = false): void {
  try {
    chrome.runtime.sendMessage({ source: 'engine-approval', type: 'decide', approvalId, approve, remember }).catch(() => {});
  } catch {
    // Extension reloaded: the card goes with it; the side panel still answers.
  }
}

function button(colours: { strong: string; ink: string }, text: string, primary: boolean, link = false): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  // Never in the tab order: a trusted Tab + Enter must not press it.
  el.tabIndex = -1;
  el.textContent = text;
  setStyle(el, {
    appearance: 'none',
    margin: '0',
    padding: link ? '2px 0' : '6px 14px',
    border: primary || link ? '0' : '1px solid rgba(255, 255, 255, 0.35)',
    'border-radius': '999px',
    background: primary ? colours.strong : 'transparent',
    color: primary ? colours.ink : link ? colours.strong : '#ffffff',
    font: `${link ? 600 : 700} ${link ? 11.5 : 12}px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`,
    'text-decoration': link ? 'underline' : 'none',
    cursor: 'pointer',
    // No `pointer-events` here: a button that opts in itself stays clickable while the card has stepped aside. It
    // inherits the card's value, so the card yielding makes it dead too.
  });
  el.addEventListener('pointerdown', swallow);
  el.addEventListener('mousedown', swallow);
  el.addEventListener('click', (event) => {
    swallow(event);
    if (!event.isTrusted) return;
    const always = el === parts?.always;
    decide(pending?.approvalId ?? '', el === parts?.approve || always, always);
  });
  return el;
}

function createParts(root: ShadowRoot): Parts {
  const colours = accent();

  const card = element({
    position: 'absolute',
    left: '0',
    top: '0',
    width: `min(${CARD_MAX_WIDTH}px, calc(100vw - 24px))`,
    'box-sizing': 'border-box',
    display: 'flex',
    'flex-direction': 'column',
    'align-items': 'flex-start',
    gap: '6px',
    padding: '10px 13px 11px',
    'border-radius': '11px',
    background: 'rgba(17, 17, 17, 0.96)',
    color: '#ffffff',
    border: `1px solid ${colours.strong}`,
    'box-shadow': '0 12px 32px rgba(0, 0, 0, 0.42)',
    font: '500 12.5px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'pointer-events': 'auto',
  });

  const heading = element({
    font: '700 11.5px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'letter-spacing': '0.06em',
    'text-transform': 'uppercase',
  }, 'Your agent wants to do this');

  const summary = element({ 'overflow-wrap': 'anywhere' });
  const risk = element({
    opacity: '0.7',
    font: '500 11px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  });

  // People pressed the page's own button instead (0.8 scope): say who presses it.
  const how = element({
    opacity: '0.85',
    font: '500 11.5px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  }, 'Press Approve once here — the agent then presses the button itself.');

  const row = element({
    display: 'flex',
    gap: '8px',
    'align-items': 'center',
    'margin-top': '3px',
  });

  const approve = button(colours, 'Approve once', true);
  const deny = button(colours, 'Deny', false);
  row.append(approve, deny);
  const always = button(colours, 'Always allow on this site', false, true);
  card.append(heading, summary, risk, how, row, always);

  if (!reducedMotion()) {
    card.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 4px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: 140, easing: 'ease-out' },
    );
  }
  root.append(card);
  yielder.apply(card);
  return { card, summary, risk, approve, deny, always };
}

/** The element the ring marks: the ref the service worker sent. */
function targetFor(ref: string | undefined): Element | null {
  if (!ref) return null;
  const el = state.refs.get(ref)?.el.deref();
  return el?.isConnected ? el : null;
}

function hideFollow(): void {
  if (!follow) return;
  if (followFrame) cancelAnimationFrame(followFrame);
  followFrame = 0;
  removeEventListener('scroll', follow, true);
  removeEventListener('resize', follow);
  follow = null;
}

/** The controls the card must never cover (B-01). */
const CONTROL_SELECTOR = [
  'input', 'select', 'textarea', 'button', 'a[href]', 'summary',
  '[contenteditable=""]', '[contenteditable="true"]',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
  '[role="switch"]', '[role="tab"]', '[role="combobox"]', '[role="textbox"]', '[role="menuitem"]',
].join(',');

interface Spot { left: number; top: number }
interface Box { left: number; top: number; right: number; bottom: number }

/**
 * What the card must not cover, measured once per placement: the marked element itself (the person needs to see what
 * they approve) first, then every other visible control on the page. A placement tries many spots, and walking the
 * page's controls again for each one cost over a second on a page with thousands of them (perf 3b-1).
 */
function obstaclesFor(target: Element): Box[] {
  const boxes: Box[] = [];
  const t = target.getBoundingClientRect();
  boxes.push({ left: t.left, top: t.top, right: t.right, bottom: t.bottom });
  for (const el of document.querySelectorAll(CONTROL_SELECTOR)) {
    if (el === target || target.contains(el) || el.contains(target)) continue;
    // Skip what cannot be covered before asking for its style: a big page has
    // many controls and the card is placed on every scroll.
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    boxes.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return boxes;
}

/** How much of `spot` sits over the obstacles. 0 means it covers none. */
function coveredArea(spot: Spot, width: number, height: number, obstacles: Box[]): number {
  let area = 0;
  for (const r of obstacles) {
    const overlapX = Math.min(spot.left + width, r.right) - Math.max(spot.left, r.left);
    const overlapY = Math.min(spot.top + height, r.bottom) - Math.max(spot.top, r.top);
    if (overlapX > 0 && overlapY > 0) area += overlapX * overlapY;
  }
  return area;
}

/** A spot is usable when the whole card is on screen and it covers no other control. */
export function findSpot(target: Element, rect: DOMRect, width: number, height: number): Spot {
  const obstacles = obstaclesFor(target);
  const gap = CARD_GAP;
  const clampLeft = (left: number) => Math.min(Math.max(8, Math.round(left)), Math.max(8, innerWidth - width - 8));
  const clampTop = (top: number) => Math.min(Math.max(8, Math.round(top)), Math.max(8, innerHeight - height - 8));
  // Below first (the usual place), then above, then beside: never on top of a
  // field just because above the marked element happened to have room (B-01).
  const below = rect.bottom + gap;
  const above = rect.top - gap - height;
  const sideTop = rect.top + (rect.height - height) / 2;
  const spots: Spot[] = [
    { left: rect.left, top: below },
    { left: rect.right - width, top: below },
    { left: rect.left, top: above },
    { left: rect.right - width, top: above },
    { left: rect.right + gap, top: sideTop },
    { left: rect.left - gap - width, top: sideTop },
  ];
  // Every spot is first moved fully on screen (a card beside a button near the
  // bottom edge slides up), then judged by what it would cover. A spot only
  // drops out when the card cannot fit beside the element at all.
  const fitsBeside = (spot: Spot) => spot.left >= 8 && spot.left + width <= innerWidth - 8;
  const onScreen = spots.filter(fitsBeside)
    .concat(spots.filter((spot) => !fitsBeside(spot)).map((spot) => ({ left: clampLeft(spot.left), top: spot.top })))
    .map((spot) => ({ left: clampLeft(spot.left), top: clampTop(spot.top) }));
  const clear = onScreen.find((spot) => coveredArea(spot, width, height, obstacles) === 0);
  if (clear) return clear;
  // Still covering something: slide along the same rows (beside, below, above)
  // until the card clears every control — e.g. past the right edge of wide
  // fields above a short button. At most ~3 × 24 tries, only on crowded pages.
  const rows = [...new Set(onScreen.map((spot) => spot.top))];
  const step = Math.max(24, Math.round((innerWidth - width) / 24));
  for (const top of rows) {
    for (let left = 8; left <= innerWidth - width - 8; left += step) {
      const spot = { left, top };
      if (coveredArea(spot, width, height, obstacles) === 0) return spot;
    }
  }
  // A page can be tight enough that no ideal spot exists. Take the one that
  // covers the least, so a field is still mostly readable and the buttons stay usable.
  if (onScreen.length > 0) {
    return onScreen.reduce((best, spot) =>
      coveredArea(spot, width, height, obstacles) < coveredArea(best, width, height, obstacles) ? spot : best);
  }
  // Card taller/wider than the viewport: keep the old fallback, on screen.
  return { left: clampLeft(rect.left), top: clampTop(below + height <= innerHeight - 8 ? below : above) };
}

/** Beside the element: below it when there is room, above or beside it otherwise — never over a control. */
function place(): void {
  if (!parts) return;
  const card = parts.card;
  const target = targetFor(pending?.ref);
  const width = card.offsetWidth || CARD_MAX_WIDTH;
  const height = card.offsetHeight || 96;
  if (!target) {
    setStyle(card, {
      left: `${Math.round((innerWidth - width) / 2)}px`,
      top: `${Math.round(innerHeight - height - 28)}px`,
    });
    return;
  }
  const spot = findSpot(target, target.getBoundingClientRect(), width, height);
  setStyle(card, { left: `${spot.left}px`, top: `${spot.top}px` });
}

function clearTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function hide(): void {
  clearTimer();
  hideFollow();
  pending = null;
  if (!host) return;
  host.el.remove();
  host = null;
  parts = null;
}

function paint(): Record<string, unknown> {
  const current = pending;
  if (!current) return { ok: true, skipped: true };
  const fresh = ensureHost(host, APPROVE_HOST_ATTR, { role: 'alertdialog', label: 'BrowserZap: approve this action' });
  host = fresh;
  if (!fresh) {
    parts = null;
    return { ok: true, skipped: true };
  }
  if (!parts) parts = createParts(fresh.root);
  const p = parts;
  p.summary.textContent = clip(current.summary, SUMMARY_MAX);
  p.risk.textContent = riskWords(current.risk);
  p.always.style.display = current.canRemember ? 'inline-block' : 'none';
  // Measured after the text is in, so the card knows its own size.
  place();
  yielder.apply(p.card);
  hideFollow();
  const onMoved = () => {
    // Several scrolling boxes can fire in one frame: place once, in that frame (a scroll or resize event runs
    // right before the frame's animation callbacks, so the card is where it should be when the frame is drawn).
    if (followFrame) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      if (follow !== onMoved) return;
      const target = targetFor(current.ref);
      if (current.ref && !target) {
        hide();
        return;
      }
      place();
      // Moved: the card is tested again against the presses still landing.
      yielder.apply(p.card);
    });
  };
  follow = onMoved;
  addEventListener('scroll', follow, { capture: true, passive: true });
  addEventListener('resize', follow, { passive: true });
  clearTimer();
  hideTimer = setTimeout(hide, CARD_MAX_MS);
  // The card takes pointer events again unless an agent click is just landing (a repaint inside that window stays dead).
  yielder.apply(p.card);
  return { ok: true };
}

/**
 * The agent's click is about to land here. Input dispatched over CDP is
 * trusted, exactly like the person's own, so the only rule that keeps "an agent
 * cannot approve its own action" true is the card stepping aside for a moment —
 * the page underneath then gets the click, as if the card were not there.
 */
export function approveStepAside(): void {
  if (!host?.el.isConnected || !parts) return;
  yielder.aside(parts.card);
}

/**
 * `show` draws (or replaces) the card, `hide` takes it away, `suppress` and
 * `restore` only hide it for a moment (a screenshot must not contain it).
 */
export function approval(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'show');
  if (phase === 'hide') {
    // With an id, only that request's card goes.
    if (args.approvalId !== undefined && pending?.approvalId !== String(args.approvalId)) return { ok: true };
    hide();
    return { ok: true };
  }
  if (!host?.el.isConnected) {
    host = null;
    parts = null;
  }
  if (phase === 'suppress') {
    suppressHost(host);
    return { ok: true };
  }
  if (phase === 'restore') {
    restoreHost(host);
    if (parts) yielder.apply(parts.card);
    return { ok: true };
  }
  pending = {
    approvalId: String(args.approvalId ?? ''),
    summary: String(args.summary ?? 'This action needs your OK.'),
    risk: String(args.risk ?? ''),
    ref: args.ref === undefined ? undefined : String(args.ref),
    canRemember: args.canRemember === true,
  };
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  return paint();
}

// A card that arrived while the tab was in the background is drawn as soon as
// the person looks at it — the pending state decides, not this call.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pending && !host?.el.isConnected) paint();
});
