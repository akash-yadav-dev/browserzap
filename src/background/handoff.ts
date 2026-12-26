/**
 * Who has control of a session's tab: the person taking it (Stop, the control switch) and handing it back (Done), and
 * the hand-off the agent starts with task_pause or a refused sensitive fill — beginHandoff, takeControl and handBack are
 * the only paths. Owns the waiters of an open pause and the documents where the person cleared a verification page.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import {
  clearUserDetached,
  completed,
  detachDebugger,
  failed,
  markDetached,
  releaseDebugger,
  runEngine,
} from '../actions/browser-actions';
import { forgetDialogs } from '../actions/dialogs';
import { resetViewport } from '../actions/emulation';
import type { ActionResult, AgentAction, AgentSession, ExtensionMessage } from '../types/protocol';
import { setBounded } from '../utils/bounded-map';
import { addLog } from './action-log';
import { notify, waitFor } from './approvals';
import { broadcastState } from './broadcast';
import { inflight, reply, send } from './calls';
import { clearAgentOverlays, cursor, drawPrompt, hideApproval, indicator } from './overlays';
import { PANEL_SESSION_ID, saveControl } from './session-store';
import { getSessionTab } from './session-tabs';

const RESUME_MAX_WAIT_MS = 20_000;

/** Given once by service-worker.ts, which owns the approvals. */
let dropApprovals: (sessionId: string) => void = () => {};
export function connectHandoff(parts: { dropApprovals: (sessionId: string) => void }): void {
  dropApprovals = parts.dropApprovals;
}

export const pauseWaiters = new Map<string, Array<() => void>>();
/**
 * Documents where the user completed a verification handoff (docId → session). Dropped when the session ends; the cap
 * is for a session that keeps going (the oldest document is asked about again, which costs the person one more check).
 */
export const clearedChallenges = new Map<string, string>();
const MAX_CLEARED_CHALLENGES = 200;

/**
 * The user takes this session's tab: whatever it is doing is cancelled, and it
 * may not act again until they hand control back. Shared by the side panel's
 * control switch and by the Stop button drawn on the page itself, so both mean
 * exactly the same thing to the agent (CANCELLED, then USER_ACTION_REQUIRED).
 */
export function takeControl(session: AgentSession, reason: string): void {
  session.controlMode = 'user';
  for (const entry of inflight.values()) {
    if (entry.session === session.id) entry.controller.abort();
  }
  // Stop takes back every answer too: an OK nobody has used yet must not wait for the agent's return.
  dropApprovals(session.id);
  // A hand-off the person stops out of is over: its card is taken off the page
  // below, so no Done button is left for them to press, and the agent must not
  // sit in a task_resume waiting for one. The pause is dropped rather than marked
  // done, so nobody is ever told the person handed control back when they took it.
  if (session.pause) {
    pauseWaiters.get(session.pause.id)?.splice(0).forEach((wake) => wake());
    pauseWaiters.delete(session.pause.id);
    session.pause = null;
    session.pendingUserAction = null;
    chrome.notifications.clear(`user-action-${session.id}`).catch(() => {});
  }
  // After the pause is dropped: the saved state is "the person has control, no hand-off open" (SEC-H10).
  saveControl(session);
  if (session.activeTabId !== null) {
    const tabId = session.activeTabId;
    clearAgentOverlays(tabId);
    // A person is never left in a phone-sized tab: the emulation and zoom go
    // with the agent's control. Clear them while the debugger is still attached,
    // then let go of it (the person gets no "debugging" bar).
    void resetViewport(tabId)
      .then(({ held }) => { if (held) releaseDebugger(tabId); })
      .catch(() => {})
      .finally(() => {
        void detachDebugger(tabId);
        // The tab's agent buffers go with the agent's control: its request log,
        // page-stream rings and cached bodies, its network watcher and its
        // emulation records (0.9.1). Detaching the debugger also drops the
        // pending-dialog record, which Chrome does not report for a detach we asked for (dialogs.ts).
        markDetached(tabId);
        forgetDialogs(tabId);
      });
  }
  send({
    type: 'event',
    event: 'user_handoff',
    session: session.id,
    data: { message: reason },
  } as ExtensionMessage);
}

/**
 * The person hands control back. One path for both routes: the side panel's
 * "Hand back to AI" button and the **Done** button drawn on the page (whose
 * caller sets the control mode first) end the pause identically, wake a waiting
 * task_resume, take the prompt and the overlays down and notify the agent.
 */
export function handBack(session: AgentSession, userMessage: string | null): void {
  clearUserDetached();
  if (session.pause && !session.pause.done) {
    session.pause.done = true;
    session.pause.userMessage = userMessage;
    pauseWaiters.get(session.pause.id)?.splice(0).forEach((wake) => wake());
  }
  session.pendingUserAction = null;
  saveControl(session);
  if (session.activeTabId !== null) clearAgentOverlays(session.activeTabId);
  chrome.notifications.clear(`user-action-${session.id}`).catch(() => {});
  send({
    type: 'event',
    event: 'user_done',
    session: session.id,
    data: { message: userMessage ?? '' },
  } as ExtensionMessage);
}

// ─── Pause / resume (human handoff) ──────────────────────────────────────────

async function currentDocId(tabId: number): Promise<{ docId: string | null; url: string }> {
  let url = '';
  try {
    url = (await chrome.tabs.get(tabId)).url ?? '';
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => (globalThis as { __browserzapEngine?: { run: (o: string, a: object) => unknown } }).__browserzapEngine?.run('observe', {}) ?? null,
    });
    const obs = frame?.result as { docId?: string; challenge?: unknown } | null;
    return { docId: obs?.docId ?? null, url };
  } catch {
    return { docId: null, url };
  }
}

interface HandoffRequest {
  kind: 'pause' | 'sensitive';
  /** The side panel and the Chrome notification. */
  message: string;
  /** The card drawn on the page. */
  prompt: string;
  /** The field the person has to fill, when the step names one. Never a value. */
  field?: { ref?: string; role?: string; name?: string } | null;
}

/** The wording for a hand-off, from the engine's kind of field (never its content). */
function sensitiveNoun(token: string): string {
  const kind = token.toLowerCase();
  // Card words first: a "card PIN" is a card detail, not a password.
  if (/card|\bcc-|\bcvv\b|\bcvc\b|\bcsc\b/.test(kind)) return 'card details';
  if (/\biban\b|routing number|account number/.test(kind)) return 'bank details';
  if (/password|passcode|\bpwd\b|\bpin\b/.test(kind)) return 'password';
  if (/security code/.test(kind)) return 'security code';
  if (/one[-\s]?time|\botp\b|2fa|\bmfa\b|verification code/.test(kind)) return 'one-time code';
  return '';
}

function sensitivePrompt(token: string): string {
  const noun = sensitiveNoun(token);
  return noun
    ? `Please type your ${noun} in the highlighted field, then press Done. Don't submit the form — the agent continues after you press Done.`
    : 'Please fill in the highlighted field, then press Done. Don\'t submit the form — the agent continues after you press Done.';
}

/**
 * Start a hand-off: the session locks the agent out (exactly as task_pause
 * does), the tab comes to the front, and the ask appears in four places — the
 * page itself, the side panel, a Chrome notification, and the agent's envelope.
 * `pause` is the agent's own request; `sensitive` is a refused sensitive fill,
 * which nobody had been telling the person about.
 */
async function beginHandoff(session: AgentSession, request: HandoffRequest, tabId?: number | null): Promise<string> {
  const id = crypto.randomUUID();
  const tab = tabId ?? await getSessionTab(session);
  const where = tab ? await currentDocId(tab) : { docId: null, url: '' };
  session.pause = {
    id,
    kind: request.kind,
    message: request.message,
    prompt: request.prompt,
    docId: where.docId,
    url: where.url,
    done: false,
    userMessage: null,
    field: request.field ?? null,
  };
  session.pendingUserAction = request.message;
  session.controlMode = 'user';
  saveControl(session);
  if (tab) {
    // The agent's own layer stands down; the person's prompt takes its place.
    indicator(tab, 'hide');
    cursor(tab, 'hide');
    hideApproval(tab);
    void detachDebugger(tab);
    void drawPrompt(session);
    chrome.tabs.update(tab, { active: true }).catch(() => {});
  }
  notify(`user-action-${session.id}`, `${session.name} needs your help`, request.message);
  addLog({
    source: 'ai',
    session: session.id,
    action: request.kind === 'sensitive' ? 'Needs the user to type it' : 'pause',
    details: request.prompt.slice(0, 120),
    status: 'pending',
  });
  broadcastState();
  return id;
}

export async function handlePause(message: AgentAction, session: AgentSession): Promise<void> {
  const text = String(message.params?.message ?? '').slice(0, 500) || 'The agent needs you to take over this tab.';
  const tabId = await getSessionTab(session);
  const pauseId = await beginHandoff(session, { kind: 'pause', message: text, prompt: text }, tabId);
  reply(session.id, completed(message.id, 'Paused. The user has been asked to take over — on the page, in the side panel and in a notification.', {
    state: 'needs_user',
    payload: { pauseId },
    nextAction: 'Call task_resume now: it waits for the user. Repeat it until they press Done; do not end your turn to ask.',
  }));
}

export async function handleResume(message: AgentAction, session: AgentSession, signal: AbortSignal): Promise<void> {
  const pause = session.pause;
  if (!pause) {
    reply(session.id, failed(message.id, 'INVALID_ARGUMENT', 'There is no open pause for this session.'));
    return;
  }
  const waitMs = Math.min(Math.max(Number(message.params?.waitMs) || RESUME_MAX_WAIT_MS, 0), RESUME_MAX_WAIT_MS);
  if (!pause.done && waitMs > 0) {
    const list = pauseWaiters.get(pause.id) ?? [];
    pauseWaiters.set(pause.id, list);
    await waitFor(list, waitMs, signal);
  }
  // The person pressed Stop (or the session ended) while this call waited: the pause is gone, not "still waiting".
  if (session.pause !== pause) {
    reply(session.id, failed(message.id, 'CANCELLED', 'The person stopped the agent and took over the tab; the hand-off was cancelled.', {
      nextAction: 'Do not continue the task in this tab. Ask the person what they want to do next.',
    }));
    return;
  }
  if (!pause.done) {
    reply(session.id, completed(message.id, 'Still waiting for the user.', {
      state: 'needs_user',
      payload: { pauseId: pause.id },
      nextAction: 'Call task_resume again now; do not end your turn to ask.',
    }));
    return;
  }

  // Never assume the user's step worked — re-observe the page and report.
  const tabId = await getSessionTab(session);
  const now = tabId ? await currentDocId(tabId) : { docId: null, url: '' };
  const evidence: Record<string, unknown> = {
    urlChanged: now.url !== pause.url,
    navigated: Boolean(pause.docId && now.docId && pause.docId !== now.docId),
  };
  if (pause.docId && now.docId === pause.docId) {
    // The user attested they completed the step on this document.
    setBounded(clearedChallenges, pause.docId, session.id, MAX_CLEARED_CHALLENGES);
  }
  // Was the field filled? A boolean, from the engine's own control state —
  // never what was typed into it.
  if (pause.kind === 'sensitive' && pause.field?.ref && tabId && pause.docId && now.docId === pause.docId) {
    const obs = await runEngine<{ target?: { connected?: boolean; filled?: boolean } }>(
      tabId, 'observe', { ref: pause.field.ref },
    ).catch(() => null);
    if (obs?.target && obs.target.connected !== false) evidence.fieldFilled = obs.target.filled === true;
  }
  session.pause = null;
  pauseWaiters.delete(pause.id);
  saveControl(session);
  const userNote = pause.userMessage ? ` The user said: "${pause.userMessage}".` : '';
  const summary = pause.kind === 'sensitive'
    ? evidence.fieldFilled === true
      ? 'The user handed control back and the field is now filled. Inspect the page before continuing.'
      : evidence.fieldFilled === false
        ? 'The user handed control back, but the field still looks empty. Inspect the page before continuing.'
        : 'The user handed control back. Inspect the page before continuing.'
    : `The user handed control back.${userNote} Inspect the page before continuing.`;
  reply(session.id, completed(message.id, summary, {
    evidence,
    nextAction: 'Call page_inspect to verify the page state before acting.',
  }, tabId ? { url: now.url, title: '', tabId } : undefined));
}

/**
 * The person, not the agent, types into a sensitive field. Before this the
 * refusal was silent: the agent moved on and the page showed nothing. Now the
 * same hand-off as task_pause starts, with wording for the kind of field.
 */
export async function handOffSensitive(session: AgentSession, tabId: number, result: ActionResult): Promise<void> {
  const data = result.data;
  const field = data?.target as { ref?: string; role?: string; name?: string } | undefined;
  // No field (a verification-page refusal) or a hand-off still open: leave it. One the person finished is over, also when
  // the agent never called task_resume; it must not keep the next field from asking.
  if (!data || !field?.name || (session.pause && !session.pause.done)) return;
  // The built-in side-panel workflow runner is not an agent: its run already
  // stops at that step and tells the person in the panel ("Do step 2 yourself"),
  // and its Continue has to stay usable (docs/WORKFLOWS.md, ADR-008).
  if (session.id === PANEL_SESSION_ID) return;
  const prompt = sensitivePrompt(typeof data.sensitive === 'string' ? data.sensitive : '');
  const pauseId = await beginHandoff(session, { kind: 'sensitive', message: prompt, prompt, field }, tabId);
  Object.assign(data, {
    state: 'needs_user',
    pauseId,
    nextAction: 'The user has been asked to type it. Call task_resume now: it waits for them. Repeat it until they press Done; do not end your turn to ask.',
  });
}
