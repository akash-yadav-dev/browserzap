/**
 * The debugger session of a tab (D-35): attach and set up, hold and release, the idle detach, the person's own Cancel,
 * the one Network domain and the one `cdp` command. Trusted input (clicks, keys, typing) is in input.ts and sends
 * through `cdp`; nothing here presses anything.
 */

import { LIMITS } from '../types/limits';
import { ActionFailure } from './results';
import { withTimeout } from './polling';
import { trackTab, untrackTab } from './network';
import { consoleDetached, devlogDetached, startDevlog } from './devlog';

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
  resetNetworkDomain(tabId);
  clearTimeout(idleTimers.get(tabId));
  idleTimers.delete(tabId);
  inUse.delete(tabId);
}

function resetNetworkDomain(tabId: number): void {
  networkOn.delete(tabId);
  bodiesOn.delete(tabId);
  networkEnabling.delete(tabId);
  untrackTab(tabId);
}

/**
 * Modules that keep per-tab debugger state and cannot be imported here (they import this file): told when BrowserZap
 * lets a tab go itself. Chrome fires no onDetach for our own detach, so without this a dialog record outlives it.
 */
const releaseHooks: Array<(tabId: number) => void> = [];
export function onTabReleased(hook: (tabId: number) => void): void {
  releaseHooks.push(hook);
}

/**
 * What a module that keeps per-tab state about the debugger (page emulation) does when the session ends. It registers
 * itself here, so this file imports none of them. `detached`: the debugger went away (an idle or planned detach, or
 * Chrome ending the session) and Chrome cleared what the debugger had set. `forgotten`: the agent's control of the tab
 * ended for good.
 */
interface SessionCleanup {
  detached(tabId: number): void;
  forgotten(tabId: number): void;
}
const sessionCleanups: SessionCleanup[] = [];
export function onSessionCleanup(cleanup: SessionCleanup): void {
  sessionCleanups.push(cleanup);
}

export function markDetached(tabId: number): void {
  clearSession(tabId, { forgetCancel: true });
  bodiesWanted.delete(tabId);
  devlogDetached(tabId);
  for (const cleanup of sessionCleanups) cleanup.forgotten(tabId);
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
  // Chrome turns the console domains off with the session: capture goes on again at the next attach.
  consoleDetached(tabId);
  for (const cleanup of sessionCleanups) cleanup.detached(tabId);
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

/** Whether this worker holds a debugger session on the tab. */
export function isAttached(tabId: number): boolean {
  return attachedTabs.has(tabId);
}

/** The tab closed: forget its session, its Cancel and the bodies it asked for (input.ts calls this from its own tab-closed listener). */
export function forgetClosedTab(tabId: number): void {
  clearSession(tabId, { forgetCancel: true });
  bodiesWanted.delete(tabId);
}

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!source.tabId) return;
  // A cancel within moments of our own attach is Chrome's bar quirk, not the person (E-12): the next action attaches again.
  const sinceAttach = Date.now() - (attachedAt.get(source.tabId) ?? 0);
  clearSession(source.tabId);
  devlogDetached(source.tabId);
  // Chrome clears its emulation overrides with the debugger: the record must go too.
  for (const cleanup of sessionCleanups) cleanup.detached(source.tabId);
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
    // Chrome can drop a session before onDetach arrives. Retain the action
    // hold, but never carry the old request baseline into a new session.
    resetNetworkDomain(tabId);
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
