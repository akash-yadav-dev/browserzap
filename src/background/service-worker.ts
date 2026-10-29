/**
 * Background service worker for BrowserZap.
 *
 * Manages multiple agent sessions, each with its own Chrome tab group.
 * Actions from agent A only affect tabs in agent A's tab group.
 *
 * Derived from Open Browser Control (MIT, Copyright (c) 2026 smankoo). BrowserZap
 * adds the enforcement half of the tool contract here, because the extension
 * is the component the user trusts — an MCP client cannot skip it:
 *   - per-tab action locks and cancellation
 *   - side-panel approval for consequential actions
 *   - task_pause / task_resume human handoff, and the verification-page gate
 *   - redacted activity log (never field values)
 */

import { WebSocketBridge } from '../bridge/websocket-bridge';
import { requestNativeHello } from '../bridge/native-messaging';
import { LIMITS } from '../types/limits';
import {
  clearUserDetached,
  completed,
  detachDebugger,
  executeAction,
  failed,
  holdDebugger,
  isPageAction,
  markDetached,
  releaseDebugger,
  runEngine,
  type ActionContext,
  type ApprovalDecision,
  type ApprovalRequest,
} from '../actions/browser-actions';
import type {
  ActionLogEntry,
  ActionResult,
  AgentAction,
  AgentMessage,
  AgentSession,
  ControlMode,
  ExtensionMessage,
  ExtensionState,
  PendingApproval,
} from '../types/protocol';
import { isSafeUrl } from '../utils/url-utils';
import { createWorkflowPanel } from './workflow-panel';
import { createApprovals, notify, waitFor } from './approvals';
import { getInstanceId } from '../utils/instance-id';

// ─── State ───────────────────────────────────────────────────────────────────

const sessions = new Map<string, AgentSession>();
const actionLog: ActionLogEntry[] = [];

let conflictReason: string | null = null;
let authorizationError: string | null = null;
let versionError: string | null = null;
/** null until the native messaging host has answered once; false means `browserzap setup` is needed. */
let nativeHostAvailable: boolean | null = null;

const RESUME_MAX_WAIT_MS = 20_000;

/** The bridge's built-in session that runs workflows from the side panel (ADR-008). */
const PANEL_SESSION_ID = 'panel';

const pauseWaiters = new Map<string, Array<() => void>>();
/** Documents where the user completed a verification handoff (docId → session). */
const clearedChallenges = new Map<string, string>();
/** In-flight actions, for cancellation. */
const inflight = new Map<string, AbortController>();
/** One action at a time per tab; a second session gets TAB_BUSY. */
const tabLocks = new Map<number, { session: string; tail: Promise<void> }>();

function getState(): ExtensionState {
  return {
    connected: bridge.status === 'connected',
    sessions: Array.from(sessions.values()).map(({ ownedTabIds: _, ...rest }) => ({
      ...rest,
      approvals: approvalsFor(rest.id),
      ownedTabIds: new Set<number>(),
    })),
    actionLog,
    profile: bridge.status === 'connected' && bridge.profileInfo
      ? { label: bridge.profileInfo.label, connected: bridge.profileInfo.connected }
      : null,
    conflictReason,
    authorizationError,
    versionError,
    paired: bridge.isPaired,
    nativeHost: nativeHostAvailable,
    ...(workflowPanel?.state() ?? {}),
  };
}

function addLog(entry: Omit<ActionLogEntry, 'timestamp'>): ActionLogEntry {
  const full = { ...entry, timestamp: Date.now() };
  actionLog.push(full);
  if (actionLog.length > 200) {
    actionLog.splice(0, actionLog.length - 100);
  }
  broadcastState();
  return full;
}

/**
 * Log-safe summary of action parameters. Values the agent types, approval ids
 * and anything not on this list are dropped — the log is visible in the side
 * panel and must never show form values (plan §7).
 */
function redactParams(action: string, params: Record<string, unknown> | undefined): string {
  if (!params) return '';
  const target = params.target as Record<string, unknown> | undefined;
  const parts: string[] = [];
  if (target) {
    const t = target.ref ?? target.name ?? target.label ?? target.text ?? target.href ?? target.role;
    if (t !== undefined) parts.push(`target=${String(t).slice(0, 60)}`);
    if (target.within) parts.push(`within=${String(target.within).slice(0, 40)}`);
  }
  if (action === 'navigate' && typeof params.url === 'string') {
    try {
      const u = new URL(params.url);
      parts.push(`${u.origin}${u.pathname}`.slice(0, 120));
    } catch {
      parts.push('(invalid url)');
    }
  }
  if (action === 'fill' && typeof params.value === 'string') parts.push(`value=<${params.value.length} chars>`);
  if (action === 'press_key' && typeof params.key === 'string') parts.push(params.key);
  if (action === 'pause' && typeof params.message === 'string') parts.push(params.message.slice(0, 120));
  return parts.join(' ');
}

// ─── WebSocket Bridge ────────────────────────────────────────────────────────

/** Side-panel workflows: library relay and teach-by-demonstration (Phase 9). */
let workflowPanel: ReturnType<typeof createWorkflowPanel> | null = null;

const bridge = new WebSocketBridge(
  {
    onMessage: handleBridgeMessage,
    onPanel: (message) => workflowPanel?.onBridge(message),
    onPaired: (token) => {
      // The bridge handed us the install token on a fresh install, so pairing
      // needs no manual step. Stored exactly where a pasted token would go.
      chrome.storage.local.set({ bridgeToken: token }).catch(() => {});
      addLog({ source: 'system', action: 'Paired with the bridge automatically', status: 'success' });
      broadcastState();
    },
    onNativeHost: (available) => {
      // false is the normal state for an install that has not run setup: the
      // side panel turns it into one clear instruction instead of a token box.
      if (nativeHostAvailable === available) return;
      nativeHostAvailable = available;
      addLog({
        source: 'system',
        action: available ? 'Native messaging host found' : 'Native messaging host not registered',
        status: available ? 'success' : 'pending',
      });
    },
    onNativeCredentials: (token, port) => {
      // The token came from Chrome's native messaging channel, not a paste.
      // Stored under the same keys so the fallback path keeps working.
      chrome.storage.local.set({ bridgeToken: token, bridgePort: port }).catch(() => {});
      nativeHostAvailable = true;
      addLog({ source: 'system', action: 'Bridge credentials received from the native host', status: 'success' });
    },
    onStatusChange: (status, reason) => {
      const wasConnected = getState().connected;
      const isConnected = status === 'connected';

      conflictReason = status === 'conflict' ? (reason ?? 'Port already claimed by another extension') : null;
      authorizationError = status === 'unauthorized'
        ? (reason ?? 'Not paired with the BrowserZap bridge.')
        : null;
      versionError = status === 'mismatch' ? (reason ?? 'The bridge speaks a different protocol version.') : null;

      if (isConnected && !wasConnected) {
        addLog({ source: 'system', action: 'Connected to bridge', status: 'success' });
      } else if (!isConnected && wasConnected) {
        // Bridge went down — clear all sessions
        for (const [sessionId, session] of sessions) {
          cleanupSession(sessionId, session);
        }
        sessions.clear();
        chrome.storage.local.remove([SESSIONS_KEY, LEGACY_SESSIONS_KEY]).catch(() => {});
        addLog({ source: 'system', action: 'Disconnected from bridge', status: 'pending' });
      }
      if (status === 'conflict') {
        addLog({ source: 'system', action: `Bridge conflict: ${reason ?? 'port in use'}`, status: 'error' });
      }
      if (status === 'unauthorized') {
        addLog({ source: 'system', action: 'Bridge rejected the pairing token', status: 'error' });
      }
      if (status === 'mismatch') {
        addLog({ source: 'system', action: 'Bridge protocol version mismatch', status: 'error' });
      }
      broadcastState();
    },
  },
  // Token and instance id are loaded asynchronously below and applied with
  // setIdentity() before connect() runs.
  { browser: 'chrome', instanceId: 'pending', token: '' },
  undefined,
  // One-time setup: Chrome starts the helper, which returns the port and token.
  // If it is not registered this resolves null and the old path takes over.
  { nativeHello: requestNativeHello },
);

workflowPanel = createWorkflowPanel({
  send: (message) => bridge.send(message),
  connected: () => bridge.status === 'connected',
  changed: () => broadcastState(),
  log: (action, details, status = 'success') => { addLog({ source: 'user', action, details, status }); },
});

function send(message: ExtensionMessage): void {
  bridge.send(message);
}

function reply(sessionId: string, result: ActionResult): void {
  send({ ...result, session: sessionId });
}

/** The person-facing "agent in control" indicator, drawn by the page engine. */
function indicator(tabId: number, phase: 'show' | 'idle' | 'hide' | 'ringHide'): void {
  runEngine(tabId, 'indicator', { phase }).catch(() => {});
}

/**
 * The synthetic cursor: it stays parked at the last action point, idle or not,
 * until the session ends or the person takes over.
 */
function cursor(tabId: number, phase: 'idle' | 'hide'): void {
  runEngine(tabId, 'cursor', { phase }).catch(() => {});
}

/** The on-page hand-off prompt ("Your turn") for an open pause. */
function drawPrompt(session: AgentSession): void {
  const pause = session.pause;
  const tabId = session.activeTabId;
  if (!pause || pause.done || tabId === null) return;
  runEngine(tabId, 'handoff', {
    phase: 'show',
    pauseId: pause.id,
    message: pause.prompt,
    target: pause.field ?? undefined,
  }).catch(() => {});
}

/** Everything the agent drew on the page goes: the person is in charge now. */
function clearAgentOverlays(tabId: number): void {
  indicator(tabId, 'hide');
  cursor(tabId, 'hide');
  runEngine(tabId, 'handoff', { phase: 'hide' }).catch(() => {});
}

/**
 * The user takes this session's tab: whatever it is doing is cancelled, and it
 * may not act again until they hand control back. Shared by the side panel's
 * control switch and by the Stop button drawn on the page itself, so both mean
 * exactly the same thing to the agent (CANCELLED, then USER_ACTION_REQUIRED).
 */
function takeControl(session: AgentSession, reason: string): void {
  session.controlMode = 'user';
  for (const [actionId, controller] of inflight) {
    if (actionId.startsWith(`${session.id}-`)) controller.abort();
  }
  if (session.activeTabId !== null) {
    clearAgentOverlays(session.activeTabId);
    // The person has the tab: no "debugging" bar over it. The agent's next action attaches again.
    void detachDebugger(session.activeTabId);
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
function handBack(session: AgentSession, userMessage: string | null): void {
  clearUserDetached();
  if (session.pause && !session.pause.done) {
    session.pause.done = true;
    session.pause.userMessage = userMessage;
    pauseWaiters.get(session.pause.id)?.splice(0).forEach((wake) => wake());
  }
  session.pendingUserAction = null;
  if (session.activeTabId !== null) clearAgentOverlays(session.activeTabId);
  chrome.notifications.clear(`user-action-${session.id}`).catch(() => {});
  send({
    type: 'event',
    event: 'user_done',
    session: session.id,
    data: { message: userMessage ?? '' },
  } as ExtensionMessage);
}

// ─── Session Management ──────────────────────────────────────────────────────

async function createSession(sessionId: string, name: string): Promise<void> {
  if (sessions.has(sessionId)) return;

  // Try to reclaim an existing tab group from a previous service worker lifecycle
  let tabGroupId: number | null = null;
  let activeTabId: number | null = null;
  const ownedTabIds = new Set<number>();

  try {
    const stored = await chrome.storage.local.get([SESSIONS_KEY, LEGACY_SESSIONS_KEY]);
    const sessionMap = (stored[SESSIONS_KEY] ?? stored[LEGACY_SESSIONS_KEY]) as Record<string, { tabGroupId: number | null }> | undefined;
    const savedGroupId = sessionMap?.[sessionId]?.tabGroupId;
    if (savedGroupId != null) {
      const groupTabs = await chrome.tabs.query({ groupId: savedGroupId });
      if (groupTabs.length > 0) {
        tabGroupId = savedGroupId;
        activeTabId = groupTabs[0].id ?? null;
        for (const t of groupTabs) {
          if (t.id) ownedTabIds.add(t.id);
        }
      }
    }
  } catch {
    // Storage read failed — no reclaim
  }

  // Tabs are created on demand by getSessionTab, new_tab or navigate.
  const session: AgentSession = {
    id: sessionId,
    name,
    tabGroupId,
    activeTabId,
    controlMode: 'collaborative',
    pendingUserAction: null,
    pause: null,
    approvals: [],
    ownedTabIds,
  };

  sessions.set(sessionId, session);
  persistSessions();
  addLog({ source: 'system', session: sessionId, action: `Agent "${name}" connected`, status: 'success' });
}

/** Storage key of the session→tab-group map; the "obc_" name came from the original project (audit AU-29). */
const SESSIONS_KEY = 'bz_sessions';
const LEGACY_SESSIONS_KEY = 'obc_sessions';

/** Persist session→tabGroup mapping so we can reclaim groups after service worker restart */
function persistSessions(): void {
  const data: Record<string, { tabGroupId: number | null }> = {};
  for (const [id, session] of sessions) {
    data[id] = { tabGroupId: session.tabGroupId };
  }
  chrome.storage.local.set({ [SESSIONS_KEY]: data })
    .then(() => chrome.storage.local.remove(LEGACY_SESSIONS_KEY))
    .catch(() => {});
}

function cleanupSession(sessionId: string, session: AgentSession): void {
  // The session is going away: take its "agent in control" indicator, cursor
  // and any hand-off prompt with it.
  if (session.activeTabId !== null) clearAgentOverlays(session.activeTabId);
  // Let go of the debugger on every tab the session had, so Chrome's
  // "debugging this browser" bar goes away with the session (D-35).
  const owned = new Set(session.ownedTabIds);
  if (session.activeTabId !== null) owned.add(session.activeTabId);
  for (const tabId of owned) void detachDebugger(tabId);
  // Don't close tabs — user might want to keep them. Just ungroup them.
  if (session.tabGroupId !== null) {
    chrome.tabs.query({ groupId: session.tabGroupId }, (groupTabs) => {
      const ids = groupTabs.map((t) => t.id).filter((id): id is number => typeof id === 'number');
      for (const id of ids) if (!owned.has(id)) void detachDebugger(id);
      if (ids.length > 0) chrome.tabs.ungroup(ids as [number, ...number[]]).catch(() => {});
    });
  }
  for (const [id, approval] of approvals) {
    if (approval.sessionId === sessionId) {
      approvals.delete(id);
      approval.waiters.forEach((wake) => wake());
    }
  }
  for (const [docId, owner] of clearedChallenges) {
    if (owner === sessionId) clearedChallenges.delete(docId);
  }
  for (const [actionId, controller] of inflight) {
    if (actionId.startsWith(`${sessionId}-`)) controller.abort();
  }
  addLog({ source: 'system', session: sessionId, action: `Agent "${session.name}" disconnected`, status: 'pending' });
}

const TAB_GROUP_COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const;

function pickColor(index: number): typeof TAB_GROUP_COLORS[number] {
  return TAB_GROUP_COLORS[index % TAB_GROUP_COLORS.length];
}

function tabBelongs(session: AgentSession, tab: chrome.tabs.Tab): boolean {
  return session.tabGroupId !== null
    ? tab.groupId === session.tabGroupId
    : tab.id !== undefined && session.ownedTabIds.has(tab.id);
}

/** Get the active tab for a session (must be in the session's tab group) */
async function getSessionTab(session: AgentSession): Promise<number | null> {
  if (session.activeTabId) {
    try {
      const tab = await chrome.tabs.get(session.activeTabId);
      if (tabBelongs(session, tab)) return session.activeTabId;
    } catch {
      session.ownedTabIds.delete(session.activeTabId);
    }
  }

  if (session.tabGroupId !== null) {
    const [groupTab] = await chrome.tabs.query({ groupId: session.tabGroupId });
    if (groupTab?.id) {
      session.activeTabId = groupTab.id;
      return groupTab.id;
    }
  } else {
    for (const tabId of session.ownedTabIds) {
      try {
        await chrome.tabs.get(tabId);
        session.activeTabId = tabId;
        return tabId;
      } catch {
        session.ownedTabIds.delete(tabId);
      }
    }
  }

  // No tab exists — create one on demand
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  if (!tab.id) return null;
  await adoptTab(session, tab.id);
  session.activeTabId = tab.id;
  return tab.id;
}

async function adoptTab(session: AgentSession, tabId: number): Promise<void> {
  session.ownedTabIds.add(tabId);
  if (session.tabGroupId !== null) {
    try {
      await chrome.tabs.group({ tabIds: [tabId], groupId: session.tabGroupId });
      return;
    } catch {
      // Chrome deletes a group when its last tab closes. Grouping into the old
      // id then fails, the tab never "belongs", and every later call would open
      // yet another blank tab (defect D-20). Start a fresh group instead.
      session.tabGroupId = null;
    }
  }
  try {
    session.tabGroupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(session.tabGroupId, {
      title: session.name,
      color: pickColor(sessions.size),
      collapsed: false,
    });
    persistSessions();
  } catch {
    // Tab groups unavailable — ownedTabIds still isolates the session.
  }
}

// ─── Approvals (consequential actions): src/background/approvals.ts ───────────

const { approvals, approvalsFor, makeApprover, decideApproval } = createApprovals({ addLog, broadcastState });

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
  if (/password|passcode|\bpwd\b|\bpin\b/.test(kind)) return 'password';
  if (/one[-\s]?time|\botp\b|2fa|\bmfa\b|verification code|security code/.test(kind)) return 'one-time code';
  if (/card|\bcvv\b|\bcvc\b|\bcsc\b/.test(kind)) return 'card number';
  return '';
}

function sensitivePrompt(token: string): string {
  const noun = sensitiveNoun(token);
  return noun
    ? `Please type your ${noun} in the highlighted field, then press Done.`
    : 'Please fill in the highlighted field, then press Done.';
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
  if (tab) {
    // The agent's own layer stands down; the person's prompt takes its place.
    indicator(tab, 'hide');
    cursor(tab, 'hide');
    void detachDebugger(tab);
    drawPrompt(session);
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

async function handlePause(message: AgentAction, session: AgentSession): Promise<void> {
  const text = String(message.params?.message ?? '').slice(0, 500) || 'The agent needs you to take over this tab.';
  const tabId = await getSessionTab(session);
  const pauseId = await beginHandoff(session, { kind: 'pause', message: text, prompt: text }, tabId);
  reply(session.id, completed(message.id, 'Paused. The user has been asked to take over — on the page, in the side panel and in a notification.', {
    state: 'needs_user',
    payload: { pauseId },
    nextAction: 'Call task_resume (it waits up to 20 s per call) until the user presses Done, then continue.',
  }));
}

async function handleResume(message: AgentAction, session: AgentSession, signal: AbortSignal): Promise<void> {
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
  if (!pause.done) {
    reply(session.id, completed(message.id, 'Still waiting for the user.', {
      state: 'needs_user',
      payload: { pauseId: pause.id },
      nextAction: 'Call task_resume again.',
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
    clearedChallenges.set(pause.docId, session.id);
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

// ─── Per-tab locking ─────────────────────────────────────────────────────────

async function withTabLock<T>(tabId: number, sessionId: string, run: () => Promise<T>): Promise<T | 'busy'> {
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

// ─── Message Handling ────────────────────────────────────────────────────────

async function handleBridgeMessage(message: AgentMessage): Promise<void> {
  if (message.type === 'ping') {
    send({ type: 'pong' } as ExtensionMessage);
    return;
  }

  if (message.type === 'session_start') {
    await createSession(message.session, message.name);
    broadcastState();
    return;
  }

  if (message.type === 'session_end') {
    const session = sessions.get(message.session);
    if (session) {
      cleanupSession(message.session, session);
      sessions.delete(message.session);
      broadcastState();
    }
    return;
  }

  if (message.type === 'session_update') {
    const session = sessions.get(message.session);
    if (session) {
      session.name = message.name;
      if (session.tabGroupId !== null) {
        chrome.tabGroups.update(session.tabGroupId, { title: message.name }).catch(() => {});
      }
      addLog({ source: 'system', session: message.session, action: `Session renamed to "${message.name}"`, status: 'success' });
      broadcastState();
    }
    return;
  }

  if (message.type === 'cancel') {
    // Ids are "<session>-<n>"; a session can only cancel its own actions.
    if (message.id.startsWith(`${message.session}-`)) inflight.get(message.id)?.abort();
    return;
  }

  if (message.type !== 'action') return;

  const sessionId = message.session;
  const session = sessions.get(sessionId);
  if (!session) {
    reply(sessionId, failed(message.id, 'BRIDGE_DISCONNECTED', `Unknown session: ${sessionId}`));
    return;
  }

  const controller = new AbortController();
  inflight.set(message.id, controller);
  // No idle detach while this call runs on the tab; its countdown starts when the call ends (D-35).
  const heldTab = session.activeTabId;
  if (heldTab !== null) holdDebugger(heldTab);
  try {
    await routeAction(message, session, controller.signal);
  } catch (err) {
    reply(sessionId, failed(message.id, 'INTERNAL', err instanceof Error ? err.message : String(err)));
  } finally {
    inflight.delete(message.id);
    if (heldTab !== null) releaseDebugger(heldTab);
  }
}

async function routeAction(message: AgentAction, session: AgentSession, signal: AbortSignal): Promise<void> {
  const sessionId = session.id;
  const params = message.params ?? {};

  if (message.action === 'resume') {
    await handleResume(message, session, signal);
    return;
  }

  if (message.action === 'status') {
    const tabId = session.activeTabId;
    let tab: chrome.tabs.Tab | null = null;
    if (tabId) tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.url ?? '';
    reply(sessionId, completed(message.id, 'Browser extension connected.', {
      payload: {
        extension: { connected: true, version: chrome.runtime.getManifest().version },
        session: {
          controlMode: session.controlMode,
          paused: Boolean(session.pause),
          pendingApprovals: approvalsFor(sessionId).length,
        },
        tab: tab
          ? {
              id: tab.id,
              supported: /^https?:/.test(url),
              ...(params.includeTab ? { url, title: tab.title ?? '' } : {}),
            }
          : null,
      },
    }));
    return;
  }

  // A batch finished: one desktop notification with counts only (the bridge
  // composes it; no values or page content). Allowed while the person has control.
  if (message.action === 'notify') {
    const clipped = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');
    notify(`run-${sessionId}-${Date.now()}`, clipped(params.title, 80) || 'BrowserZap', clipped(params.message, 160));
    reply(sessionId, completed(message.id, 'Notified.', {}));
    return;
  }

  if (session.controlMode === 'user' && message.action !== 'pause') {
    reply(sessionId, failed(message.id, 'USER_ACTION_REQUIRED',
      'The user currently has control of this session.', {
        nextAction: session.pause ? 'Call task_resume to wait for the user.' : 'Wait for the user to hand control back.',
      }));
    return;
  }

  if (message.action === 'pause') {
    await handlePause(message, session);
    return;
  }

  if (message.action === 'new_tab') {
    const requestedUrl = typeof params.url === 'string' ? params.url : 'about:blank';
    if (requestedUrl !== 'about:blank' && !isSafeUrl(requestedUrl)) {
      reply(sessionId, failed(message.id, 'POLICY_BLOCKED', 'Only http and https URLs are allowed.'));
      return;
    }
    const tab = await chrome.tabs.create({ url: requestedUrl, active: false });
    if (tab.id) await adoptTab(session, tab.id);
    session.activeTabId = tab.id ?? null;
    session.tabNotice = null;
    addLog({ source: 'ai', session: sessionId, action: 'new_tab', status: 'success' });
    reply(sessionId, completed(message.id, 'Opened a new tab in this session.', { payload: { tabId: tab.id } }));
    broadcastState();
    return;
  }

  if (message.action === 'list_tabs') {
    const allTabs = await chrome.tabs.query({});
    const sessionTabs = allTabs.filter((t) => tabBelongs(session, t));
    reply(sessionId, completed(message.id, `${sessionTabs.length} tab(s) in this session.`, {
      payload: {
        tabs: sessionTabs.map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.id === session.activeTabId })),
      },
    }));
    return;
  }

  if (message.action === 'switch_tab') {
    const tabId = Number(params.tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !tabBelongs(session, tab)) {
      reply(sessionId, failed(message.id, 'PERMISSION_REQUIRED', 'That tab does not belong to this session.'));
      return;
    }
    session.activeTabId = tabId;
    session.tabNotice = null;
    await chrome.tabs.update(tabId, { active: true });
    reply(sessionId, completed(message.id, `Switched to tab ${tabId}.`, {}, { url: tab.url ?? '', title: tab.title ?? '', tabId }));
    return;
  }

  if (!isPageAction(message.action)) {
    reply(sessionId, failed(message.id, 'INVALID_ARGUMENT', `Unknown action: ${message.action}`));
    return;
  }

  // The tab the agent was using went away or was swapped under it. Say so once
  // instead of acting on a page the agent never chose. Navigating is an explicit
  // choice of page, so it may proceed.
  if (session.tabNotice && message.action !== 'navigate') {
    const notice = session.tabNotice;
    session.tabNotice = null;
    reply(sessionId, failed(message.id, 'NO_ACTIVE_TAB', `${notice} Nothing was done.`, {
      nextAction: 'Call browser_list_tabs and browser_switch_tab, or browser_navigate / browser_new_tab, then page_inspect before acting.',
    }));
    return;
  }
  session.tabNotice = null;

  const tabId = await getSessionTab(session);
  if (!tabId) {
    reply(sessionId, failed(message.id, 'NO_ACTIVE_TAB', 'No tab is available for this session.'));
    return;
  }

  const logEntry = addLog({
    source: 'ai',
    session: sessionId,
    action: message.action,
    details: redactParams(message.action, params),
    status: 'pending',
  });

  const allowed = Array.isArray(params.allowedOrigins) && params.allowedOrigins.length
    ? (params.allowedOrigins as unknown[]).filter((o): o is string => typeof o === 'string')
    : null;
  const ctx: ActionContext = {
    tabId,
    signal,
    allowedOrigins: allowed,
    approve: makeApprover(session, signal),
    challengeCleared: (docId) => clearedChallenges.get(docId) === sessionId,
  };

  // The person watching this tab sees that an agent is acting on it, and where.
  // Both stay up for the whole call and linger briefly once the session goes
  // idle. A screenshot is the exception: it must show the page and nothing of
  // ours, so they stay down until the next action draws them again.
  const drawing = message.action !== 'screenshot';
  if (drawing) indicator(tabId, 'show');
  let result: ActionResult | 'busy';
  try {
    result = await withTabLock(tabId, sessionId, () => executeAction(message, ctx));
  } finally {
    if (drawing) {
      if (session.controlMode === 'user') {
        indicator(tabId, 'hide');
        cursor(tabId, 'hide');
      } else {
        indicator(tabId, 'idle');
        cursor(tabId, 'idle');
      }
    }
  }
  if (result === 'busy') {
    logEntry.status = 'error';
    reply(sessionId, failed(message.id, 'TAB_BUSY', 'Another agent session is acting on this tab.'));
    broadcastState();
    return;
  }
  // A refused sensitive fill is not the end of the agent's job: it is the
  // person's turn. Start the same hand-off task_pause uses, and tell the agent
  // exactly what to do next — never what was offered as the value.
  if (!result.success && result.code === 'USER_ACTION_REQUIRED' && message.action === 'fill') {
    await handOffSensitive(session, tabId, result);
  }
  logEntry.status = result.success ? 'success' : 'error';
  reply(sessionId, result);
  broadcastState();
}

/**
 * The person, not the agent, types into a sensitive field. Before this the
 * refusal was silent: the agent moved on and the page showed nothing. Now the
 * same hand-off as task_pause starts, with wording for the kind of field.
 */
async function handOffSensitive(session: AgentSession, tabId: number, result: ActionResult): Promise<void> {
  const data = result.data;
  const field = data?.target as { ref?: string; role?: string; name?: string } | undefined;
  // No field (a verification-page refusal) or a hand-off already open: leave it.
  if (!data || !field?.name || session.pause) return;
  // The built-in side-panel workflow runner is not an agent: its run already
  // stops at that step and tells the person in the panel ("Do step 2 yourself"),
  // and its Continue has to stay usable (docs/WORKFLOWS.md, ADR-008).
  if (session.id === PANEL_SESSION_ID) return;
  const prompt = sensitivePrompt(typeof data.sensitive === 'string' ? data.sensitive : '');
  const pauseId = await beginHandoff(session, { kind: 'sensitive', message: prompt, prompt, field }, tabId);
  Object.assign(data, {
    state: 'needs_user',
    pauseId,
    nextAction: 'The user has been asked to type it. Call task_resume (waits up to 20 s per call) until they press Done, then continue.',
  });
}

// ─── Tab Tracking ────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    for (const session of sessions.values()) {
      if (session.tabGroupId !== null && tab.groupId === session.tabGroupId) {
        if (session.activeTabId !== null && session.activeTabId !== activeInfo.tabId) {
          session.tabNotice = `The session tab changed: another tab in this session's group (${tab.url || 'a new tab'}) became active.`;
        }
        session.activeTabId = activeInfo.tabId;
        break;
      }
    }
  } catch {}
  // A prompt that was drawn into a background tab is put on screen the moment
  // the person brings that tab forward.
  for (const session of sessions.values()) {
    if (session.activeTabId === activeInfo.tabId && session.pause && !session.pause.done) drawPrompt(session);
  }
  broadcastState();
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  workflowPanel?.onTabUpdated(tabId, info);
  // A login redirect is the normal end of a password hand-off: the document is
  // replaced, and everything drawn on the old one is gone. While the hand-off
  // is still open the prompt is drawn again on the new document.
  if (info.status !== 'complete') return;
  for (const session of sessions.values()) {
    if (session.activeTabId === tabId && session.pause && !session.pause.done) drawPrompt(session);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  workflowPanel?.onTabRemoved(tabId);
  markDetached(tabId);
  for (const session of sessions.values()) {
    session.ownedTabIds.delete(tabId);
    if (session.activeTabId === tabId) {
      session.activeTabId = null;
      session.tabNotice = 'The tab this session was acting on was closed.';
    }
  }
});

// ─── Side Panel Communication ────────────────────────────────────────────────

let broadcastPending = false;

/**
 * Push state to the side panel, at most once per task. Every action logged
 * twice and then broadcast again, and each broadcast serialised the whole
 * activity log (up to 200 entries) — three copies per tool call.
 */
function broadcastState(): void {
  if (broadcastPending) return;
  broadcastPending = true;
  setTimeout(() => {
    broadcastPending = false;
    chrome.runtime.sendMessage({
      source: 'background',
      type: 'state_update',
      data: getState(),
    }).catch(() => {});
  }, 0);
}

// The open side panel holds a port; that keeps the service worker alive while
// the user is watching. The bridge WebSocket keepalive covers the rest.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel-keepalive') return;
  port.onDisconnect.addListener(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // The page engine reports the person's own actions while recording; only
  // from our own extension, and only the recorded tab is listened to.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-recorder') {
    workflowPanel?.onRecorderMessage(message, sender.tab?.id);
    return false;
  }
  // The person pressed Stop on the page's own "agent in control" indicator.
  // The page engine forwards only a trusted click (a script's click has
  // isTrusted false), and only from the tab the session is acting on.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-control') {
    const tabId = sender.tab?.id;
    const session = tabId === undefined ? undefined : Array.from(sessions.values())
      .find((candidate) => candidate.activeTabId === tabId || candidate.ownedTabIds.has(tabId));
    if (message.type === 'stop' && session) {
      takeControl(session, 'Stopped from the page');
      addLog({ source: 'user', session: session.id, action: 'Stopped from the page', status: 'success' });
    }
    return false;
  }
  // The person pressed Done on the page's hand-off prompt. Same rules as Stop:
  // a trusted click only, from the tab of the session whose hand-off is open.
  // It hands control back on exactly the side panel's path.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-handoff') {
    const tabId = sender.tab?.id;
    const session = tabId === undefined ? undefined : Array.from(sessions.values())
      .find((candidate) => candidate.activeTabId === tabId || candidate.ownedTabIds.has(tabId));
    if (message.type === 'done' && session?.pause && !session.pause.done && session.pause.id === message.pauseId) {
      session.controlMode = 'collaborative';
      handBack(session, null);
      addLog({ source: 'user', session: session.id, action: 'Done on the page — control handed back', status: 'success' });
    }
    return false;
  }
  // Only our own side panel may drive control state.
  if (sender.id !== chrome.runtime.id || message?.source !== 'sidepanel') return false;

  switch (message.type) {
    case 'get_state':
      sendResponse(getState());
      break;

    case 'connect':
      if (message.port) bridge.setPort(message.port);
      bridge.connect();
      sendResponse({ ok: true });
      break;

    case 'set_profile_label': {
      // The person names this Chrome profile so an agent can tell "Work" from
      // "Personal" when both are connected (docs/MULTI_PROFILE.md).
      const label = typeof message.label === 'string' ? message.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '';
      Promise.all([chrome.storage.local.set({ bz_profile_label: label }), getInstanceId(), chrome.storage.local.get(['bridgeToken'])])
        .then(([, instanceId, stored]) => {
          bridge.setIdentity({ browser: 'chrome', instanceId, token: typeof stored.bridgeToken === 'string' ? stored.bridgeToken : '', label: label || undefined });
          if (label) bridge.send({ type: 'profile_update', label });
          if (bridge.profileInfo && label) bridge.profileInfo.label = label;
          addLog({ source: 'user', action: label ? `Profile named "${label}"` : 'Profile name cleared', status: 'success' });
          broadcastState();
          sendResponse({ ok: true });
        });
      return true;
    }

    case 'set_token': {
      // The user pastes the pairing token produced by
      //   npm run bridge -- --print-token
      // We store it and reconnect. The value is never logged and never echoed
      // back to the side panel.
      const token = typeof message.token === 'string' ? message.token.trim() : '';
      getInstanceId().then(async (instanceId) => {
        await chrome.storage.local.set({ bridgeToken: token });
        const { bz_profile_label: label } = await chrome.storage.local.get(['bz_profile_label']);
        bridge.setIdentity({ browser: 'chrome', instanceId, token, label: typeof label === 'string' ? label : undefined });
        authorizationError = null;
        addLog({
          source: 'user',
          action: token ? 'Pairing token saved' : 'Pairing token cleared',
          status: 'success',
        });
        bridge.reconnect();
        broadcastState();
        sendResponse({ ok: true });
      });
      return true;
    }

    case 'disconnect':
      bridge.disconnect();
      sendResponse({ ok: true });
      break;

    case 'panel':
      workflowPanel?.request(String(message.op), (message.args ?? {}) as Record<string, unknown>).then(sendResponse);
      return true;

    case 'record_start':
      workflowPanel?.startRecording(Number(message.tabId)).then(sendResponse);
      return true;

    case 'record_stop':
      workflowPanel?.stopRecording().then(() => sendResponse({ ok: true }));
      return true;

    case 'record_discard':
      workflowPanel?.discardRecording();
      sendResponse({ ok: true });
      break;

    case 'record_remove_step':
      workflowPanel?.removeStep(Number(message.index));
      sendResponse({ ok: true });
      break;

    case 'record_save':
      workflowPanel?.saveRecording(String(message.name ?? ''), String(message.description ?? ''), message.keepValues === true, message.overwrite === true)
        .then(sendResponse);
      return true;

    case 'decide_approval': {
      decideApproval(String(message.sessionId), String(message.approvalId), message.approve === true);
      // The decision ends the question; the ring around that element goes too.
      const waiting = sessions.get(String(message.sessionId));
      if (waiting?.activeTabId != null) indicator(waiting.activeTabId, 'ringHide');
      sendResponse({ ok: true });
      break;
    }

    case 'set_control_mode': {
      const sessionId = message.sessionId as string;
      const newMode = message.data as ControlMode;
      const session = sessions.get(sessionId);
      if (!session || !['ai', 'user', 'collaborative'].includes(newMode)) break;

      const oldMode = session.controlMode;
      session.controlMode = newMode;

      // User handing back control: the same path the page's Done button takes.
      if (oldMode === 'user' && newMode !== 'user') {
        handBack(session, typeof message.userMessage === 'string' ? message.userMessage.slice(0, 500) : null);
      }

      // User taking control: stop anything this session is doing right now.
      if (newMode === 'user' && oldMode !== 'user') {
        takeControl(session, 'User took control');
      }

      addLog({ source: 'user', session: sessionId, action: `Control: ${newMode}`, status: 'success' });
      broadcastState();
      sendResponse({ ok: true });
      break;
    }
  }

  return false;
});

// ─── Extension Icon → Open Side Panel ────────────────────────────────────────

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ─── Startup ─────────────────────────────────────────────────────────────────

Promise.all([
  chrome.storage.local.get(['bridgePort', 'bridgeToken', 'bz_profile_label']),
  getInstanceId(),
]).then(([storage, instanceId]) => {
  if (typeof storage.bridgePort === 'number') {
    bridge.setPort(storage.bridgePort as number);
  }
  bridge.setIdentity({
    browser: 'chrome',
    instanceId,
    token: typeof storage.bridgeToken === 'string' ? storage.bridgeToken : '',
    label: typeof storage.bz_profile_label === 'string' ? storage.bz_profile_label : undefined,
  });
  bridge.connect();
});

console.log('[BrowserZap] Background service worker started');
