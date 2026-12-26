/**
 * Page engine: the hand-off prompt — "Your turn".
 *
 * A refused sensitive fill and task_pause both ask the person to do one step in
 * the page. Until now only the side panel said so; the page itself stayed
 * silent. This draws the ask where the person is looking: a card at the bottom
 * centre (at the top when it would cover the field) with the reason and a **Done** button, and — when the step names a
 * field — a pulsing ring around that field plus focus, so they can type at once.
 *
 * It lives in a closed shadow root like the other overlays: the page sees an
 * empty host, so no snapshot, target matcher or change tracker can see the card.
 * Unlike them it is announced to assistive technology (a labelled dialog): the
 * person has to read it.
 *
 * Done is the one interactive part, and it follows the same rule as Stop: it
 * acts only on a trusted click (`event.isTrusted`) and only tells the service
 * worker, which checks the tab belongs to the session and the hand-off is still
 * open. The button is out of the tab order, so an agent's own trusted Tab +
 * Enter can never press it and hand itself control back.
 *
 * Nothing here reads or stores what the person types.
 */

import type { Target } from '../types/engine';
import { clean, clip, parentOf } from './dom';
import { match } from './match';
import { state } from './state';
import { behind, dress } from './look';
import { FONT, HANDOFF_HOST_ATTR, type Host, cardBadge, cardButton, element, ensureHost, pointerYield, pressedByAgent, reducedMotion, restoreHost, setStyle, suppressHost, swallow } from './overlay';
import { deepActiveElement, editableOf } from './interact';

const PULSE_MS = 1100;
const CARD_MAX_WIDTH = 380;
/** Space between the card and the edge of the page area. */
const CARD_EDGE = 28;
/** Long messages are the agent's own words; the side panel shows them in full. */
const MESSAGE_MAX = 420;
/** How long Done stays out of the way of one agent click. */
/** Done's step-aside, shared by every repaint (see `pointerYield`). */
const yielder = pointerYield();

interface Parts {
  card: HTMLElement;
  message: HTMLElement;
  done: HTMLButtonElement;
  frame: HTMLElement;
  box: HTMLElement;
}

interface Pending {
  message: string;
  target?: Target;
  field: Element | null;
}

let host: Host | null = null;
let parts: Parts | null = null;
let pending: Pending | null = null;
let follow: (() => void) | null = null;
/** Which hand-off this prompt answers; a newer one replaces it. */
let pauseId = '';
/**
 * The person has typed on this page while the prompt was up. Only a boolean is
 * kept — never a key, never a value — and only a trusted event counts. The
 * service worker reads it when the session ends: a tab someone was typing in
 * is theirs and is kept instead of closed.
 */
let typed = false;

function noteTyping(event: Event): void {
  if (event.isTrusted) typed = true;
}

function createParts(root: ShadowRoot): Parts {
  const card = element({
    position: 'absolute',
    left: '50%',
    bottom: `${CARD_EDGE}px`,
    transform: 'translateX(-50%)',
    width: `min(${CARD_MAX_WIDTH}px, calc(100vw - 32px))`,
    'box-sizing': 'border-box',
    display: 'flex',
    'flex-direction': 'column',
    'align-items': 'flex-start',
    gap: '8px',
    padding: '12px 14px 14px',
    'border-radius': '14px',
    background: 'var(--bz-surface)',
    color: 'var(--bz-fg)',
    border: '1px solid var(--bz-brandLine)',
    'box-shadow': 'var(--bz-shadow)',
    font: `400 13px/1.5 ${FONT}`,
    'text-align': 'left',
    'pointer-events': 'none',
  });

  const heading = cardBadge('Your turn', 'brand');

  const message = element({
    'overflow-wrap': 'anywhere',
    'white-space': 'pre-wrap',
  });

  const done = cardButton('Done', 'primary');
  setStyle(done, { 'min-width': '88px' });
  // Done is the one part of the card that takes pointer events (the card itself is transparent, so the page under it
  // stays usable). The yielder owns the property, so an agent's click can never press it (`handoffStepAside`).
  yielder.apply(done);
  done.addEventListener('pointerdown', swallow);
  done.addEventListener('mousedown', swallow);
  done.addEventListener('click', (event) => {
    swallow(event);
    if (!event.isTrusted || pressedByAgent(event)) return;
    try {
      // The service worker confirms the hand-off is still open, for this tab,
      // before handing control back — exactly like the side panel's own button.
      chrome.runtime.sendMessage({ source: 'engine-handoff', type: 'done', pauseId }).catch(() => {});
    } catch {
      // Extension reloaded: the prompt goes with it, and the person can still
      // hand back in the side panel.
    }
  });

  card.append(heading, message, done);

  // The pulsing ring around the field the person has to fill. Positioned from
  // the field's box on every scroll and resize, never by styling the page.
  const frame = element({
    position: 'absolute',
    left: '0',
    top: '0',
    'box-sizing': 'border-box',
    'will-change': 'transform',
    opacity: '0',
    'pointer-events': 'none',
  });
  frame.setAttribute('data-bz-ring', 'field');
  const box = element({
    position: 'absolute',
    inset: '0',
    'box-sizing': 'border-box',
    border: '2px solid var(--bz-brand)',
    'border-radius': '8px',
    'box-shadow': '0 0 0 3px color-mix(in srgb, var(--bz-brand) 24%, transparent)',
    opacity: '0.9',
  });
  frame.append(box);

  root.append(frame, card);
  return { card, message, done, frame, box };
}

/** The field to mark: the ref from the refusal, else the same control on the new document. */
function fieldFor(target: Target | undefined): Element | null {
  if (!target) return null;
  if (target.ref) {
    const el = state.refs.get(target.ref)?.el.deref();
    if (el?.isConnected) return el;
  }
  if (target.name || target.label) {
    const found = match({ role: target.role, name: target.name, label: target.label, within: target.within });
    if (!('ok' in found)) return found.el;
  }
  return null;
}

function hideRing(): void {
  if (follow) {
    removeEventListener('scroll', follow, true);
    removeEventListener('resize', follow);
    follow = null;
  }
  if (parts) {
    parts.frame.style.setProperty('opacity', '0');
    parts.frame.getAnimations().forEach((animation) => animation.cancel());
  }
}

/** Never on top of the field the person has to fill: the card moves to the top when that field is under it. */
function placeCard(field: Element | null): void {
  if (!parts) return;
  const { offsetWidth: width, offsetHeight: height } = parts.card;
  const rect = field?.isConnected ? field.getBoundingClientRect() : null;
  const top = innerHeight - CARD_EDGE - height;
  const covers = rect !== null && rect.bottom > top - 8 && rect.top < innerHeight
    && rect.right > (innerWidth - width) / 2 && rect.left < (innerWidth + width) / 2;
  const roomAbove = rect !== null && rect.top - 8 > CARD_EDGE + height;
  setStyle(parts.card, covers && roomAbove ? { top: `${CARD_EDGE}px`, bottom: 'auto' } : { top: 'auto', bottom: `${CARD_EDGE}px` });
}

function markField(field: Element | null): void {
  if (!parts) return;
  hideRing();
  placeCard(field);
  if (!field || !field.isConnected) return;
  const p = parts;
  const paintRing = (): void => {
    if (!field.isConnected) return;
    const rect = field.getBoundingClientRect();
    setStyle(p.frame, {
      width: `${Math.round(rect.width + 6)}px`,
      height: `${Math.round(rect.height + 6)}px`,
      transform: `translate3d(${Math.round(rect.left - 3)}px, ${Math.round(rect.top - 3)}px, 0)`,
      opacity: '1',
    });
    placeCard(field);
  };
  paintRing();
  follow = paintRing;
  addEventListener('scroll', follow, { capture: true, passive: true });
  addEventListener('resize', follow, { passive: true });
  if (!reducedMotion()) {
    p.box.animate(
      [{ opacity: 0.5, transform: 'scale(1)' }, { opacity: 1, transform: 'scale(1.015)' }],
      { duration: PULSE_MS, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' },
    );
  }
}

/** Focus the field for them, so typing starts at once (a scroll follows too). */
function focusField(field: Element | null): boolean {
  if (!field || editableOf(field) === null) return false;
  try {
    (field as HTMLElement).focus({ preventScroll: false });
  } catch {
    return false;
  }
  return deepActiveElement() === field;
}

function paint(): Record<string, unknown> {
  const current = pending;
  if (!current) return { ok: true, skipped: true };
  const fresh = ensureHost(host, HANDOFF_HOST_ATTR, { role: 'alertdialog', label: 'BrowserZap: your turn' });
  host = fresh;
  if (!fresh) {
    parts = null;
    return { ok: true, skipped: true };
  }
  if (!parts) parts = createParts(fresh.root);
  yielder.apply(parts.done);

  parts.message.textContent = current.message;
  // Only a trusted input event counts as "the person typed here" (K-7): the
  // session-end rule keeps that tab instead of closing it.
  document.addEventListener('input', noteTyping, true);
  if (!current.field) current.field = fieldFor(current.target);
  const field = current.field;
  // Focus first: focusing scrolls the field into view, and the ring then marks
  // where it actually is.
  const focused = focusField(field);
  markField(field);
  const { card } = parts;
  dress(card, () => { const at = card.getBoundingClientRect(); return behind(innerWidth / 2, at.top + at.height / 2); });
  dress(parts.frame, () => (current.field ? parentOf(current.field) : null));
  return { ok: true, ringed: Boolean(field), focused };
}

function clear(): void {
  hideRing();
  document.removeEventListener('input', noteTyping, true);
  pending = null;
  typed = false;
  if (!host) return;
  host.el.remove();
  host = null;
  parts = null;
}

// A prompt that arrived while the tab was in the background is drawn as soon as
// the person looks at it — the state (pending) is what decides, not this call.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pending) paint();
});

/**
 * The agent's click is about to land here. Input dispatched over CDP is trusted like the person's, so Done (which hands
 * control back to the agent) must not take that click: for the moment of it the button is pointer-transparent and the
 * page underneath gets the click, exactly like the Stop pill and the approval card.
 */
export function handoffStepAside(): void {
  if (!host?.el.isConnected || !parts) return;
  yielder.aside(parts.done);
}

/**
 * `show` draws (or updates) the prompt and marks its field, `hide` takes it
 * away, `suppress`/`restore` only hide it for a moment — a screenshot must not
 * contain it, and the person must still see it afterwards.
 */
export function handoff(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'show');
  if (phase === 'status') {
    return { ok: true, paused: Boolean(pending), typed };
  }
  if (phase === 'hide') {
    clear();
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
    if (parts) yielder.apply(parts.done);
    return { ok: true };
  }

  pending = {
    message: clip(clean(String(args.message ?? 'The agent needs you to take over.')), MESSAGE_MAX),
    target: (args.target ?? undefined) as Target | undefined,
    field: null,
  };
  pauseId = String(args.pauseId ?? '');
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  return paint();
}
