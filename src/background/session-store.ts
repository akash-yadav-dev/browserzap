/**
 * The agent sessions the worker knows, and what survives a service-worker restart about them: which tab group a session
 * had (chrome.storage.local) and who has control of it (chrome.storage.session, SEC-H10).
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import type { AgentSession, ControlMode, PauseState } from '../types/protocol';

export const sessions = new Map<string, AgentSession>();

/** The bridge's built-in session that runs workflows from the side panel (ADR-008). */
export const PANEL_SESSION_ID = 'panel';

/** Storage key of the session→tab-group map. */
export const SESSIONS_KEY = 'bz_sessions';

export interface StoredSession { tabGroupId: number | null; mainTabId?: number | null; workspaceGroups?: number[] }

/** Most saved session entries kept (oldest dropped first); a session that ended is removed at once. */
const MAX_SAVED_SESSIONS = 20;
/** One write at a time, so two saves never race and drop each other's entries. */
let persisting: Promise<void> = Promise.resolve();

/**
 * Persist session→tabGroup mapping so the same session takes its group and tab
 * back after a service-worker restart or an extension reload. Entries of
 * sessions that have not come back yet are kept: before, the first session to
 * register after a restart (often the built-in workflow runner) rewrote the map
 * with only itself, and an agent that came back a moment later lost its group
 * and opened a duplicate tab. An entry goes only when its session ends.
 */
export function persistSessions(): void {
  persisting = persisting.then(async () => {
    const stored = await chrome.storage.local.get(SESSIONS_KEY).catch(() => ({} as Record<string, unknown>));
    const data: Record<string, StoredSession> = { ...((stored[SESSIONS_KEY] ?? {}) as Record<string, StoredSession>) };
    for (const [id, session] of sessions) {
      delete data[id]; // re-added last: the most recent entries survive the cap
      data[id] = { tabGroupId: session.tabGroupId, mainTabId: session.mainTabId, workspaceGroups: session.workspaceGroups ?? [] };
    }
    const ids = Object.keys(data);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SAVED_SESSIONS))) delete data[id];
    await chrome.storage.local.set({ [SESSIONS_KEY]: data });
  }).catch(() => {});
}

/** The session ended for good: its saved group must not be reclaimed by anyone later. */
export function forgetSavedSession(sessionId: string): void {
  persisting = persisting.then(async () => {
    const stored = await chrome.storage.local.get(SESSIONS_KEY);
    const data = { ...((stored[SESSIONS_KEY] ?? {}) as Record<string, StoredSession>) };
    delete data[sessionId];
    await chrome.storage.local.set({ [SESSIONS_KEY]: data });
  }).catch(() => {});
}

/**
 * Who has control of a session, kept in chrome.storage.session (SEC-H10). Chrome stops an idle service worker and
 * starts a new one on the next event; the session map above lives in memory and is rebuilt from the bridge's
 * `session_start`, which used to make every session start over as "collaborative" with no hand-off open. A person's
 * Stop (or an open hand-off) then vanished with the restart and the agent could act on their tab again. The entry is
 * written whenever the control mode or the pause changes, read when the same session id is announced again, and removed
 * when the session ends. A session with a new id never finds one; the browser session's storage is cleared when Chrome
 * closes. Nothing here holds a value from a page: the pause carries the agent's own words and an address.
 */
const CONTROL_KEY = 'bz_control';
interface StoredControl { controlMode: ControlMode; pause: PauseState | null; pendingUserAction: string | null }
let controlWrites: Promise<void> = Promise.resolve();

/** Write one session's control state, or drop it when the session is back to the default (collaborative, no pause). */
export function saveControl(session: AgentSession): void {
  // A call that was still running when the session ended must not write the entry back after `forgetControl` removed it:
  // an id that is announced again would find a Stop or a hand-off that belongs to a session that no longer exists.
  if (sessions.get(session.id) !== session) return;
  const entry: StoredControl | null = session.controlMode === 'collaborative' && !session.pause
    ? null
    : { controlMode: session.controlMode, pause: session.pause, pendingUserAction: session.pendingUserAction };
  changeControl(session.id, entry ? JSON.parse(JSON.stringify(entry)) as StoredControl : null);
}

export function forgetControl(sessionId: string): void {
  changeControl(sessionId, null);
}

function changeControl(sessionId: string, entry: StoredControl | null): void {
  controlWrites = controlWrites.then(async () => {
    const stored = await chrome.storage.session.get(CONTROL_KEY);
    const data = { ...((stored[CONTROL_KEY] ?? {}) as Record<string, StoredControl>) };
    delete data[sessionId];
    if (entry) data[sessionId] = entry;
    // Ended sessions are removed by forgetControl. Age cannot tell whether a Stop is still live.
    await chrome.storage.session.set({ [CONTROL_KEY]: data });
  }).catch(() => {});
}

/** Every change of control is saved. An agent told "the user has control" can rely on it from then on, restart or not. */
export function controlSaved(): Promise<void> {
  return controlWrites;
}

/** The control state saved for a session id, or null. Waits for every earlier write, so it never reads a stale list. */
export async function loadControl(sessionId: string): Promise<StoredControl | null> {
  await controlWrites;
  try {
    const stored = await chrome.storage.session.get(CONTROL_KEY);
    const entry = ((stored[CONTROL_KEY] ?? {}) as Record<string, StoredControl | undefined>)[sessionId];
    if (!entry || typeof entry !== 'object') return null;
    if (!['ai', 'user', 'collaborative'].includes(entry.controlMode)) return null;
    const pause = entry.pause && typeof entry.pause === 'object' && typeof entry.pause.id === 'string' ? entry.pause : null;
    return {
      controlMode: entry.controlMode,
      pause,
      pendingUserAction: typeof entry.pendingUserAction === 'string' ? entry.pendingUserAction : null,
    };
  } catch {
    return null;
  }
}
