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
import { LIMITS } from '../types/limits';
import {
  clearUserDetached,
  completed,
  executeAction,
  failed,
  isPageAction,
  markDetached,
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
import { getInstanceId } from '../utils/instance-id';

// ─── State ───────────────────────────────────────────────────────────────────

const sessions = new Map<string, AgentSession>();
const actionLog: ActionLogEntry[] = [];

let conflictReason: string | null = null;
let authorizationError: string | null = null;
let versionError: string | null = null;

const APPROVAL_TTL_MS = 5 * 60_000;
const RESUME_MAX_WAIT_MS = 20_000;

interface ApprovalRecord extends PendingApproval {
  sessionId: string;
  fingerprint: string;
  waiters: Array<() => void>;
}

const approvals = new Map<string, ApprovalRecord>();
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
    conflictReason,
    authorizationError,
    versionError,
    paired: bridge.isPaired,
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
    onStatusChange: (status, reason) => {
      const wasConnected = getState().connected;
      const isConnected = status === 'connected';

      conflictReason = status === 'conflict' ? (reason ?? 'Port already claimed by another extension') : null;
      authorizationError = status === 'unauthorized'
        ? 'Not paired with the BrowserZap bridge. Open the side panel and paste the pairing token.'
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
        chrome.storage.local.remove('obc_sessions').catch(() => {});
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

// ─── Session Management ──────────────────────────────────────────────────────

async function createSession(sessionId: string, name: string): Promise<void> {
  if (sessions.has(sessionId)) return;

  // Try to reclaim an existing tab group from a previous service worker lifecycle
  let tabGroupId: number | null = null;
  let activeTabId: number | null = null;
  const ownedTabIds = new Set<number>();

  try {
    const stored = await chrome.storage.local.get(['obc_sessions']);
    const sessionMap = stored.obc_sessions as Record<string, { tabGroupId: number | null }> | undefined;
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

/** Persist session→tabGroup mapping so we can reclaim groups after service worker restart */
function persistSessions(): void {
  const data: Record<string, { tabGroupId: number | null }> = {};
  for (const [id, session] of sessions) {
    data[id] = { tabGroupId: session.tabGroupId };
  }
  chrome.storage.local.set({ obc_sessions: data }).catch(() => {});
}

function cleanupSession(sessionId: string, session: AgentSession): void {
  // Don't close tabs — user might want to keep them. Just ungroup them.
  if (session.tabGroupId !== null) {
    chrome.tabs.query({ groupId: session.tabGroupId }, (groupTabs) => {
      const ids = groupTabs.map((t) => t.id).filter((id): id is number => typeof id === 'number');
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

// ─── Approvals (consequential actions) ───────────────────────────────────────

function approvalsFor(sessionId: string): PendingApproval[] {
  const now = Date.now();
  const out: PendingApproval[] = [];
  for (const [id, a] of approvals) {
    if (a.expiresAt < now) {
      approvals.delete(id);
      a.waiters.splice(0).forEach((wake) => wake());
      chrome.notifications.clear(`approval-${id}`).catch(() => {});
      continue;
    }
    if (a.sessionId === sessionId && a.status === 'pending') {
      out.push({ id: a.id, summary: a.summary, risk: a.risk, origin: a.origin, status: a.status, expiresAt: a.expiresAt });
    }
  }
  return out;
}

function waitFor(list: Array<() => void>, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    list.push(done);
  });
}

function makeApprover(session: AgentSession, signal: AbortSignal) {
  return async (request: ApprovalRequest, approvalId?: string): Promise<ApprovalDecision> => {
    const existing = approvalId ? approvals.get(approvalId) : undefined;
    if (existing && existing.sessionId === session.id && existing.expiresAt > Date.now()) {
      // An approval is bound to the exact element and site the user saw.
      if (existing.fingerprint !== request.fingerprint || existing.origin !== request.origin) {
        approvals.delete(existing.id);
        return { status: 'denied', approvalId: existing.id };
      }
      if (existing.status === 'pending') {
        await waitFor(existing.waiters, LIMITS.APPROVAL_HOLD_MS, signal);
      }
      if (existing.status === 'approved') {
        approvals.delete(existing.id); // single use
        addLog({ source: 'user', session: session.id, action: 'Approved', details: existing.summary, status: 'success' });
        return { status: 'approved' };
      }
      if (existing.status === 'denied') {
        approvals.delete(existing.id);
        return { status: 'denied', approvalId: existing.id };
      }
      return { status: 'pending', approvalId: existing.id };
    }

    // A new request supersedes this session's older pending ones: the agent has
    // moved on, and a stale prompt left in the panel could be approved by
    // mistake in place of the one the user is reading about.
    for (const [oldId, old] of approvals) {
      if (old.sessionId === session.id && old.status === 'pending') {
        approvals.delete(oldId);
        old.waiters.splice(0).forEach((wake) => wake());
        chrome.notifications.clear(`approval-${oldId}`).catch(() => {});
      }
    }

    const id = crypto.randomUUID();
    approvals.set(id, {
      id,
      sessionId: session.id,
      fingerprint: request.fingerprint,
      origin: request.origin,
      summary: request.summary,
      risk: request.risk,
      status: 'pending',
      expiresAt: Date.now() + APPROVAL_TTL_MS,
      waiters: [],
    });
    notify(`approval-${id}`, `${session.name} wants to act`, `${request.summary} — approve or deny in the BrowserZap side panel.`);
    addLog({ source: 'ai', session: session.id, action: 'Needs approval', details: request.summary, status: 'pending' });
    broadcastState();
    return { status: 'pending', approvalId: id };
  };
}

function decideApproval(sessionId: string, approvalId: string, approve: boolean): void {
  const record = approvals.get(approvalId);
  if (!record || record.sessionId !== sessionId || record.status !== 'pending') return;
  record.status = approve ? 'approved' : 'denied';
  if (!approve) {
    addLog({ source: 'user', session: sessionId, action: 'Denied', details: record.summary, status: 'error' });
  }
  record.waiters.splice(0).forEach((wake) => wake());
  chrome.notifications.clear(`approval-${approvalId}`).catch(() => {});
  broadcastState();
}

function notify(id: string, title: string, message: string): void {
  try {
    chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title, message });
  } catch {
    // Notifications are a convenience; the side panel is the source of truth.
  }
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

async function handlePause(message: AgentAction, session: AgentSession): Promise<void> {
  const text = String(message.params?.message ?? '').slice(0, 500) || 'The agent needs you to take over this tab.';
  const tabId = await getSessionTab(session);
  const where = tabId ? await currentDocId(tabId) : { docId: null, url: '' };
  const pauseId = crypto.randomUUID();
  session.pause = { id: pauseId, message: text, docId: where.docId, url: where.url, done: false, userMessage: null };
  session.pendingUserAction = text;
  session.controlMode = 'user';
  if (tabId) chrome.tabs.update(tabId, { active: true }).catch(() => {});
  notify(`user-action-${session.id}`, `${session.name} needs your help`, text);
  addLog({ source: 'ai', session: session.id, action: 'pause', details: text.slice(0, 120), status: 'pending' });
  broadcastState();
  reply(session.id, completed(message.id, 'Paused. The user has been asked to take over in the BrowserZap side panel.', {
    state: 'needs_user',
    payload: { pauseId },
    nextAction: 'Call task_resume (it waits up to 20 s per call) until the user hands control back.',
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
  session.pause = null;
  pauseWaiters.delete(pause.id);
  const userNote = pause.userMessage ? ` The user said: "${pause.userMessage}".` : '';
  reply(session.id, completed(message.id, `The user handed control back.${userNote} Inspect the page before continuing.`, {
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
  try {
    await routeAction(message, session, controller.signal);
  } catch (err) {
    reply(sessionId, failed(message.id, 'INTERNAL', err instanceof Error ? err.message : String(err)));
  } finally {
    inflight.delete(message.id);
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

  const result = await withTabLock(tabId, sessionId, () => executeAction(message, ctx));
  if (result === 'busy') {
    logEntry.status = 'error';
    reply(sessionId, failed(message.id, 'TAB_BUSY', 'Another agent session is acting on this tab.'));
    broadcastState();
    return;
  }
  logEntry.status = result.success ? 'success' : 'error';
  reply(sessionId, result);
  broadcastState();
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
  broadcastState();
});

chrome.tabs.onUpdated.addListener((tabId, info) => workflowPanel?.onTabUpdated(tabId, info));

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

    case 'set_token': {
      // The user pastes the pairing token produced by
      //   npm run bridge -- --print-token
      // We store it and reconnect. The value is never logged and never echoed
      // back to the side panel.
      const token = typeof message.token === 'string' ? message.token.trim() : '';
      getInstanceId().then(async (instanceId) => {
        await chrome.storage.local.set({ bridgeToken: token });
        bridge.setIdentity({ browser: 'chrome', instanceId, token });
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

    case 'decide_approval':
      decideApproval(String(message.sessionId), String(message.approvalId), message.approve === true);
      sendResponse({ ok: true });
      break;

    case 'set_control_mode': {
      const sessionId = message.sessionId as string;
      const newMode = message.data as ControlMode;
      const session = sessions.get(sessionId);
      if (!session || !['ai', 'user', 'collaborative'].includes(newMode)) break;

      const oldMode = session.controlMode;
      session.controlMode = newMode;

      // User handing back control
      if (oldMode === 'user' && newMode !== 'user') {
        clearUserDetached();
        if (session.pause && !session.pause.done) {
          session.pause.done = true;
          session.pause.userMessage = typeof message.userMessage === 'string' ? message.userMessage.slice(0, 500) : null;
          pauseWaiters.get(session.pause.id)?.splice(0).forEach((wake) => wake());
        }
        session.pendingUserAction = null;
        send({
          type: 'event',
          event: 'user_done',
          session: sessionId,
          data: { message: '' },
        } as ExtensionMessage);
      }

      // User taking control: stop anything this session is doing right now.
      if (newMode === 'user' && oldMode !== 'user') {
        for (const [actionId, controller] of inflight) {
          if (actionId.startsWith(`${sessionId}-`)) controller.abort();
        }
        send({
          type: 'event',
          event: 'user_handoff',
          session: sessionId,
          data: { message: 'User took control' },
        } as ExtensionMessage);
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
  chrome.storage.local.get(['bridgePort', 'bridgeToken']),
  getInstanceId(),
]).then(([storage, instanceId]) => {
  if (typeof storage.bridgePort === 'number') {
    bridge.setPort(storage.bridgePort as number);
  }
  bridge.setIdentity({
    browser: 'chrome',
    instanceId,
    token: typeof storage.bridgeToken === 'string' ? storage.bridgeToken : '',
  });
  bridge.connect();
});

console.log('[BrowserZap] Background service worker started');
