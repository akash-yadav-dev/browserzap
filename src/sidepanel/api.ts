/**
 * The side panel's link to the service worker: messages, the keepalive port
 * and the extension state as a Preact hook. No network, no licence logic
 * (lint INV-7): everything goes to the service worker, which talks to the
 * local bridge.
 */

import { useLayoutEffect, useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';

export interface PanelReply { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }

export function sendToBackground<T = unknown>(type: string, data?: Record<string, unknown>): Promise<T> {
  return chrome.runtime.sendMessage({ source: 'sidepanel', type, ...data });
}

export function panelRequest(op: string, args: Record<string, unknown> = {}): Promise<PanelReply> {
  return sendToBackground<PanelReply>('panel', { op, args });
}

/**
 * The tab this panel belongs to (panel-scope.ts opens it as sidepanel.html?tab=<id>).
 * Null when the page is opened some other way (tests open it as a tab): then
 * the panel shows every session and acts on the active tab, as before.
 */
export const PANEL_TAB: number | null = (() => {
  const raw = new URLSearchParams(location.search).get('tab');
  const id = raw === null ? NaN : Number(raw);
  return Number.isInteger(id) && id >= 0 ? id : null;
})();

/** The tab the panel acts on: its own, or the active one when it has none. */
export async function panelTab(): Promise<chrome.tabs.Tab | undefined> {
  if (PANEL_TAB !== null) return chrome.tabs.get(PANEL_TAB).catch(() => undefined);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Keep the background alive while the panel is open by cycling a port every
// 20s, so Chrome's inactivity timers on the port never tear it down.
const KEEPALIVE_REBUILD_MS = 20_000;
const KEEPALIVE_RECONNECT_MS = 1000;

function openKeepalivePort(): void {
  const port = chrome.runtime.connect({ name: 'sidepanel-keepalive' });
  // One reconnect per port. `onDisconnect` fires when the OTHER end drops the port (the worker stopped or restarted),
  // never for a `disconnect()` we call ourselves, so our own 20 s rebuild reconnects directly: before, it only closed
  // the port and the keepalive was gone after the first 20 s (BUG-H2). Whichever happens first reconnects, once.
  let finished = false;
  const rebuild = setTimeout(() => {
    if (finished) return;
    finished = true;
    try { port.disconnect(); } catch { /* already closed */ }
    openKeepalivePort();
  }, KEEPALIVE_REBUILD_MS);
  port.onDisconnect.addListener(() => {
    if (finished) return;
    finished = true;
    clearTimeout(rebuild);
    setTimeout(openKeepalivePort, KEEPALIVE_RECONNECT_MS);
  });
}

/**
 * Held while this tab's panel is open. When it drops and stays dropped, the
 * service worker hands the tab back to the person (service-worker.ts,
 * releaseTabToPerson). Reconnects after a service-worker restart.
 */
function openTabPort(): void {
  if (PANEL_TAB === null) return;
  const port = chrome.runtime.connect({ name: `sidepanel-tab:${PANEL_TAB}` });
  port.onDisconnect.addListener(() => { setTimeout(openTabPort, 250); });
}

/**
 * The ports a side panel holds while it is open: the keepalive and, for a panel that belongs to a tab, its tab port.
 * Called once by the side panel's entry (main.tsx), before the first paint. Settings imports this file for the extension
 * state but is not a panel: it must not open them, or the worker would count it as an open side panel (BUG-H2).
 */
let portsHeld = false;
export function holdPanelPorts(): void {
  if (portsHeld) return;
  portsHeld = true;
  openKeepalivePort();
  openTabPort();
}

let started = false;
let latest: ExtensionState | null = null;
const listeners = new Set<(s: ExtensionState) => void>();

function start(): void {
  if (started) return;
  started = true;
  chrome.runtime.onMessage.addListener((message, sender) => {
    // Only accept state pushes from this extension's own background worker (never from content scripts in web tabs).
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message.source === 'background' && message.type === 'state_update') {
      latest = message.data as ExtensionState;
      for (const listener of listeners) listener(latest);
    }
    // A16: only the keys that changed. Before the first get_state answer there is nothing to merge into; that
    // answer carries the whole state, and the worker sends every key again after it.
    if (message.source === 'background' && message.type === 'state_delta' && latest) {
      latest = { ...latest, ...(message.data as Partial<ExtensionState>) };
      for (const listener of listeners) listener(latest);
    }
  });
  sendToBackground<ExtensionState>('get_state').then((state) => {
    if (state && !latest) {
      latest = state;
      for (const listener of listeners) listener(state);
    }
  }).catch(() => {});
}

// Listen as soon as the page loads, not in a Preact effect: effects wait for a paint.
start();

/** The service worker's state; re-renders on every state_update. */
export function useExtensionState(): ExtensionState | null {
  const [state, setState] = useState<ExtensionState | null>(latest);
  // A layout effect runs right after the render; a plain effect waits for a
  // paint, and a panel that has not painted yet would never get state updates.
  useLayoutEffect(() => {
    start();
    listeners.add(setState);
    // State may have arrived between the first render and this subscription.
    if (latest) setState(latest);
    return () => { listeners.delete(setState); };
  }, []);
  return state;
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text).catch(() => {});
}
