/**
 * Page engine: the "agent finished" note.
 *
 * A session ends and its tabs close (D-38, K-7). A tab the person dragged out
 * of the group is theirs and stays open, and so does a tab they were typing in
 * during a hand-off. Either way the page used to go silent: the agent was gone
 * and nothing said so. This draws a short note — *The agent finished — this tab
 * is yours* — on exactly those kept tabs, with a dismiss button. It goes on its
 * own after the indicator's idle timing, so it never lingers.
 *
 * Closed shadow root like the other overlays: no snapshot, target matcher or
 * change tracker can see it. Dismiss only acts on a trusted click.
 */

import { NOTE_HOST_ATTR, type Host, accent, element, ensureHost, reducedMotion, setStyle } from './overlay';
import { INDICATOR_IDLE_MS } from './indicator';

const CARD_MAX_WIDTH = 380;
const MESSAGE_MAX = 240;
/**
 * The indicator's own idle linger (1.5 s) is too short to read a sentence; the
 * note goes on the same rhythm, kept up for a few of those so it is readable,
 * and the person can dismiss it at once.
 */
const LINGER_MS = INDICATOR_IDLE_MS * 4;

interface Parts {
  card: HTMLElement;
  message: HTMLElement;
}

let host: Host | null = null;
let parts: Parts | null = null;
let message: string | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function swallow(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function clearTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function createParts(root: ShadowRoot): Parts {
  const colours = accent();

  const card = element({
    position: 'absolute',
    left: '50%',
    bottom: '26px',
    transform: 'translateX(-50%)',
    width: `min(${CARD_MAX_WIDTH}px, calc(100vw - 32px))`,
    'box-sizing': 'border-box',
    display: 'flex',
    'align-items': 'center',
    gap: '10px',
    padding: '9px 10px 9px 14px',
    'border-radius': '11px',
    background: 'rgba(17, 17, 17, 0.94)',
    color: '#ffffff',
    border: `1px solid ${colours.soft}`,
    'box-shadow': '0 10px 30px rgba(0, 0, 0, 0.36)',
    font: '500 12.5px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    'pointer-events': 'auto',
  });

  const messageEl = element({
    flex: '1 1 auto',
    'overflow-wrap': 'anywhere',
  });

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.tabIndex = -1;
  dismiss.setAttribute('aria-label', 'Dismiss');
  dismiss.textContent = '×';
  setStyle(dismiss, {
    appearance: 'none',
    margin: '0',
    padding: '0 7px',
    border: '0',
    'border-radius': '999px',
    background: 'transparent',
    color: '#ffffff',
    font: '700 16px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
    cursor: 'pointer',
    'pointer-events': 'auto',
  });
  dismiss.addEventListener('pointerdown', swallow);
  dismiss.addEventListener('mousedown', swallow);
  dismiss.addEventListener('click', (event) => {
    swallow(event);
    if (!event.isTrusted) return;
    hide();
  });

  card.append(messageEl, dismiss);
  root.append(card);
  if (!reducedMotion()) {
    card.animate(
      [
        { opacity: 0, transform: 'translate(-50%, 6px)' },
        { opacity: 1, transform: 'translate(-50%, 0)' },
      ],
      { duration: 160, easing: 'ease-out' },
    );
  }
  return { card, message: messageEl };
}

function paint(): Record<string, unknown> {
  if (message === null) return { ok: true, skipped: true };
  const fresh = ensureHost(host, NOTE_HOST_ATTR, { role: 'status', label: 'BrowserZap' });
  host = fresh;
  if (!fresh) {
    parts = null;
    return { ok: true, skipped: true };
  }
  if (!parts) parts = createParts(fresh.root);
  const text = message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX - 1)}…` : message;
  parts.message.textContent = text;
  clearTimer();
  hideTimer = setTimeout(hide, LINGER_MS);
  return { ok: true };
}

function hide(): void {
  clearTimer();
  message = null;
  if (!host) return;
  host.el.remove();
  host = null;
  parts = null;
}

/** `show` draws the note, `hide` takes it away. */
export function note(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'show');
  if (phase === 'hide') {
    hide();
    return { ok: true };
  }
  message = String(args.message ?? 'The agent finished — this tab is yours.');
  if (document.visibilityState !== 'visible') return { ok: true, skipped: true };
  return paint();
}

// Drawn the moment the person looks at a tab that was in the background.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && message !== null && !host?.el.isConnected) paint();
});
