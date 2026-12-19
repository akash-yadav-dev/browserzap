/**
 * Trusted input through chrome.debugger, and the in-page fallback for tabs
 * Chrome renders no frames for.
 */

import { onCdpEvent } from './cdp-events';
import type { ResolvedTarget } from '../types/engine';
import { type ActionContext, mark, timed } from './context';
import { ActionFailure, fromEngine } from './results';
import { poll, withTimeout } from './polling';
import { BOOKKEEPING_TIMEOUT_MS, Navigating, engine } from './engine-client';
import { trackTab, untrackTab } from './network';
import { consoleDetached, devlogDetached, startDevlog } from './devlog';
import { emulationDetached, emulationForgotten } from './emulation';
import type { EngineFailure } from '../types/engine';
import { LIMITS } from '../types/limits';
import { MODIFIER_BITS, printableSpec } from '../input/key-spec';

const attachedTabs = new Set<number>();
/** Tabs where the user pressed "Cancel" on Chrome's debugging bar. Never re-attach silently. */
const userDetachedTabs = new Set<number>();
/**
 * The same tabs in chrome.storage.session, which outlives a service-worker restart (Chrome stops an idle worker and
 * starts a new one on the next event): a person's Cancel must not be forgotten because the worker was restarted
 * (SEC-H10). Browser-session memory only; it clears when the browser closes. The first attach waits for the read.
 */
const USER_DETACHED_KEY = 'bz_user_detached';
let userDetachedLoaded: Promise<void> | null = null;
let userDetachedWrites: Promise<void> = Promise.resolve();

function loadUserDetached(): Promise<void> {
  userDetachedLoaded ??= (async () => {
    try {
      const stored = await chrome.storage?.session?.get(USER_DETACHED_KEY);
      const ids: unknown = stored?.[USER_DETACHED_KEY];
      if (Array.isArray(ids)) for (const id of ids) if (Number.isInteger(id)) userDetachedTabs.add(id as number);
    } catch { /* no session storage: memory only */ }
  })();
  return userDetachedLoaded;
}

// Read as soon as this worker starts, so the list is almost always in memory before the first action asks.
void loadUserDetached();

/** Remember a tab the person detached, or forget one; written to the browser session at once. */
function setUserDetached(tabId: number, on: boolean): void {
  if (userDetachedTabs.has(tabId) === on) return;
  if (on) userDetachedTabs.add(tabId);
  else userDetachedTabs.delete(tabId);
  saveUserDetached();
}

function saveUserDetached(): void {
  // Written in order, and read after the stored list was merged in, so a change made before the first read finished
  // never leaves the older list behind.
  userDetachedWrites = userDetachedWrites.then(async () => {
    await loadUserDetached();
    await chrome.storage?.session?.set({ [USER_DETACHED_KEY]: [...userDetachedTabs] });
  }).catch(() => {});
}
/** When BrowserZap last attached to each tab: a "canceled" detach right after it is Chrome's, not the person's. */
const attachedAt = new Map<number, number>();
/**
 * The attach-and-set-up work already running for a tab. Two actions that attach at
 * the same moment share it, so a domain is never enabled twice with different
 * parameters (the second `Network.enable` would replace the first one's buffers).
 */
const attaching = new Map<number, Promise<void>>();
/** Tabs whose Network domain this worker turned on, with the buffers below. Cleared with the session. */
const networkOn = new Set<number>();
/** The `Network.enable` in flight for a tab, so two callers share one command. */
const networkEnabling = new Map<number, Promise<void>>();

/**
 * The one `Network.enable` in this extension. The response buffer is what
 * `page_request` and `page_har` read a body back from, so every module that needs
 * the domain asks for it here (`ensureNetworkDomain`) instead of sending its own
 * `Network.enable` — a second call with no buffers would leave capture on but drop
 * the bodies another module depends on.
 */
export const NETWORK_ENABLE_PARAMS = {
  maxTotalBufferSize: 5_000_000,
  maxResourceBufferSize: 1_000_000,
  /** Post data is never read: it can be a password or a card number. */
  maxPostDataSize: 0,
} as const;
/**
 * The Network domain until an agent first asks for a body (perf wave 1, A11 / audit F6): events only, no response
 * bodies kept in the renderer. Settle, diagnosis, page_network and page_stream need only the events.
 */
export const NETWORK_LIGHT_PARAMS = {
  maxTotalBufferSize: 0,
  maxResourceBufferSize: 0,
  maxPostDataSize: 0,
} as const;
/**
 * Tabs where page_request or page_har asked for bodies: their Network domain keeps the buffers above from then on,
 * also after an idle detach and re-attach. Forgotten when the agent's control of the tab ends (markDetached) or the
 * tab closes. Bodies of requests made before the first ask are not kept (the trade-off this buys).
 */
const bodiesWanted = new Set<number>();
/** Tabs whose Network domain currently keeps bodies. */
const bodiesOn = new Set<number>();
/**
 * Chrome can end a fresh debugger session with reason `canceled_by_user` while its "started debugging" bar from
 * an earlier session is still going away (backlog E-12: a new session's first navigate failed, then every call said
 * "You stopped BrowserZap"). Nobody presses Cancel within this long of the bar appearing.
 */
const CANCEL_GRACE_MS = 2000;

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

/** Bound on each debugger setup command after attaching. */
const SETUP_COMMAND_MS = 3000;

/**
 * A best-effort debugger command on an action's path, bounded like the setup commands below: a busy renderer or a
 * frame in the middle of a navigation must not hold the call until the bridge gives up after 45 s (ADR-007). Rejects
 * when the bound passes; Chrome still runs the command later, in order with the commands sent after it.
 */
export function setupBound<T>(work: Promise<T>, ms = SETUP_COMMAND_MS): Promise<T> {
  work.catch(() => {});
  return withTimeout(work, ms, () => new Error('debugger command timed out'));
}

export async function ensureDebuggerAttached(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) return;
  const running = attaching.get(tabId);
  if (running) return running;
  // Removed only by this attach itself: clearSession (a detach arriving mid-attach) must not make the next caller start
  // a second attach beside the one still in flight (BUG-H3).
  const work = attachAndSetUp(tabId).finally(() => { if (attaching.get(tabId) === work) attaching.delete(tabId); });
  attaching.set(tabId, work);
  return work;
}

/**
 * Attach, then switch on the domains the action layer relies on. Idempotent by
 * construction: it is only reached when the tab is not in `attachedTabs`, and only
 * one of these runs per tab at a time (`attaching`).
 */
async function attachAndSetUp(tabId: number): Promise<void> {
  // After a service-worker restart the list comes from the browser session: wait for it before judging the tab.
  await loadUserDetached();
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
          attachedAt.set(tabId, Date.now());
          resolve();
        });
        return;
      }
      attachedTabs.add(tabId);
      attachedAt.set(tabId, Date.now());
      resolve();
    });
  });
  // Trusted input only reaches the focused document. Focus emulation gives a
  // background tab an active-looking document without bringing it to the front
  // (F-3), so clicks, keys and typing work while the person keeps their view.
  // Best effort: older Chrome builds may not support it, and the in-page
  // fallback still works.
  // Each setup command is bounded: a renderer that is busy (Medium creating a
  // draft on the first keystroke) must not hold the whole action until the
  // bridge gives up after 45 s. All three are best effort.
  const setup = <T>(p: Promise<T>) => withTimeout(p, SETUP_COMMAND_MS, () => new Error('debugger setup timed out'));
  // The three are independent, so they go out together (perf wave 1, A11 / audit F14): one wait instead of three.
  // Watch the page's own requests so a slow step can say what it waited for (network.ts). Response bodies are kept
  // only once page_request or page_har asked for them (ensureBodyCapture); post data is never read. Best effort:
  // without it, diagnosis just says less. page_console's own domains (Log, Runtime) wait for its first call.
  trackTab(tabId);
  await Promise.all([
    setup(cdp(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true })).catch(() => {}),
    setup(enableNetworkDomain(tabId)).catch(() => untrackTab(tabId)),
    setup(startDevlog(tabId, (method) => cdp(tabId, method))).catch(() => {}),
  ]);
  // A tab attached outside a held action (one it switched to mid-call) still gets let go of.
  scheduleIdleDetach(tabId);
}

/**
 * Turn the Network domain on for this tab with the buffers above, once per
 * session. Every other module's `Network.enable` goes through here: a second
 * enable with different parameters is what would reset the response buffer
 * `page_request` and `page_har` rely on.
 */
async function enableNetworkDomain(tabId: number): Promise<void> {
  if (networkOn.has(tabId)) return;
  const running = networkEnabling.get(tabId);
  if (running) return running;
  const withBodies = bodiesWanted.has(tabId);
  const work = (async () => {
    await cdp(tabId, 'Network.enable', withBodies ? NETWORK_ENABLE_PARAMS : NETWORK_LIGHT_PARAMS);
    networkOn.add(tabId);
    if (withBodies) bodiesOn.add(tabId);
  })();
  networkEnabling.set(tabId, work);
  try {
    await work;
  } finally {
    networkEnabling.delete(tabId);
  }
}

/**
 * page_request / page_har: keep response bodies on this tab from now on (A11). Returns true when this call turned it
 * on, so the caller can say that bodies of earlier requests were not kept. One `Network.enable` with the buffers; the
 * event stream and the request records carry on.
 */
export async function ensureBodyCapture(tabId: number): Promise<boolean> {
  await ensureNetworkDomain(tabId);
  bodiesWanted.add(tabId);
  if (bodiesOn.has(tabId)) return false;
  await setupBound(cdp(tabId, 'Network.enable', NETWORK_ENABLE_PARAMS));
  bodiesOn.add(tabId);
  return true;
}

/**
 * Make sure this tab's Network domain is on, for a module that needs it but does
 * not own the attachment (`page_storage` reading cookies). Idempotent, and it
 * never sends `Network.enable` twice, so it cannot clear the capture buffers.
 */
export async function ensureNetworkDomain(tabId: number): Promise<void> {
  await ensureDebuggerAttached(tabId);
  await setupBound(enableNetworkDomain(tabId));
}

/**
 * Everything this worker remembers about one tab's debugger session. The
 * person's own "Cancel" is the one thing that outlives it (`forgetCancel`).
 */
function clearSession(tabId: number, { forgetCancel = false }: { forgetCancel?: boolean } = {}): void {
  attachedTabs.delete(tabId);
  if (forgetCancel) setUserDetached(tabId, false);
  attachedAt.delete(tabId);
  // `attaching` is left alone: an attach in flight removes its own entry when it ends (ensureDebuggerAttached).
  networkOn.delete(tabId);
  bodiesOn.delete(tabId);
  networkEnabling.delete(tabId);
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
  inUse.delete(tabId);
}

/**
 * Modules that keep per-tab debugger state and cannot be imported here (they import this file): told when BrowserZap
 * lets a tab go itself. Chrome fires no onDetach for our own detach, so without this a dialog record outlives it.
 */
const releaseHooks: Array<(tabId: number) => void> = [];
export function onTabReleased(hook: (tabId: number) => void): void {
  releaseHooks.push(hook);
}

export function markDetached(tabId: number): void {
  clearSession(tabId, { forgetCancel: true });
  bodiesWanted.delete(tabId);
  untrackTab(tabId);
  devlogDetached(tabId);
  emulationForgotten(tabId);
  for (const hook of releaseHooks) {
    try { hook(tabId); } catch { /* one module's clean-up never stops the others */ }
  }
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
  clearSession(tabId);
  untrackTab(tabId);
  // Chrome turns the console domains off with the session: capture goes on again at the next attach.
  consoleDetached(tabId);
  emulationDetached(tabId);
  // Chrome sends no onDetach for this detach either: Page is off in Chrome, so the modules that switched it on must
  // forget that, or the next attach (after an idle detach) would skip Page.enable and miss dialogs and load events.
  for (const hook of releaseHooks) {
    try { hook(tabId); } catch { /* one module's clean-up never stops the others */ }
  }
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
  if (userDetachedTabs.size === 0) return;
  userDetachedTabs.clear();
  saveUserDetached();
}

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!source.tabId) return;
  // A cancel within moments of our own attach is Chrome's bar quirk, not the person (E-12): the next action attaches again.
  const sinceAttach = Date.now() - (attachedAt.get(source.tabId) ?? 0);
  clearSession(source.tabId);
  untrackTab(source.tabId);
  devlogDetached(source.tabId);
  // Chrome clears its emulation overrides with the debugger: the record must go too.
  emulationDetached(source.tabId);
  if (reason === 'canceled_by_user' && sinceAttach >= CANCEL_GRACE_MS) setUserDetached(source.tabId, true);
});

/**
 * One debugger command. If Chrome dropped the session on its own ("Debugger is not attached", E-12), attach again
 * once and resend; a tab the person took back stays theirs (ensureDebuggerAttached refuses).
 */
export async function cdp<T = unknown>(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<T> {
  try {
    return await cdpOnce<T>(tabId, method, params);
  } catch (err) {
    if (!(err instanceof Error) || !/Debugger is not attached/i.test(err.message)) throw err;
    attachedTabs.delete(tabId);
    await ensureDebuggerAttached(tabId);
    return cdpOnce<T>(tabId, method, params);
  }
}

function cdpOnce<T>(tabId: number, method: string, params: Record<string, unknown>): Promise<T> {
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

// ─── Keep a hidden canvas editor drawing (backlog E-20) ─────────────────────
//
// Chrome stops drawing a tab nobody is looking at. Google Docs handles typing and clicks as it draws, so in a hidden
// tab a click took 43 s. Asking Chrome for a tiny screencast keeps the tab drawing, the way DevTools does when it
// shows a page; the frames (64 px, lowest quality) are acknowledged and dropped, never stored or sent anywhere. Only
// while the agent works in a canvas editor in a hidden tab, and stopped KEEP_RENDERING_MS after its last action.

const KEEP_RENDERING_MS = 10_000;
const rendering = new Map<number, ReturnType<typeof setTimeout>>();

onCdpEvent(['Page.screencastFrame'], (source, method, params) => {
  if (method !== 'Page.screencastFrame' || source.tabId === undefined || !rendering.has(source.tabId)) return;
  const sessionId = (params as { sessionId?: number } | undefined)?.sessionId;
  if (sessionId !== undefined) cdp(source.tabId, 'Page.screencastFrameAck', { sessionId }).catch(() => {});
});

/**
 * `own` is the timer that fired. A start that failed or timed out forgets its tab (so the next call can try again) but
 * its stop timer keeps running, as it must when the start still lands later; that old timer must not stop, or take the
 * entry of, a newer start on the same tab.
 */
function stopRendering(tabId: number, own?: ReturnType<typeof setTimeout>): void {
  const timer = rendering.get(tabId);
  if (own !== undefined && timer !== undefined && timer !== own) return;
  if (timer) clearTimeout(timer);
  rendering.delete(tabId);
  // Only while the session is still ours: `cdp` attaches again when Chrome says
  // "Debugger is not attached", and re-attaching just to stop a screencast would
  // put Chrome's "started debugging" bar back on a tab nobody is acting on.
  if (!attachedTabs.has(tabId)) return;
  cdp(tabId, 'Page.stopScreencast', {}).catch(() => {});
}

/** Keep `tabId` drawing for the next KEEP_RENDERING_MS (extended by each call). The debugger must be attached. */
export async function keepRendering(tabId: number): Promise<void> {
  const running = rendering.get(tabId);
  if (running) clearTimeout(running);
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => stopRendering(tabId, timer), KEEP_RENDERING_MS);
  rendering.set(tabId, timer);
  if (running) return;
  // Bounded: a hidden tab mid-navigation must not hold the screenshot until the bridge's deadline. On a timeout the
  // capture goes ahead (it brings the tab forward if no frame is drawn); the stop timer above still runs.
  await setupBound(cdp(tabId, 'Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 64, maxHeight: 64, everyNthFrame: 2 })).catch(() => {
    rendering.delete(tabId);
  });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  const timer = rendering.get(tabId);
  if (timer) clearTimeout(timer);
  rendering.delete(tabId);
  // The tab is gone: nothing that is keyed by it may outlive it here. The service
  // worker calls markDetached on the same event; this keeps the sets correct even
  // when a tab closes while another path (a panel, a profile probe) is mid-call.
  clearSession(tabId, { forgetCancel: true });
  bodiesWanted.delete(tabId);
});

/**
 * Wait for `work` at most `ms`, and stop the timer the moment `work` settles: a
 * `Promise.race` with `sleep()` leaves its timeout behind, and the keystroke path
 * would keep one for up to 30 s per call. Failures are the caller's to observe
 * through `work`; the bound itself never rejects.
 */
async function bounded<T>(work: Promise<T>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  try {
    await Promise.race([work.then(() => undefined, () => undefined), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function sendInput(tabId: number, method: string, params: Record<string, unknown>): Promise<void> {
  const sent = cdp(tabId, method, params);
  sent.catch(() => {});
  await bounded(sent, INPUT_ACK_MS);
}

/** How a click is pressed (perf wave 1, A10; shared contract): button, single or double, held modifiers. */
export interface ClickVariant {
  button: 'left' | 'right' | 'middle';
  clickCount: 1 | 2;
  /** CDP modifier bits (Alt 1, Control 2, Meta 4, Shift 8). */
  modifiers: number;
}

export const PLAIN_CLICK: ClickVariant = { button: 'left', clickCount: 1, modifiers: 0 };

const MODIFIER_NAMES: Record<string, number> = { Alt: MODIFIER_BITS.alt, Control: MODIFIER_BITS.ctrl, Meta: MODIFIER_BITS.meta, Shift: MODIFIER_BITS.shift };

/** Read `button`, `clickCount` and `modifiers` from a call; INVALID_ARGUMENT for anything outside the contract. */
export function clickVariantOf(params: Record<string, unknown>): ClickVariant {
  const button = params.button ?? 'left';
  if (button !== 'left' && button !== 'right' && button !== 'middle') {
    throw new ActionFailure('INVALID_ARGUMENT', 'button must be "left", "right" or "middle".');
  }
  const clickCount = params.clickCount ?? 1;
  if (clickCount !== 1 && clickCount !== 2) throw new ActionFailure('INVALID_ARGUMENT', 'clickCount must be 1 or 2.');
  let modifiers = 0;
  if (params.modifiers !== undefined) {
    if (!Array.isArray(params.modifiers)) throw new ActionFailure('INVALID_ARGUMENT', 'modifiers must be a list of "Alt", "Control", "Meta", "Shift".');
    for (const name of params.modifiers) {
      const bit = typeof name === 'string' && Object.hasOwn(MODIFIER_NAMES, name) ? MODIFIER_NAMES[name] : undefined;
      if (bit === undefined) throw new ActionFailure('INVALID_ARGUMENT', `Unknown modifier ${JSON.stringify(name)}: use "Alt", "Control", "Meta" or "Shift".`);
      modifiers |= bit;
    }
  }
  return { button, clickCount, modifiers };
}

function isPlain(variant: ClickVariant): boolean {
  return variant.button === 'left' && variant.clickCount === 1 && variant.modifiers === 0;
}

/** The in-page fallback can only press a plain left click; it never fakes the others. */
function refuseVariantInPage(variant: ClickVariant): void {
  if (isPlain(variant)) return;
  throw new ActionFailure('TARGET_NOT_INTERACTABLE',
    'A right, middle, double or modified click needs Chrome\'s trusted input, which is not available on this tab; nothing was clicked.', {
      nextAction: 'Bring the tab to the front or allow BrowserZap to control it, then retry; or use a plain click.',
    });
}

interface ClickOutcome {
  via: 'trusted' | 'dom';
  /** The hit guard had not seen the press yet when the click returned: the concluding read asks it again (R1-05). */
  guardPending?: boolean;
  /** The id the hit guard was armed under, for the concluding read (V3-1). */
  guardId?: number;
  /**
   * The press was sent, but the armed hit guard never saw it reach the target (V3-1): the guard expired, was replaced,
   * or its answer was lost without a navigation. The caller reports the click as done only with other evidence.
   */
  pressUnseen?: boolean;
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

/** Click inside the page at the exact resolved ref: the debugger cannot attach. */
async function clickInPage(ctx: ActionContext, resolved: ResolvedTarget): Promise<ClickOutcome> {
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

/**
 * Click a resolved target. Trusted CDP input is the default even in a
 * background tab: focus emulation (ensureDebuggerAttached) makes the tab's
 * document active-looking without bringing it forward (F-3). Only when Chrome
 * refuses the debugger does the click go through the page (D-14), and the
 * result says `input: "dom"`.
 */
export async function clickResolved(
  ctx: ActionContext,
  resolved: ResolvedTarget,
  label = 'click',
  /** Re-check the element at dispatch time (A7). Off for a click at an offset inside the element (E-15). */
  recheck = true,
  /** Remember the visible controls before the click, for the change report (A9). */
  remember = false,
  variant: ClickVariant = PLAIN_CLICK,
): Promise<ClickOutcome> {
  if (!resolved.point) {
    refuseVariantInPage(variant);
    return timed(ctx, 'act', clickInPage(ctx, resolved));
  }
  try {
    await timed(ctx, 'attach', ensureDebuggerAttached(ctx.tabId));
  } catch (err) {
    if (err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED') {
      refuseVariantInPage(variant);
      return timed(ctx, 'act', clickInPage(ctx, resolved));
    }
    throw err;
  }
  const glideStarted = Date.now();
  // Draw the synthetic cursor before the trusted click, so the person watching
  // sees the arrow arrive and the ripple land. It is purely visual: the click
  // still goes through CDP at the same point, and the OS pointer never moves.
  // A click is a click, not typing: it is always the arrow, never a caret.
  // One call (perf wave 1, A6 + A7): it moves Stop and the approval card out of the click's way, starts the glide,
  // answers within ~80 ms (the press and ripple land where the glide ends), and measures the element again. Also in a
  // hidden tab, so the step-aside always happens before the click. The change baseline is taken when it answers, so
  // a page that changed during the glide's start is not credited to the click.
  // The check also arms the in-page hit guard (`guard`): a press that would land on anything but the target is
  // cancelled there, so a layout shift between this check and the press can never click a neighbour (R1-05).
  // Each attempt arms its guard under its own id (V3-1), so a late aim or disarm of a refused attempt cannot touch it.
  const guardId = recheck ? nextGuardId() : undefined;
  const aimed = await engine<{ mutations?: number; check?: HitCheck | EngineFailure | null }>(ctx.tabId, 'aimAndCheck', {
    point: resolved.point, label, marker: 'arrow', ref: recheck ? resolved.ref : undefined, remember, guard: recheck,
    ...(guardId !== undefined ? { guardId } : {}),
  }, AIM_TIMEOUT_MS).catch(() => null);
  mark(ctx, 'glide', Date.now() - glideStarted);
  // No answer: Stop and the approval card may not have stepped aside and the target was not checked, so the press is
  // not sent blind (R1-06). Nothing was clicked; the caller may look the target up again within its budget. The aim
  // may still run late in the page and arm the guard, so it is disarmed (R2-01).
  if (!aimed) {
    if (guardId !== undefined) disarmGuard(ctx, guardId);
    throw new NotClicked('TIMEOUT', `The page did not answer before the click, so ${resolved.role} "${resolved.name}" was not clicked.`, {
      nextAction: 'The page is busy. Retry the click, or check the page with page_inspect first.',
    });
  }
  if (typeof aimed.mutations === 'number') resolved.mutations = aimed.mutations;
  if (aimed.check) {
    try {
      resolved.point = await stablePoint(ctx, resolved, aimed.check, guardId);
    } catch (err) {
      // Refused (covered, kept moving, cancelled): no press is sent, so no guard may stay armed to catch the
      // person's own click at that point (R2-01).
      if (guardId !== undefined) disarmGuard(ctx, guardId);
      throw err;
    }
  }
  await timed(ctx, 'act', mouseClick(ctx.tabId, resolved.point, variant));
  if (!aimed.check || guardId === undefined) return { via: 'trusted' };
  return { via: 'trusted', guardId, ...await readGuard(ctx, guardId, resolved) };
}

/**
 * Where the press landed, from this attempt's guard (V3-1, strict): `hit` is confirmed; `blocked` refuses the click
 * (nothing was clicked); `waiting`, or no answer without a navigation (a busy page), is asked again by the concluding
 * read; `none` means the guard never saw the press, which is not reported as a click without other evidence. A
 * navigation that tore the page down while being asked means the press reached something real.
 */
async function readGuard(
  ctx: ActionContext, guardId: number, resolved: ResolvedTarget,
): Promise<Pick<ClickOutcome, 'guardPending' | 'pressUnseen'>> {
  let outcome: string | undefined;
  try {
    outcome = (await engine<{ outcome?: string }>(ctx.tabId, 'hitGuard', { guardId }, BOOKKEEPING_TIMEOUT_MS)).outcome;
  } catch (err) {
    if (err instanceof Navigating) return {};
    return { guardPending: true };
  }
  if (outcome === 'blocked') throw movedAtClick(resolved);
  if (outcome === 'hit') return {};
  if (outcome === 'waiting') return { guardPending: true };
  return { pressUnseen: true };
}

/** Guard ids only grow, also across a service-worker restart (time-based start), so the page can drop a late, older one. */
let lastGuardId = 0;
function nextGuardId(): number {
  lastGuardId = Math.max(lastGuardId + 1, Date.now() * 1000);
  return lastGuardId;
}

/**
 * Disarm this attempt's hit guard after a click was refused before its press (R2-01). Not awaited. It names the
 * attempt's guard id (V3-1), so if it arrives after a retry has armed a newer guard, it does nothing to that guard.
 * The guard's own GUARD_MS bound still ends it if this call never arrives.
 */
function disarmGuard(ctx: ActionContext, guardId: number): void {
  engine(ctx.tabId, 'hitGuard', { disarm: true, guardId }, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/** How long the aim and dispatch-time check may take before the click is refused (main's cursor bound). */
const AIM_TIMEOUT_MS = 1500;

/** The hit guard cancelled the press: something else was under the point at that moment, and nothing was clicked. */
export function movedAtClick(resolved: { role: string; name: string }): NotClicked {
  return new NotClicked('TARGET_NOT_INTERACTABLE',
    `${resolved.role} "${resolved.name}" moved at the moment of the click; the press was cancelled, so nothing was clicked.`, {
      nextAction: 'Retry the click; the target is looked up again where it is now.',
    });
}

interface HitCheck {
  ok: true;
  point: { x: number; y: number };
  moved: boolean;
  mutations: number;
}

/** A click refused at dispatch time: nothing was sent to the page, so finding the target again is safe. */
export class NotClicked extends ActionFailure {}

/** How long a target that is still moving at dispatch time is sampled for a resting position. */
export const STABLE_BUDGET_MS = 500;

/**
 * The click point to use, from the dispatch-time check: the resolved point when the element has not moved; when it
 * has (an animation, a layout shift), the point once two samples 40 ms apart agree. A covered, hidden or replaced
 * element, or one still moving after STABLE_BUDGET_MS, is refused with `NotClicked`: the "no wrong click" rule
 * (perf wave 1, A7; the playwright-gap audit §1.3.5).
 */
async function stablePoint(
  ctx: ActionContext, resolved: ResolvedTarget, first: HitCheck | EngineFailure, guardId?: number,
): Promise<{ x: number; y: number }> {
  const refuse = (failure: EngineFailure): never => {
    const err = fromEngine(failure);
    throw new NotClicked(err.code, err.message, err.extra);
  };
  if (!first.ok) return refuse(first);
  if (!first.moved) return first.point;
  let latest = first.point;
  const outcome = await poll<{ x: number; y: number }>({ budgetMs: STABLE_BUDGET_MS, intervalMs: 40, signal: ctx.signal }, async () => {
    let again: HitCheck | EngineFailure;
    try {
      // `guard: true` re-arms the hit guard at the point this sample measured, so the guard always sits where the
      // press will be sent (the last sample's point), not at the aim-time point (R2-01).
      again = await engine<HitCheck | EngineFailure>(ctx.tabId, 'hitCheck', {
        ref: resolved.ref, point: latest, guard: true, ...(guardId !== undefined ? { guardId } : {}),
      }, BOOKKEEPING_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof ActionFailure && err.code === 'CANCELLED') throw err;
      // The page went away or stopped answering while the target moved: do not click blind.
      again = { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: `${resolved.role} "${resolved.name}" could not be checked before the click.` } as EngineFailure;
    }
    if (!again.ok) return refuse(again);
    latest = again.point;
    return { done: !again.moved, value: again.point };
  });
  if (!outcome.done) {
    refuse({
      ok: false,
      code: 'TARGET_NOT_INTERACTABLE',
      message: `${resolved.role} "${resolved.name}" kept moving, so it was not clicked.`,
    } as EngineFailure);
  }
  return outcome.value ?? latest;
}

/**
 * Before a trusted press that has no aim of its own: Stop, the approval card's buttons and the hand-off prompt's Done
 * step out of the way of these points, so the press reaches the page and never one of them (Known traps). Awaited: the
 * press must not go out before the page has confirmed. Not answering is a refusal, never a blind press.
 */
export async function yieldAt(tabId: number, points: Array<{ x: number; y: number }>): Promise<void> {
  const done = await engine<{ ok?: boolean } | null>(tabId, 'cursor', { phase: 'yield', points }, AIM_TIMEOUT_MS);
  if (done?.ok !== true) {
    throw new ActionFailure('TIMEOUT', 'The page did not confirm that its own controls stepped aside, so nothing was pressed.', {
      nextAction: 'The page is busy. Retry, or check the page with page_inspect first.',
    });
  }
}

/** A trusted click at a viewport point (a caret in a rich editor, the button behind a file chooser). */
export async function trustedClickPoint(tabId: number, point: { x: number; y: number }): Promise<void> {
  await yieldAt(tabId, [point]);
  await mouseClick(tabId, point);
}

const BUTTON_BITS: Record<ClickVariant['button'], number> = { left: 1, right: 2, middle: 4 };

async function mouseClick(tabId: number, point: { x: number; y: number }, variant: ClickVariant = PLAIN_CLICK): Promise<void> {
  // Send all events in one go. They are ordered on the debugger channel
  // and delivery is immediate; awaiting each acknowledgement separately meant
  // every event could pay the full frame-ack bound (150 ms) in a slow tab.
  // A double click is two press/release pairs, the second with clickCount 2, as a person's double click arrives.
  const { button, modifiers } = variant;
  const events: Array<Record<string, unknown>> = [{ type: 'mouseMoved', x: point.x, y: point.y, modifiers }];
  for (let count = 1; count <= variant.clickCount; count++) {
    events.push(
      { type: 'mousePressed', x: point.x, y: point.y, button, buttons: BUTTON_BITS[button], clickCount: count, modifiers },
      { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: count, modifiers },
    );
  }
  const sent = Promise.all(events.map((event) => cdp(tabId, 'Input.dispatchMouseEvent', event)));
  // Keep the fast-failure path: a detached debugger rejects inside the bound.
  sent.catch(() => {});
  await bounded(sent, INPUT_ACK_MS);
}

/** Select the focused field's text (Ctrl+A): email/number inputs have no selection API. */
export async function selectAllTrusted(tabId: number): Promise<void> {
  const base = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: MODIFIER_BITS.ctrl };
  await Promise.all([
    sendInput(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }),
    sendInput(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base }),
  ]);
}

/** Delete the current selection with a trusted Backspace (clearing a field or block). */
export async function deleteSelectionTrusted(tabId: number): Promise<void> {
  const base = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 };
  await Promise.all([
    sendInput(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }),
    sendInput(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base }),
  ]);
}

/** Values up to this many characters type one key event at a time. */
export const TYPE_PER_CHAR_MAX = 2000;
/**
 * Bound on how long typing waits for its last acknowledgement: a base plus a
 * share per character, capped. Too short and the read-back runs while Chrome
 * is still typing on a busy machine, reporting a kept fill as failed.
 */
const TYPE_ACK_MS = 3000;
const TYPE_ACK_PER_CHAR_MS = 15;
const TYPE_ACK_MAX_MS = 30_000;

/**
 * Type into the focused field through Chrome's trusted input channel (F-1).
 *
 * Up to TYPE_PER_CHAR_MAX characters, each character is one keystroke: a
 * keyDown that carries the text, then a keyUp, with Shift for shifted
 * characters. Chrome turns that into keydown, keypress, beforeinput and input,
 * exactly as for a person typing. Editors that act on keypress (Medium) ignore
 * text that arrives without one, which is why a rawKeyDown followed by
 * Input.insertText was not enough (B-30). A character with no key on a US
 * layout (é, emoji, CJK) is inserted with Input.insertText, as an IME would.
 * Above the limit one Input.insertText carries the whole value. The value is
 * never logged or returned.
 */
export async function typeTrusted(tabId: number, text: string): Promise<void> {
  if (!text) return;
  const chars = Array.from(text);
  if (chars.length > TYPE_PER_CHAR_MAX) {
    await sendInput(tabId, 'Input.insertText', { text });
    return;
  }
  const pending: Array<Promise<unknown>> = [];
  for (const ch of chars) {
    // A tab or a newline inside a value is text, not a navigation key: sending
    // Tab would move focus and lose the rest of the value, and Enter could
    // submit a form without its approval. Insert it as-is.
    const geometry = ch === '\t' || ch === '\n' || ch === '\r' ? null : printableSpec(ch);
    if (!geometry || geometry.keyCode === 0) {
      pending.push(cdp(tabId, 'Input.insertText', { text: ch }));
      continue;
    }
    const keyEvent = {
      key: ch,
      code: geometry.code,
      windowsVirtualKeyCode: geometry.keyCode,
      nativeVirtualKeyCode: geometry.keyCode,
      modifiers: geometry.shift ? MODIFIER_BITS.shift : 0,
    };
    pending.push(cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', ...keyEvent, text: ch, unmodifiedText: ch }));
    pending.push(cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...keyEvent }));
  }
  // Commands are ordered on the debugger channel; the last acknowledgement
  // means the text is in. Bounded so a slow ack cannot hold the action.
  const all = Promise.all(pending);
  all.catch(() => {});
  await bounded(all, Math.min(TYPE_ACK_MAX_MS, TYPE_ACK_MS + chars.length * TYPE_ACK_PER_CHAR_MS));
}
