/**
 * The tab's state after each agent action, per session and tab (D-0.8-11), so the next result can say what the person
 * changed in between. Counts and addresses only; never a field value.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import { runEngine, BOOKKEEPING_TIMEOUT_MS } from '../actions/browser-actions';
import { dialogIsOpen } from '../actions/dialogs';
import type { TabSnapshot } from './tab-changes';

/**
 * The tab's state after each agent action, per session and tab (D-0.8-11):
 * lets the next result say what the person changed while the agent was away.
 * Counts and addresses only; never a field value.
 */
export const tabSnapshots = new Map<string, Map<number, TabSnapshot>>();

/**
 * The post-action snapshot of each session tab, still being read. It is taken after the reply is sent (perf wave 1,
 * A2): the agent never waits for it, and the next action on that tab waits for it (bounded) before comparing.
 */
export const snapshotsInFlight = new Map<string, Promise<void>>();

function snapshotKey(sessionId: string, tabId: number): string {
  return `${sessionId}|${tabId}`;
}

/**
 * Read the tab's state after an action and remember it, without holding the caller. `fallback` (the pre-action
 * snapshot) is kept when the page does not answer in time, exactly as before.
 */
export function rememberTabSnapshotLater(sessionId: string, tabId: number, fallback: TabSnapshot | null): void {
  const key = snapshotKey(sessionId, tabId);
  const work: Promise<void> = readTabSnapshot(tabId).then((snapshot) => {
    // Forgotten meanwhile (the tab left the session, or a newer read replaced this one): do not bring it back.
    if (snapshotsInFlight.get(key) !== work) return;
    snapshotsInFlight.delete(key);
    rememberTabSnapshot(sessionId, tabId, snapshot ?? fallback);
  });
  snapshotsInFlight.set(key, work);
}

/** The remembered snapshot for this tab, once a post-action read still running has landed. */
export async function previousTabSnapshot(sessionId: string, tabId: number): Promise<TabSnapshot | null> {
  const running = snapshotsInFlight.get(snapshotKey(sessionId, tabId));
  if (running) await running;
  return tabSnapshots.get(sessionId)?.get(tabId) ?? null;
}

export async function readTabSnapshot(tabId: number): Promise<TabSnapshot | null> {
  // A JavaScript dialog pauses the page: the engine could not answer, and waiting for it would hold page_dialog up.
  if (dialogIsOpen(tabId)) return null;
  try {
    // Best-effort bookkeeping: a busy page answers "no snapshot" rather than holding the action (audit F1).
    const snapshot = await runEngine<TabSnapshot & { ok: boolean }>(tabId, 'tabState', {}, BOOKKEEPING_TIMEOUT_MS);
    if (!snapshot.ok) return null;
    return {
      url: snapshot.url,
      title: snapshot.title,
      docId: snapshot.docId,
      filled: snapshot.filled,
      empty: snapshot.empty,
      scrollX: snapshot.scrollX,
      scrollY: snapshot.scrollY,
    };
  } catch {
    return null;
  }
}

function rememberTabSnapshot(sessionId: string, tabId: number, snapshot: TabSnapshot | null): void {
  if (!snapshot) return;
  const perTab = tabSnapshots.get(sessionId) ?? new Map<number, TabSnapshot>();
  perTab.set(tabId, snapshot);
  tabSnapshots.set(sessionId, perTab);
}

export function forgetTabSnapshot(sessionId: string, tabId: number): void {
  snapshotsInFlight.delete(snapshotKey(sessionId, tabId));
  tabSnapshots.get(sessionId)?.delete(tabId);
}
