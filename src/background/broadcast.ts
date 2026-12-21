/**
 * The state push to the side panel: at most one broadcast per task and only the keys that changed (A16). What the state
 * is, the badge and the idle store update belong to service-worker.ts, which hands them over once, right after it
 * creates the bridge (`connectBroadcast`); every module that changes something the panel shows calls `broadcastState`.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import type { ExtensionState } from '../types/protocol';
import { createStateDelta } from './state-delta';

let updateBadge: () => void;
let getState: () => ExtensionState;
let applyUpdateWhenIdle: () => void;

/** Called once by service-worker.ts, before any event can reach a module that broadcasts. */
export function connectBroadcast(parts: {
  updateBadge: () => void;
  getState: () => ExtensionState;
  applyUpdateWhenIdle: () => void;
}): void {
  ({ updateBadge, getState, applyUpdateWhenIdle } = parts);
}

// ─── Side Panel Communication ────────────────────────────────────────────────

let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
let broadcastUrgent = false;

/**
 * Push state to the side panel, at most once per task. Every action logged
 * twice and then broadcast again, and each broadcast serialised the whole
 * activity log (up to 200 entries) — three copies per tool call.
 * `urgent`: an approval appeared, was superseded or decided, or a workflow run changed status. That goes out at once
 * (next task, as before A16), not after the BROADCAST_MIN_GAP_MS gap, so the panel never shows a superseded approval
 * card or a stale run status while the worker already moved on (R2-02). Other updates keep the gap.
 */
export function broadcastState(urgent?: boolean): void {
  const now = urgent === true;
  if (broadcastTimer !== null) {
    if (!now || broadcastUrgent) return;
    clearTimeout(broadcastTimer);
  }
  broadcastUrgent = now;
  const wait = now ? 0 : Math.max(0, lastBroadcastAt + BROADCAST_MIN_GAP_MS - Date.now());
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    broadcastUrgent = false;
    lastBroadcastAt = Date.now();
    updateBadge();
    const delta = stateDelta(getState());
    if (delta) {
      chrome.runtime.sendMessage({ source: 'background', type: 'state_delta', data: delta }).catch(() => {});
    }
    applyUpdateWhenIdle();
  }, wait);
}

/**
 * A16: the panel gets only the top-level state keys that changed since the last broadcast (the activity log, the
 * biggest one, no longer goes out with every cursor or tab change), at most once per BROADCAST_MIN_GAP_MS. The first
 * broadcast after a get_state sends every key. The panel merges deltas into the state it read with get_state.
 */
const BROADCAST_MIN_GAP_MS = 100;
let lastBroadcastAt = 0;
export const broadcastTracker = createStateDelta();
const stateDelta = (state: ExtensionState): Partial<ExtensionState> | null => broadcastTracker.delta(state);
