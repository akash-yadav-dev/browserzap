/**
 * Page engine: the "agent in control" indicator and the approval ring.
 *
 * While a session is acting on this tab the person sees a thin animated border
 * around the viewport and a small pill at the bottom centre with a Stop button.
 * A consequential step that is waiting for the side-panel approval gets a
 * pulsing ring around its target. Both live in closed shadow roots at the top
 * z-index and are pointer-transparent from the page's side.
 *
 * Stop is the one interactive element. Its handler acts only on a trusted click
 * (`event.isTrusted`), so neither the page nor anything the page can dispatch
 * can press it, and the service worker takes control of the session exactly as
 * the side panel's own control switch does.
 */

import { parentOf } from './dom';
import { behind, dress } from './look';
import { APPROVAL_HOST_ATTR, CONTROL_HOST_ATTR, FONT, type Host, cardButton, element, ensureHost, pointerYield, pressedByAgent, reducedMotion, setStyle, swallow } from './overlay';
import { state } from './state';

/** Kept up while an action is running; the next action refreshes it. */
const ACTIVE_MS = 30_000;
/** How long the indicator lingers after the last action. */
const IDLE_MS = 1500;
/** The idle linger, shared with the cursor so both layers go at the same moment. */
export const INDICATOR_IDLE_MS = IDLE_MS;
const PULSE_MS = 1500;
const RING_PULSE_MS = 1100;
/**
 * The most the Stop pill stays unpressable to the person because the agent keeps pressing near it, and how long it is
 * pressable after that (see `pointerYield`). A single press holds it for about 1.2 s, well inside the first.
 */
const STOP_DEAD_MS = 2500;
const STOP_LIVE_MS = 600;
/** A ring never outlives the question: the approval expires long before this. */
const RING_MAX_MS = 120_000;

interface Parts {
  border: HTMLElement;
  pill: HTMLElement;
  dot: HTMLElement;
  who: HTMLElement;
  bypass: boolean;
}

interface Ring {
  host: Host;
  follow: () => void;
}

let host: Host | null = null;
let parts: Parts | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let ring: Ring | null = null;
let ringTimer: ReturnType<typeof setTimeout> | null = null;

function clearHideTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function createParts(root: ShadowRoot): Parts {
  const border = element({
    position: 'absolute',
    inset: '0',
    'box-sizing': 'border-box',
    border: '2px solid var(--bz-brand)',
    'box-shadow': 'inset 0 0 26px color-mix(in srgb, var(--bz-brand) 22%, transparent)',
    opacity: '0.9',
    'pointer-events': 'none',
  });

  const tray = element({
    position: 'absolute',
    left: '0',
    right: '0',
    bottom: '22px',
    display: 'flex',
    'justify-content': 'center',
    'pointer-events': 'none',
  });

  const pill = element({
    display: 'flex',
    'align-items': 'center',
    gap: '9px',
    padding: '4px 5px 4px 12px',
    border: '1px solid var(--bz-line)',
    'border-radius': '999px',
    background: 'var(--bz-surface)',
    color: 'var(--bz-fg)',
    'box-shadow': 'var(--bz-shadow)',
    font: `500 12px/1.5 ${FONT}`,
    'white-space': 'nowrap',
    'pointer-events': 'auto',
  });

  const dot = element({
    width: '6px',
    height: '6px',
    'border-radius': '50%',
    background: 'var(--bz-brand)',
    'flex-shrink': '0',
  });
  const who = element({}, 'BrowserZap · agent working');

  const stop = cardButton('Stop', 'primary');
  setStyle(stop, { padding: '2px 12px', 'border-radius': '999px' });
  // The pill sits above the page: never let its events reach the page's own
  // listeners, and act only on input the person really produced.
  stop.addEventListener('pointerdown', swallow);
  stop.addEventListener('mousedown', swallow);
  stop.addEventListener('click', (event) => {
    swallow(event);
    if (!event.isTrusted || pressedByAgent(event)) return;
    try {
      chrome.runtime.sendMessage({ source: 'engine-control', type: 'stop' }).catch(() => {});
    } catch {
      // Extension reloaded: the indicator goes with it.
    }
    hide(false);
  });

  pill.append(dot, who, stop);
  yielder.apply(pill);
  tray.append(pill);
  root.append(border, tray);
  if (!reducedMotion()) {
    pill.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 6px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ],
      { duration: 160, easing: 'ease-out' },
    );
  }
  return { border, pill, dot, who, bypass: false };
}

/** The pill's step-aside, shared by every redraw (see `pointerYield`). */
const yielder = pointerYield({ deadMs: STOP_DEAD_MS, liveMs: STOP_LIVE_MS });

/**
 * A click the agent is about to make lands where the cursor is going. Input
 * dispatched over CDP is trusted, exactly like the person's own, so the only
 * rule that keeps "an agent can never press Stop" true is the pill stepping
 * aside: for the moment of that click it takes no pointer events, and the page
 * underneath gets the click.
 */
export function stepAside(): void {
  if (!host?.el.isConnected || !parts) return;
  yielder.aside(parts.pill);
}

export function stopDelay(point: { x: number; y: number }): number {
  return host?.el.isConnected && parts ? yielder.delayBeforeAim(point) : 0;
}

/** Where the Stop pill is, so the approval card does not cover it; null while it is not shown. */
export function pillBox(): DOMRect | null {
  if (!host?.el.isConnected || !parts) return null;
  const box = parts.pill.getBoundingClientRect();
  return box.width > 0 ? box : null;
}

function ensureOverlay(): Parts | null {
  if (host?.el.isConnected && parts) return parts;
  const fresh = ensureHost(host, CONTROL_HOST_ATTR);
  host = fresh;
  if (!fresh) {
    parts = null;
    return null;
  }
  parts = createParts(fresh.root);
  dress(parts.border, () => null);
  dress(parts.pill, () => behind(innerWidth / 2, innerHeight - 36));
  if (!reducedMotion()) {
    parts.border.animate(
      [{ opacity: 0.45 }, { opacity: 1 }],
      { duration: PULSE_MS, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' },
    );
  }
  return parts;
}

/** Bypass mode is amber everywhere (the pill, the frame, the toolbar badge), so nobody mistakes it for default mode. */
function applyBypassLook(p: Parts, bypass: boolean): void {
  if (p.bypass === bypass) return;
  p.bypass = bypass;
  const tone = bypass ? 'warn' : 'brand';
  setStyle(p.border, {
    border: `2px solid var(--bz-${tone})`,
    'box-shadow': `inset 0 0 26px color-mix(in srgb, var(--bz-${tone}) 26%, transparent)`,
  });
  setStyle(p.dot, { background: `var(--bz-${tone})` });
  p.who.textContent = bypass ? 'BrowserZap · bypass mode' : 'BrowserZap · agent working';
}

function show(lingerMs: number, bypass = false): void {
  const p = ensureOverlay();
  if (!p) return;
  applyBypassLook(p, bypass);
  clearHideTimer();
  hideTimer = setTimeout(() => hide(false), lingerMs);
}

function hide(immediate: boolean): void {
  clearHideTimer();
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
}

// ─── Approval ring ───────────────────────────────────────────────────────────

function hideRing(): void {
  if (ringTimer !== null) {
    clearTimeout(ringTimer);
    ringTimer = null;
  }
  if (!ring) return;
  const current = ring;
  ring = null;
  removeEventListener('scroll', current.follow, true);
  removeEventListener('resize', current.follow);
  current.host.el.remove();
}

/** A pulsing ring around the element the user is being asked about. */
function showRing(ref: string): void {
  const el = state.refs.get(ref)?.el.deref();
  if (!el || !el.isConnected) {
    hideRing();
    return;
  }
  hideRing();
  const fresh = ensureHost(null, APPROVAL_HOST_ATTR);
  if (!fresh) return;
  const frame = element({
    position: 'absolute',
    left: '0',
    top: '0',
    'will-change': 'transform',
    'pointer-events': 'none',
  });
  const box = element({
    position: 'absolute',
    inset: '0',
    'box-sizing': 'border-box',
    border: '2px solid var(--bz-warn)',
    'border-radius': '8px',
    'box-shadow': '0 0 0 3px color-mix(in srgb, var(--bz-warn) 24%, transparent)',
    opacity: '0.9',
  });
  frame.append(box);
  fresh.root.append(frame);
  dress(frame, () => parentOf(el));

  const follow = () => {
    if (!el.isConnected) {
      hideRing();
      return;
    }
    const rect = el.getBoundingClientRect();
    setStyle(frame, {
      width: `${Math.round(rect.width + 6)}px`,
      height: `${Math.round(rect.height + 6)}px`,
      transform: `translate3d(${Math.round(rect.left - 3)}px, ${Math.round(rect.top - 3)}px, 0)`,
    });
  };
  follow();
  ring = { host: fresh, follow };
  ringTimer = setTimeout(() => hideRing(), RING_MAX_MS);
  // The ring follows its element however motion is set: under "reduce motion" only the pulse is dropped. Without the
  // listeners a static ring stayed where the page was when it was drawn and, once the page scrolled, circled nothing
  // (SEC-M9); hideRing removes them either way.
  if (!reducedMotion()) {
    box.animate(
      [{ opacity: 0.5, transform: 'scale(1)' }, { opacity: 1, transform: 'scale(1.015)' }],
      { duration: RING_PULSE_MS, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' },
    );
  }
  addEventListener('scroll', follow, { capture: true, passive: true });
  addEventListener('resize', follow, { passive: true });
}

// ─── Operation ───────────────────────────────────────────────────────────────

/**
 * `show` keeps the indicator up while an action runs, `idle` moves it to its
 * short linger, `hide` removes it and the ring, `ring` marks the target of an
 * approval that is pending, `ringHide` clears that mark.
 */
export function indicator(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'show');
  if (phase === 'hide') {
    hide(args.immediate === true);
    hideRing();
    return { ok: true };
  }
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  if (phase === 'ring') {
    showRing(String(args.ref ?? ''));
    return { ok: true };
  }
  if (phase === 'ringHide') {
    hideRing();
    return { ok: true };
  }
  show(phase === 'idle' ? IDLE_MS : ACTIVE_MS, args.bypass === true);
  return { ok: true };
}
