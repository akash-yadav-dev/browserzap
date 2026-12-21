/**
 * The worker's side of an agent's calls: which are running (for cancel and Stop), the one-action-per-tab lock, the wait
 * for a task that is being finished, and how the worker answers (`send`, `reply`, with the one-line notes the next
 * result carries). service-worker.ts gives it the bridge once, right after creating it (`connectCalls`).
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import type { WebSocketBridge } from '../bridge/websocket-bridge';
import type { ActionResult, ExtensionMessage } from '../types/protocol';

let bridge!: Pick<WebSocketBridge, 'send'>;

/** Called once by service-worker.ts, before any call can arrive. */
export function connectCalls(link: Pick<WebSocketBridge, 'send'>): void {
  bridge = link;
}

/**
 * In-flight actions, for cancellation, with the session that sent each. Session ids may contain "-", so "<session>-" is
 * not enough to tell whose call an id is: session `a` is a prefix of session `a-b`'s ids (C5). Compare the session.
 */
export const inflight = new Map<string, { controller: AbortController; session: string }>();
/** One action at a time per tab; a second session gets TAB_BUSY. */
const tabLocks = new Map<number, { session: string; tail: Promise<void> }>();

export function send(message: ExtensionMessage): void {
  bridge.send(message);
}

export function reply(sessionId: string, result: ActionResult): void {
  // Tab housekeeping the agent did not ask for is said once, in its next result (D-38).
  const notes = tabNotes.get(sessionId);
  if (notes?.length && result.data && typeof result.data.summary === 'string') {
    tabNotes.delete(sessionId);
    result = { ...result, data: { ...result.data, summary: `${result.data.summary} ${notes.join(' ')}` } };
  }
  // Key order is part of the bridge contract: B's fast relay reads a result frame as starting with "type" and "id"
  // and ending with "session" (perf wave 1, B). Keep these three explicit.
  const { type, id, ...rest } = result;
  send({ type, id, ...rest, session: sessionId } as ExtensionMessage);
}

/**
 * Sessions whose task is being finished. A call that arrives meanwhile waits for it, so it cannot open or adopt a tab
 * that the reset below would then forget (an orphaned tab no finish or session end would close).
 */
export const finishing = new Map<string, Promise<unknown>>();

/** How long a call waits for its session's finish before it is refused (R2-07); the finish's own steps are bounded. */
const FINISH_WAIT_MS = 15_000;

/** Wait for a finish: `done`, or `cancelled` (the call's signal), or `timeout` after FINISH_WAIT_MS. */
export function waitForFinish(work: Promise<unknown>, signal: AbortSignal): Promise<'done' | 'cancelled' | 'timeout'> {
  return new Promise((resolve) => {
    const settle = (outcome: 'done' | 'cancelled' | 'timeout') => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => settle('cancelled');
    const timer = setTimeout(() => settle('timeout'), FINISH_WAIT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    work.then(() => settle('done'), () => settle('done'));
  });
}

/** One-line notes for the agent's next result: a trim it did not ask for, a helper left open. */
export const tabNotes = new Map<string, string[]>();

/** One-line note for the agent's next result. */
export function noteForAgent(sessionId: string, note: string): void {
  const notes = tabNotes.get(sessionId) ?? [];
  notes.push(note);
  tabNotes.set(sessionId, notes);
}

// ─── Per-tab locking ─────────────────────────────────────────────────────────

export async function withTabLock<T>(tabId: number, sessionId: string, run: () => Promise<T>): Promise<T | 'busy'> {
  const held = tabLocks.get(tabId);
  if (held && held.session !== sessionId) return 'busy';
  const previous = held?.tail ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>((resolve) => { release = resolve; });
  tabLocks.set(tabId, { session: sessionId, tail });
  try {
    await previous;
    return await run();
  } finally {
    release();
    if (tabLocks.get(tabId)?.tail === tail) tabLocks.delete(tabId);
  }
}
