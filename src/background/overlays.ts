/**
 * What the worker draws on the page for the person: the "agent in control" indicator and cursor, the approval card, the
 * hand-off prompt and the "the agent finished" note. Every call goes through the page engine; nothing here decides who
 * is in control.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import { runEngine, BOOKKEEPING_TIMEOUT_MS } from '../actions/browser-actions';
import { dialogIsOpen } from '../actions/dialogs';
import type { AgentSession } from '../types/protocol';
import { createOrderedQueue } from './note-queue';

/** The person-facing "agent in control" indicator, drawn by the page engine. */
export function indicator(tabId: number, phase: 'show' | 'idle' | 'hide' | 'ringHide', bypass = false): void {
  // Only drawing waits for an open dialog: a hide must still land when it closes, or the border outlives the agent.
  if (phase === 'show' && dialogIsOpen(tabId)) return;
  runEngine(tabId, 'indicator', bypass ? { phase, bypass: true } : { phase }, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/**
 * The synthetic cursor: it stays parked at the last action point, idle or not,
 * until the session ends or the person takes over.
 */
export function cursor(tabId: number, phase: 'idle' | 'hide'): void {
  runEngine(tabId, 'cursor', { phase }, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/** The on-page approval card ("Approve once" / "Deny") for a pending decision (K-8). */
export function hideApproval(tabId: number): void {
  runEngine(tabId, 'approval', { phase: 'hide' }).catch(() => {});
}

/** Note commands run one after another per tab (C3), see createOrderedQueue. */
const orderedNote = createOrderedQueue<number>();
function queueNote(tabId: number, args: Record<string, unknown>): void {
  orderedNote(tabId, () => runEngine(tabId, 'note', args));
}

/** The short note on a tab the person keeps when the session ends (K-10). BrowserZap's own words only, never the agent's. */
export function finishedNote(tabId: number): void {
  queueNote(tabId, { phase: 'show', message: 'The agent finished — this tab is yours.' });
  // No agent acts here any more: the page stops paying for change tracking (A12).
  runEngine(tabId, 'unwatch', {}, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/**
 * The document id the engine reports for a tab, injecting the engine when the
 * document is new. `currentDocId` reads whatever engine the page already has,
 * which is nothing on a page that just replaced the one the agent worked on.
 */
export async function docIdNow(tabId: number): Promise<string | null> {
  const obs = await runEngine<{ docId?: string }>(tabId, 'observe', {}).catch(() => null);
  return obs?.docId ?? null;
}

/** The on-page hand-off prompt ("Your turn") for an open pause. */
export async function drawPrompt(session: AgentSession): Promise<void> {
  const pause = session.pause;
  const tabId = session.activeTabId;
  if (!pause || pause.done || tabId === null) return;
  // The person may have submitted the form or followed a link while they had
  // control: the card on the new document says the page moved, and that Done
  // still hands back (K-9).
  let message = pause.prompt;
  if (pause.docId) {
    const docId = await docIdNow(tabId);
    if (docId && docId !== pause.docId) {
      pause.moved = true;
      message = `${pause.prompt} The page changed while you were working — press Done when you are ready; the agent continues.`;
    }
  }
  runEngine(tabId, 'handoff', {
    phase: 'show',
    pauseId: pause.id,
    message,
    target: pause.field ?? undefined,
  }).catch(() => {});
}

/**
 * Everything the agent drew on the page goes: the person is in charge now. `note: false` leaves the finished note
 * alone: the session-end release decides that per tab, after it knows which tabs are kept (R2-03).
 */
export function clearAgentOverlays(tabId: number, { note = true }: { note?: boolean } = {}): void {
  indicator(tabId, 'hide');
  cursor(tabId, 'hide');
  runEngine(tabId, 'handoff', { phase: 'hide' }).catch(() => {});
  hideApproval(tabId);
  if (note) hideNote(tabId);
}

export function hideNote(tabId: number): void {
  queueNote(tabId, { phase: 'hide' });
}
