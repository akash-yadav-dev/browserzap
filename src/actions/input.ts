/**
 * Trusted input through chrome.debugger, and the in-page fallback for tabs
 * Chrome renders no frames for.
 */

import type { ResolvedTarget } from '../types/engine';
import type { ActionContext } from './context';
import { ActionFailure, fromEngine } from './results';
import { sleep } from './polling';
import { Navigating, engine } from './engine-client';
import { trackTab, untrackTab } from './network';
import { devlogDetached, startDevlog } from './devlog';
import type { EngineFailure } from '../types/engine';
import { LIMITS } from '../types/limits';

const attachedTabs = new Set<number>();
/** Tabs where the user pressed "Cancel" on Chrome's debugging bar. Never re-attach silently. */
const userDetachedTabs = new Set<number>();

/**
 * The debugger already on this tab may be BrowserZap's own, left over from a
 * service worker Chrome stopped. Chrome does not say who attached, but only the
 * extension that attached may detach: if detaching works it was ours, and we
 * attach again cleanly. Anyone else's attachment (DevTools, another extension)
 * makes detach fail, and the caller refuses as before.
 */
function reclaimOwnAttachment(tabId: number): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      if (chrome.runtime.lastError) { resolve(false); return; }
      chrome.debugger.attach({ tabId }, '1.3', () => resolve(!chrome.runtime.lastError));
    });
  });
}

export async function ensureDebuggerAttached(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) return;
  if (userDetachedTabs.has(tabId)) {
    throw new ActionFailure(
      'PERMISSION_REQUIRED',
      'You stopped BrowserZap from controlling this tab. Hand control back in the BrowserZap side panel to allow it again.',
    );
  }
  await new Promise<void>((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      const err = chrome.runtime.lastError;
      if (err && !err.message?.includes('Already attached')) {
        // Chrome stops the service worker when idle (and on an extension reload) but keeps
        // its debugger attachment: the new worker does not know it and is refused with
        // "Another debugger is already attached". When that debugger is BrowserZap's
        // own, take it back; anyone else's (DevTools, another extension) is still refused.
        void reclaimOwnAttachment(tabId).then((ours) => {
          if (!ours) {
            reject(new ActionFailure('PERMISSION_REQUIRED', `Could not attach to the tab: ${err.message}`));
            return;
          }
          attachedTabs.add(tabId);
          resolve();
        });
        return;
      }
      attachedTabs.add(tabId);
      resolve();
    });
  });
  // Watch the page's own requests so a slow step can say what it waited for
  // (network.ts). Best effort: without it, diagnosis just says less.
  trackTab(tabId);
  await cdp(tabId, 'Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }).catch(() => untrackTab(tabId));
  // page_console / page_network (devlog.ts): the browser's own messages are collected from now on.
  await startDevlog(tabId, (method) => cdp(tabId, method));
  // A tab attached outside a held action (one it switched to mid-call) still gets let go of.
  scheduleIdleDetach(tabId);
}

export function markDetached(tabId: number): void {
  attachedTabs.delete(tabId);
  untrackTab(tabId);
  devlogDetached(tabId);
  userDetachedTabs.delete(tabId);
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
  inUse.delete(tabId);
}

// ─── Detaching (D-35) ────────────────────────────────────────────────────────
//
// While the debugger is attached Chrome shows "BrowserZap started debugging
// this browser". It is let go when the session ends, when the person takes the
// tab, and once the tab has had no agent action for DEBUGGER_IDLE_MS; the next
// action attaches again (about 50 ms).

/** Agent actions running on a tab: an idle detach never lands in the middle of one. */
const inUse = new Map<number, number>();
const idleTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** Detach now. Safe on a tab that is not attached; keeps a "Cancel" the person pressed. */
export async function detachDebugger(tabId: number): Promise<void> {
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
  attachedTabs.delete(tabId);
  untrackTab(tabId);
  await new Promise<void>((resolve) => {
    // Not attached, or the tab is gone: nothing to let go of.
    chrome.debugger.detach({ tabId }, () => { void chrome.runtime.lastError; resolve(); });
  });
}

/** An agent action starts on this tab. */
export function holdDebugger(tabId: number): void {
  inUse.set(tabId, (inUse.get(tabId) ?? 0) + 1);
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
}

/** An agent action on this tab ended: start its idle countdown. */
export function releaseDebugger(tabId: number): void {
  const left = (inUse.get(tabId) ?? 1) - 1;
  if (left > 0) inUse.set(tabId, left);
  else inUse.delete(tabId);
  scheduleIdleDetach(tabId);
}

function scheduleIdleDetach(tabId: number): void {
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
  if (!attachedTabs.has(tabId) || inUse.has(tabId)) return;
  idleTimers.set(tabId, setTimeout(() => {
    idleTimers.delete(tabId);
    if (!inUse.has(tabId)) void detachDebugger(tabId);
  }, LIMITS.DEBUGGER_IDLE_MS));
}

/** The user handed control back; they may now be re-attached. */
export function clearUserDetached(): void {
  userDetachedTabs.clear();
}

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!source.tabId) return;
  attachedTabs.delete(source.tabId);
  untrackTab(source.tabId);
  devlogDetached(source.tabId);
  if (reason === 'canceled_by_user') userDetachedTabs.add(source.tabId);
});

export function cdp<T = unknown>(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(result as T);
    });
  });
}

/**
 * Send trusted input without waiting on its acknowledgement for long.
 *
 * Chrome acks an input event only after the next rendered frame, and a
 * background tab (where agent sessions normally live, so the user keeps their
 * focus) renders no frames: each ack took ~5 s in the E2E run. The event itself
 * is delivered immediately and in order. A fast failure — e.g. the debugger was
 * detached — still surfaces, because it arrives inside the bound.
 */
const INPUT_ACK_MS = 150;

export async function sendInput(tabId: number, method: string, params: Record<string, unknown>): Promise<void> {
  const sent = cdp(tabId, method, params);
  sent.catch(() => {});
  await Promise.race([sent, sleep(INPUT_ACK_MS)]);
}

/** Whether input must go through the page: Chrome drops trusted CDP input to a background tab. */
export async function inputViaPage(ctx: ActionContext, hidden: boolean | undefined): Promise<boolean> {
  if (hidden) return true;
  const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
  return !tab?.active;
}

interface ClickOutcome {
  via: 'trusted' | 'dom';
  /** Control state right after an in-page click (synchronous, so already final). */
  state?: Record<string, unknown>;
}

/** The cursor label is short by design: it is read at a glance, not studied. */
const LABEL_MAX = 24;

/**
 * What the person watching sees beside the cursor: the verb and the resolved
 * target's accessible name. A sensitive target is named by its verb only —
 * "type" — so nothing about the field is spelled out on screen. Never a value.
 */
export function cursorLabel(verb: string, name: string | undefined, sensitive: string | null | undefined): string {
  const clean = (name ?? '').replace(/\s+/g, ' ').trim();
  if (sensitive || !clean) return verb;
  const text = `${verb} · ${clean}`;
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text;
}

/** Draw the cursor for an action that never carries trusted input. Never awaited, never fatal. */
export function drawCursor(ctx: ActionContext, args: Record<string, unknown>): void {
  engine(ctx.tabId, 'cursor', args, 1500).catch(() => {});
}

/** Click a resolved target, choosing a path that works for its tab state. */
export async function clickResolved(ctx: ActionContext, resolved: ResolvedTarget, label = 'click'): Promise<ClickOutcome> {
  // A background tab renders no frames, and Chrome does not route trusted CDP
  // input to it. The demo proved this: the checkbox stayed unchecked and the
  // page's click log stayed empty, while the result honestly said no change
  // was observed. Dispatch the click inside the page at the exact resolved ref
  // instead. Trusted input is kept for visible tabs, where it has better
  // fidelity (and is what the E2E suite previously exercised by luck).
  if (!resolved.point || await inputViaPage(ctx, resolved.hidden)) {
    let result: { ok: boolean; method?: string; state?: Record<string, unknown> } | undefined;
    try {
      result = await engine<{ ok: boolean; method?: string; state?: Record<string, unknown> }>(ctx.tabId, 'click', { ref: resolved.ref });
    } catch (err) {
      // A link or submit can tear down the frame before executeScript replies.
      // The click was dispatched; observeAfter verifies what happened next.
      if (err instanceof Navigating) return { via: 'dom' };
      throw err;
    }
    if (!result || result.ok !== true) throw fromEngine(result as unknown as EngineFailure);
    return { via: 'dom', state: result.state };
  }
  await ensureDebuggerAttached(ctx.tabId);
  // Draw the synthetic cursor before the trusted click, so the person watching
  // sees the arrow arrive and the ripple land. It is purely visual: the click
  // still goes through CDP at the same point, and the OS pointer never moves.
  // A click is a click, not typing: it is always the arrow, never a caret.
  if (!resolved.hidden) {
    const before = await engine<{ mutations?: number }>(ctx.tabId, 'cursor', { phase: 'move', point: resolved.point, marker: 'arrow' }, 1500).catch(() => null);
    // The glide takes up to 240 ms; take the change baseline afterwards so a
    // page that changed during it is not credited to the click.
    if (before && typeof before.mutations === 'number') resolved.mutations = before.mutations;
  }
  await mouseClick(ctx.tabId, resolved.point);
  if (!resolved.hidden) {
    engine(ctx.tabId, 'cursor', { phase: 'click', point: resolved.point, label, marker: 'arrow' }, 1500).catch(() => {});
  }
  return { via: 'trusted' };
}

async function mouseClick(tabId: number, point: { x: number; y: number }): Promise<void> {
  // Send all three events in one go. They are ordered on the debugger channel
  // and delivery is immediate; awaiting each acknowledgement separately meant
  // every event could pay the full frame-ack bound (150 ms) in a slow tab.
  const events: Array<Record<string, unknown>> = [
    { type: 'mouseMoved', x: point.x, y: point.y },
    { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 },
    { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 },
  ];
  const sent = Promise.all(events.map((event) => cdp(tabId, 'Input.dispatchMouseEvent', event)));
  // Keep the fast-failure path: a detached debugger rejects inside the bound.
  sent.catch(() => {});
  await Promise.race([sent, sleep(INPUT_ACK_MS)]);
}

export const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  Space: { code: 'Space', keyCode: 32, text: ' ' },
};

export const MODIFIER_BITS: Record<string, number> = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
