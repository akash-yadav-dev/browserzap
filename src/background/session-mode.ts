/**
 * Session mode (D-0.10-3): an agent may choose, before its task begins, whether the task runs in default mode or in
 * bypass mode. `browser_set_mode` is the only way in, and these rules hold it:
 *
 * - Default mode is granted at once: it asks the person more, never less.
 * - Bypass mode is the person's to give. A small window of this extension asks them, and only their trusted click on
 *   "Start in bypass mode" turns it on. An agent cannot reach that window: it is an extension page, outside every tab a
 *   session may act on.
 * - The first call that opens, reads or acts on a page fixes the mode (`lockMode`). From then on `browser_set_mode` is
 *   refused in both directions, so nothing an agent reads on a page can talk it into another mode.
 * - A person who keeps default mode is not asked again by that agent. A question nobody answers may come back once.
 * - The person's own switch (Settings → Permissions, the side panel) decides for every agent: `followSettings`.
 *
 * An agent that never asks follows the person's switch, as before. The mode ends with the task. It is kept in
 * chrome.storage.session, so a worker restart in the middle of a task does not change it and closing Chrome clears it.
 */

import { bypassFor, isBypassActive, type BypassState, type SessionMode } from '../permissions/bypass';
import { completed, failed } from '../actions/results';
import type { ActionResult, AgentAction, AgentSession } from '../types/protocol';
import { LIMITS } from '../types/limits';
import { addLog } from './action-log';
import { notify, waitFor } from './approvals';
import { broadcastState } from './broadcast';
import { cachedBypass, currentBypass } from './bypass';
import { PANEL_SESSION_ID, sessions } from './session-store';

// ─── What a session works in ─────────────────────────────────────────────────

/** The bypass state that counts for one session right now: its own mode, else the person's switch. */
export const sessionBypass = (session: Pick<AgentSession, 'mode'>): BypassState => bypassFor(session.mode, cachedBypass());

export const inBypass = (session: Pick<AgentSession, 'mode'>): boolean => isBypassActive(sessionBypass(session));

// ─── What survives a worker restart ──────────────────────────────────────────

const MODES_KEY = 'bz_session_modes';
interface StoredMode { mode?: SessionMode; modeLocked?: boolean; modeRefused?: boolean }
let writes: Promise<void> = Promise.resolve();

function saveMode(sessionId: string, entry: StoredMode | null): void {
  writes = writes.then(async () => {
    const stored = await chrome.storage.session.get(MODES_KEY);
    const data = { ...((stored[MODES_KEY] ?? {}) as Record<string, StoredMode>) };
    delete data[sessionId];
    if (entry && (entry.mode || entry.modeLocked || entry.modeRefused)) data[sessionId] = entry;
    await chrome.storage.session.set({ [MODES_KEY]: data });
  }).catch(() => {});
}

function save(session: AgentSession): void {
  // A session that ended must not come back into the store (the same rule as saveControl).
  if (sessions.get(session.id) !== session) return;
  saveMode(session.id, { mode: session.mode, modeLocked: session.modeLocked, modeRefused: session.modeRefused });
}

/**
 * The mode of a session that is announced again. A session that already holds tabs has started its task, whatever the
 * store says: a lost entry must never give an agent a second choice in the middle of one.
 */
export async function loadMode(sessionId: string, hasTabs: boolean): Promise<StoredMode> {
  await writes;
  const stored = await chrome.storage.session.get(MODES_KEY).catch(() => ({} as Record<string, unknown>));
  const entry = ((stored[MODES_KEY] ?? {}) as Record<string, StoredMode | undefined>)[sessionId];
  return {
    mode: entry?.mode === 'default' || entry?.mode === 'bypass' ? entry.mode : undefined,
    modeLocked: hasTabs || entry?.modeLocked === true,
    modeRefused: entry?.modeRefused === true,
  };
}

/** The session is over: its mode, and a question still on screen, go with it. */
export function forgetMode(sessionId: string): void {
  unanswered.delete(sessionId);
  closeQuestion(sessionId, null);
  saveMode(sessionId, null);
}

// ─── The life of a task ──────────────────────────────────────────────────────

/** The task begins: its mode is fixed. A bypass question still waiting is withdrawn, so a late click changes nothing. */
export function lockMode(session: AgentSession): void {
  if (session.modeLocked) return;
  session.modeLocked = true;
  closeQuestion(session.id, null);
  save(session);
}

/** The task ended and the agent stays: the next one follows the person's switch and may choose again. */
export function resetMode(session: AgentSession): void {
  session.mode = undefined;
  session.modeLocked = false;
  closeQuestion(session.id, null);
  save(session);
}

/** The person used their own switch: it decides for every agent, also for one that started in a mode of its own. */
export function followSettings(): void {
  for (const session of sessions.values()) {
    if (session.mode === undefined) continue;
    session.mode = undefined;
    save(session);
  }
}

// ─── browser_set_mode ────────────────────────────────────────────────────────

interface Question {
  id: string;
  sessionId: string;
  windowId: number | null;
  waiters: Array<() => void>;
  timer: ReturnType<typeof setTimeout>;
}

/** Open questions, one per session at most. */
const questions = new Map<string, Question>();

/** How long a question stays on screen for a person who is away. */
const QUESTION_TTL_MS = 5 * 60_000;

/** Questions per session that ran out unanswered. After the second one the agent works in default mode and stops asking. */
const unanswered = new Map<string, number>();
const MAX_UNANSWERED = 2;

const WORDS: Record<SessionMode, string> = {
  default: 'Default mode: the person is asked before a submit, send, delete or payment.',
  bypass: 'Bypass mode: submits, sends, deletes, uploads and passwords go ahead without asking. Payments still ask, card and bank fields are for the person to type, and what the person set to Block stays blocked.',
};

function modeReply(id: string, session: AgentSession, prefix: string): ActionResult {
  const mode: SessionMode = inBypass(session) ? 'bypass' : 'default';
  return completed(id, `${prefix} ${WORDS[mode]}`, { payload: { mode, fixed: Boolean(session.modeLocked) } });
}

export async function handleSetMode(message: AgentAction, session: AgentSession, signal: AbortSignal): Promise<ActionResult> {
  const wanted = message.params?.mode;
  if (wanted !== 'default' && wanted !== 'bypass') return failed(message.id, 'INVALID_ARGUMENT', 'mode must be "default" or "bypass".');
  if (session.id === PANEL_SESSION_ID) return failed(message.id, 'INVALID_ARGUMENT', 'Workflows from the side panel follow the person\'s own switch.');
  await currentBypass();
  const now: SessionMode = inBypass(session) ? 'bypass' : 'default';
  if (wanted === now) {
    // Already so. An agent that asks for default mode before it starts keeps it; bypass from the person's switch stays
    // the person's, so their timer still ends it.
    if (wanted === 'default' && !session.modeLocked && session.mode === undefined) {
      session.mode = 'default';
      closeQuestion(session.id, null);
      save(session);
      broadcastState();
    }
    return modeReply(message.id, session, 'Already in this mode.');
  }
  if (session.modeLocked) {
    return failed(message.id, 'PERMISSION_REQUIRED',
      `This task already started in ${now} mode, and an agent cannot change the mode of a running task. Nothing changed.`, {
        nextAction: 'Carry on in this mode. The person can change it themselves in BrowserZap Settings → Permissions.',
      });
  }
  if (wanted === 'default') {
    session.mode = 'default';
    save(session);
    addLog({ source: 'ai', session: session.id, action: 'Works in default mode', status: 'success' });
    broadcastState();
    return modeReply(message.id, session, 'Set for this task.');
  }
  if (session.modeRefused || (unanswered.get(session.id) ?? 0) >= MAX_UNANSWERED) return refused(message.id);

  const question = questions.get(session.id) ?? await ask(session);
  if (!question) {
    return failed(message.id, 'INTERNAL', 'Chrome did not open the window that asks the person. Nothing changed.', {
      nextAction: 'Carry on in default mode, or ask the person to turn on bypass mode in BrowserZap Settings → Permissions.',
    });
  }
  // Answered while Chrome was still opening the window: nothing is left to wait for.
  if (questions.get(session.id) === question) await waitFor(question.waiters, LIMITS.APPROVAL_HOLD_MS, signal);
  if (inBypass(session)) return modeReply(message.id, session, 'The person said yes, for this task.');
  if (session.modeRefused) return refused(message.id);
  return failed(message.id, 'USER_CONFIRMATION_REQUIRED', questions.has(session.id)
    ? 'BrowserZap is asking the person in a small window: "Start in bypass mode?". They have not answered yet.'
    : 'The person did not answer. This task is in default mode.', {
    nextAction: questions.has(session.id)
      ? 'Tell the person about the window, then call browser_set_mode again with the same mode to wait for the answer. Any page call starts the task in default mode.'
      : 'Carry on in default mode.',
  });
}

function refused(id: string): ActionResult {
  return failed(id, 'PERMISSION_REQUIRED', 'The person kept default mode. Nothing changed.', {
    nextAction: 'Carry on in default mode and do not ask again. The person can turn on bypass mode themselves in BrowserZap Settings → Permissions.',
  });
}

async function ask(session: AgentSession): Promise<Question | null> {
  const question: Question = {
    id: crypto.randomUUID(),
    sessionId: session.id,
    windowId: null,
    waiters: [],
    timer: setTimeout(() => {
      unanswered.set(session.id, (unanswered.get(session.id) ?? 0) + 1);
      closeQuestion(session.id, null);
    }, QUESTION_TTL_MS),
  };
  questions.set(session.id, question);
  const opened = await chrome.windows.create({
    url: `mode.html?id=${question.id}`, type: 'popup', width: 440, height: 400, focused: true,
  }).catch(() => null);
  if (opened?.id === undefined) {
    closeQuestion(session.id, null);
    return null;
  }
  question.windowId = opened.id;
  // The task started, or the session ended, while Chrome was opening the window: the question is over already.
  if (questions.get(session.id) !== question) {
    void chrome.windows.remove(opened.id).catch(() => {});
    return question;
  }
  notify(`mode-${question.id}`, `${session.name} wants to start in bypass mode`, 'Answer in the small BrowserZap window.');
  addLog({ source: 'ai', session: session.id, action: 'Asks to start in bypass mode', status: 'pending' });
  broadcastState();
  return question;
}

/** Take a question off the screen. `refusedBy` names who said no; null means nobody answered. */
function closeQuestion(sessionId: string, refusedBy: 'person' | null): void {
  const question = questions.get(sessionId);
  if (!question) return;
  questions.delete(sessionId);
  clearTimeout(question.timer);
  chrome.notifications.clear(`mode-${question.id}`).catch(() => {});
  if (question.windowId !== null) void chrome.windows.remove(question.windowId).catch(() => {});
  const session = sessions.get(sessionId);
  if (refusedBy && session) {
    session.modeRefused = true;
    save(session);
    addLog({ source: 'user', session: sessionId, action: 'Kept default mode', status: 'success' });
  }
  question.waiters.splice(0).forEach((wake) => wake());
}

function questionById(id: unknown): { question: Question; session: AgentSession } | null {
  for (const question of questions.values()) {
    if (question.id !== id) continue;
    const session = sessions.get(question.sessionId);
    return session ? { question, session } : null;
  }
  return null;
}

/** What the question window shows: the agent's name, or null when the question is over. */
export function readQuestion(id: unknown): { name: string } | null {
  const open = questionById(id);
  return open ? { name: open.session.name } : null;
}

/** The person's click in the question window (runtime-messages.ts checks that it came from this extension's own page). */
export function answerQuestion(id: unknown, bypass: boolean): boolean {
  const open = questionById(id);
  if (!open || open.session.modeLocked) return false;
  if (bypass) {
    open.session.mode = 'bypass';
    save(open.session);
    addLog({ source: 'user', session: open.session.id, action: 'Started in bypass mode', status: 'success' });
  }
  closeQuestion(open.session.id, bypass ? null : 'person');
  broadcastState(true);
  return true;
}

/** Closing the window is a no. Registered by service-worker.ts on chrome.windows.onRemoved. */
export function onQuestionWindowClosed(windowId: number): void {
  for (const question of questions.values()) {
    if (question.windowId !== windowId) continue;
    question.windowId = null;
    closeQuestion(question.sessionId, 'person');
    broadcastState(true);
    return;
  }
}
