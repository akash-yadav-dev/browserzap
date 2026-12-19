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

import { WebSocketBridge, isValidPort } from '../bridge/websocket-bridge';
import { PROBE_ACTIVITY_KEY, PROBE_OPT_OUT_KEY } from '../settings/probe-keys';
import { lastNativeError, requestNativeHello } from '../bridge/native-messaging';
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
  newTabRefusal,
  releaseDebugger,
  runEngine,
  BOOKKEEPING_TIMEOUT_MS,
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
  PauseState,
  PendingApproval,
  ProfileActionMessage,
  ProfileSummary,
} from '../types/protocol';
import { isSafeUrl } from '../utils/url-utils';
import { createWorkflowPanel } from './workflow-panel';
import { createStateDelta } from './state-delta';
import { setBounded } from '../utils/bounded-map';
import { createCommentMode } from './comment-mode';
import { initPanelScope, enablePanelFor, drawTabBadges } from './panel-scope';
import { createApprovals, notify, waitFor } from './approvals';
import { getInstanceId } from '../utils/instance-id';
import {
  appendTranscript, clearTranscript, closeTranscript, noteTabUrl, pruneTranscripts, readTranscript, reopenTranscript,
  replaceTranscriptTab, setHistoryDays,
} from './transcripts';
import { normalizeEntry, type TranscriptEntry } from '../utils/transcript';
import { diffTabState, type TabChanges, type TabSnapshot } from './tab-changes';
import { panelCloseAction } from './panel-release';
import { applyStyles, applyStylesEarly, forgetTabStyles, restyleTabs } from './styles';
import { STYLES_KEY } from '../styles/rules';
import { PROFILE_ALIASES_KEY, normalizeAliases } from '../settings/aliases';
import { emulationDetached, reapplyZoom, resetViewport, viewportList } from '../actions/emulation';
import { dialogIsOpen, forgetDialogs } from '../actions/dialogs';
import { createOrderedQueue } from './note-queue';
import { redactUrl } from '../actions/secret-redact';
import { holdAgentTabUrl, isAgentTabUrl } from './agent-tab-urls';

// ─── State ───────────────────────────────────────────────────────────────────

const sessions = new Map<string, AgentSession>();
const actionLog: ActionLogEntry[] = [];
/**
 * Tabs whose side panel page is open right now (its `sidepanel-tab:<id>` port).
 * Marked with the per-tab toolbar badge even before an agent connects, so a
 * person with several panels open can tell which tabs BrowserZap is on (B-03).
 * A tab group is not used: tabs must not move, and a group is the session's.
 */
const panelTabs = new Set<number>();

let conflictReason: string | null = null;
/**
 * The connected profiles/builds the bridge last reported (B-05). Two distinct
 * extension ids mean a store build and a developer build both running; the
 * panel warns and says to turn one off.
 */
let connectedProfiles: ProfileSummary[] = [];
/**
 * The other names an agent may match for this Chrome profile beside its label
 * (B1). Sent in the hello and in every profile_update, so a rename and an alias
 * change travel together and the bridge stores both.
 */
let profileAliases: string[] = [];
let authorizationError: string | null = null;
let versionError: string | null = null;
/** null until the native messaging host has answered once; false means `browserzap setup` is needed. */
let nativeHostAvailable: boolean | null = null;

const RESUME_MAX_WAIT_MS = 20_000;

/**
 * What the agent is doing right now, for the one-line status in the side panel
 * ("● Claude is working: Clicking “Submit”"). Set when an action arrives, cleared
 * when it answers, so the panel never spins while nothing is happening. The text
 * never contains a typed value (redactParams rules).
 */
let activity: { sessionId: string; text: string; since: number } | null = null;

/** A short present-tense description of an action, or null when it is not worth showing. */
function describeActivity(action: string, params: Record<string, unknown> | undefined): string | null {
  const target = params?.target as Record<string, unknown> | undefined;
  const name = target ? String(target.name ?? target.label ?? target.ref ?? target.text ?? target.role ?? '') : '';
  const what = name ? ` “${name.slice(0, 40)}”` : '';
  const words: Record<string, string> = {
    inspect: 'Reading the page',
    click: `Clicking${what}`,
    fill: `Typing${what}`,
    select_option: `Choosing${what}`,
    wait_for: 'Waiting for the page',
    navigate: params?.history === 'back' ? 'Going back'
      : params?.history === 'forward' ? 'Going forward'
        : params?.history === 'reload' ? 'Reloading the page' : 'Opening a page',
    screenshot: 'Taking a screenshot',
    upload: `Attaching a file${what}`,
    press_key: 'Pressing a key',
    drag: 'Dragging',
    select_text: 'Selecting text',
    scroll: 'Scrolling',
    new_tab: 'Opening a tab',
    close_tab: 'Closing a tab',
    say: 'Answering you',
    style_apply: 'Changing the page style',
    style_list: 'Reading style fixes',
    style_remove: 'Removing a style fix',
    viewport: 'Changing the view',
    measure: `Measuring${what}`,
    check: 'Checking the page',
    // 0.9.1
    request_detail: 'Reading one request',
    streams: 'Reading the media streams',
    har: 'Collecting the network log',
    dialogs: 'Looking at a dialog',
    emulate: params?.device ? `Emulating ${String(params.device).slice(0, 40)}` : 'Changing the emulation',
    styles: 'Reading the stylesheets',
    storage: 'Reading site storage',
  };
  return (words[action] ?? null)?.slice(0, 80) || null;
}

function setActivity(sessionId: string, text: string): void {
  if (activity && activity.sessionId === sessionId && activity.text === text) return;
  activity = { sessionId, text, since: Date.now() };
  broadcastState();
}

function clearActivity(sessionId: string): void {
  if (activity?.sessionId !== sessionId) return;
  activity = null;
  broadcastState();
}

/** The bridge's built-in session that runs workflows from the side panel (ADR-008). */
const PANEL_SESSION_ID = 'panel';

const pauseWaiters = new Map<string, Array<() => void>>();
/**
 * Documents where the user completed a verification handoff (docId → session). Dropped when the session ends; the cap
 * is for a session that keeps going (the oldest document is asked about again, which costs the person one more check).
 */
const clearedChallenges = new Map<string, string>();
const MAX_CLEARED_CHALLENGES = 200;
/**
 * In-flight actions, for cancellation, with the session that sent each. Session ids may contain "-", so "<session>-" is
 * not enough to tell whose call an id is: session `a` is a prefix of session `a-b`'s ids (C5). Compare the session.
 */
const inflight = new Map<string, { controller: AbortController; session: string }>();
/** One action at a time per tab; a second session gets TAB_BUSY. */
const tabLocks = new Map<number, { session: string; tail: Promise<void> }>();

function getState(): ExtensionState {
  return {
    connected: bridge.status === 'connected',
    sessions: Array.from(sessions.values()).map(({ ownedTabIds: _, ...rest }) => ({
      ...rest,
      approvals: approvalsFor(rest.id),
      ownedTabIds: new Set<number>(),
      // The side panel shows a session only in the panels of its own tabs.
      tabIds: [...sessions.get(rest.id)!.ownedTabIds],
      workspaceGroups: sessions.get(rest.id)!.workspaceGroups ?? [],
    })),
    actionLog,
    activity,
    sharedTabs: [...sharedTabs],
    profile: bridge.status === 'connected' && bridge.profileInfo
      ? { label: bridge.profileInfo.label, connected: bridge.profileInfo.connected }
      : null,
    connectedProfiles,
    conflictReason,
    authorizationError,
    versionError,
    paired: bridge.isPaired,
    bridgePort: bridge.bridgePort,
    nativeHost: nativeHostAvailable,
    nativeError: lastNativeError(),
    ...(workflowPanel?.state() ?? {}),
    comments: commentMode?.view(),
    viewports: viewportList(),
  };
}

/** Open a tab at an address we chose: it never counts as a closed tab coming back (agent-tab-urls.ts). */
function createAgentTab(url: string): Promise<chrome.tabs.Tab> {
  const release = holdAgentTabUrl(url);
  return chrome.tabs.create({ url, active: false }).finally(release);
}

/** The transcript entry for a log line: the same thing the panel shows, stored per tab (utils/transcript). */
function transcriptEntryOf(entry: ActionLogEntry): TranscriptEntry | null {
  const kind = entry.source === 'ai' ? (entry.action === 'message' ? 'agent' : 'step') : 'system';
  return normalizeEntry({ t: entry.timestamp, kind, action: entry.action, details: entry.details, session: entry.session, status: entry.status });
}

/** The built-in runner and housekeeping are not a conversation worth keeping. */
const keepOutOfHistory = (entry: ActionLogEntry) => entry.session === PANEL_SESSION_ID
  || /"(BrowserZap workflows|native host|version check)"/.test(entry.action)
  || /^(Pairing token (saved|cleared)|Bridge credentials received)/.test(entry.action);

function addLog(entry: Omit<ActionLogEntry, 'timestamp'>): ActionLogEntry {
  // The agent's own steps belong to the tab it acts in; notices about the session itself show in all its panels.
  const owner = entry.source === 'ai' && entry.session ? sessions.get(entry.session) : undefined;
  const tabId = entry.tabId ?? owner?.activeTabId ?? undefined;
  const full = { ...entry, ...(tabId != null ? { tabId } : {}), timestamp: Date.now() };
  actionLog.push(full);
  if (actionLog.length > 200) {
    actionLog.splice(0, actionLog.length - 100);
  }
  // Kept per tab so closing the panel (or Chrome) does not lose the conversation (D-0.8-7).
  if (full.tabId != null && !keepOutOfHistory(full)) {
    const kept = transcriptEntryOf(full);
    if (kept) void appendTranscript(full.tabId, kept);
  }
  broadcastState();
  return full;
}

/**
 * A target (or a drag's `onto`) as the activity log may show it: the ref the
 * agent used, or the name/label/text/role it named. A URL target is shown as its
 * origin and path only — a query string can carry a search term or a token, and
 * the log is visible in the side panel.
 */
function targetField(target: Record<string, unknown>): string | null {
  const named = target.ref ?? target.name ?? target.label ?? target.text;
  if (named !== undefined) return String(named).slice(0, 60);
  if (typeof target.href === 'string') {
    try {
      const url = new URL(target.href);
      return `${url.origin}${url.pathname}`.slice(0, 60);
    } catch {
      return '(invalid url)';
    }
  }
  return target.role === undefined ? null : String(target.role).slice(0, 60);
}

/**
 * Log-safe summary of action parameters. Values the agent types, approval ids
 * and anything not on this list are dropped — the log is visible in the side
 * panel and must never show form values (plan §7).
 *
 * Nothing outside this allowlist can reach the log, which is what keeps the
 * 0.9.1 actions clean: page_dialog's `promptText`, page_storage's `key`,
 * page_request/page_stream's `urlContains`, page_har's `save` and page_styles'
 * selectors are named by no branch below, so they are never written. A URL never
 * arrives with its query: navigate logs its origin and path, and a target that
 * is an href is reduced the same way. A page's own text is only ever the label of
 * the control the agent acted on.
 */
function redactParams(action: string, params: Record<string, unknown> | undefined): string {
  if (!params) return '';
  // A drag names its start as the target and its drop as `onto` (names only, never page text beyond the label).
  const target = (params.target ?? (action === 'drag' ? params.from : undefined)) as Record<string, unknown> | undefined;
  const parts: string[] = [];
  const onto = action === 'drag' ? params.to as Record<string, unknown> | undefined : undefined;
  if (onto) {
    const o = targetField(onto);
    if (o !== null) parts.push(`onto=${o}`);
  }
  if (target) {
    const t = targetField(target);
    if (t !== null) parts.push(`target=${t}`);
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
  // A history move names no URL: the log says which move it was, never a page value.
  if (action === 'navigate' && typeof params.history === 'string') {
    parts.push(`history=${params.history.slice(0, 20)}${params.ignoreCache === true ? ' (ignoreCache)' : ''}`);
  }
  if (action === 'fill' && typeof params.value === 'string') parts.push(`value=<${params.value.length} chars>`);
  if (action === 'press_key' && typeof params.key === 'string') parts.push(params.key);
  if (action === 'press_key' && typeof params.text === 'string') parts.push(`text=<${params.text.length} chars>`);
  if (action === 'pause' && typeof params.message === 'string') parts.push(params.message.slice(0, 120));
  // A style's CSS is never logged: only its scope, label and length.
  if (action === 'style_apply') {
    if (typeof params.scope === 'string') parts.push(`scope=${params.scope}`);
    if (typeof params.label === 'string') parts.push(`label=${params.label.slice(0, 40)}`);
    if (typeof params.css === 'string') parts.push(`css=<${params.css.length} chars>`);
  }
  if (action === 'style_remove' && typeof params.id === 'string') parts.push(`id=${params.id.slice(0, 40)}`);
  return parts.join(' ');
}

// ─── WebSocket Bridge ────────────────────────────────────────────────────────

/** Side-panel workflows: library relay and teach-by-demonstration (Phase 9). */
let workflowPanel: ReturnType<typeof createWorkflowPanel> | null = null;
let commentMode: ReturnType<typeof createCommentMode> | null = null;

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
    onProfiles: (profiles) => {
      // Set before the connected status arrives, on a reconnect. The panel reads
      // two distinct extension ids as "two copies in this browser" (B-05).
      connectedProfiles = profiles;
      broadcastState();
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
        // Bridge went down. Nothing in flight can be answered any more; each
        // session keeps its tabs for SESSION_GRACE_MS in case it comes back
        // (a bridge restart re-announces it), then ends like any other (D-38).
        connectedProfiles = [];
        for (const { controller } of inflight.values()) controller.abort();
        for (const sessionId of sessions.keys()) {
          if (orphanTimers.has(sessionId)) continue;
          orphanTimers.set(sessionId, setTimeout(() => {
            orphanTimers.delete(sessionId);
            const session = sessions.get(sessionId);
            if (!session) return;
            void cleanupSession(sessionId, session);
            sessions.delete(sessionId);
            persistSessions();
            broadcastState();
          }, LIMITS.SESSION_GRACE_MS));
        }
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
  changed: (urgent) => broadcastState(urgent),
  // A run that ended (cancelled, failed, completed) can no longer use its approval: the card goes (R2-02).
  runEnded: () => dropPendingApprovals(PANEL_SESSION_ID),
  log: (action, details, status = 'success') => { addLog({ source: 'user', action, details, status }); },
});

commentMode = createCommentMode({
  request: (op, args) => workflowPanel
    ? workflowPanel.request(op, args).then((r) => ({ ok: r.ok, data: (r as { data?: Record<string, unknown> }).data, error: r.error }))
    : Promise.resolve({ ok: false, error: { code: 'BRIDGE_DISCONNECTED', message: 'The BrowserZap bridge is not running.' } }),
  changed: () => broadcastState(),
  log: (action, details, status = 'success') => { addLog({ source: 'user', action, details, status }); },
});

function send(message: ExtensionMessage): void {
  bridge.send(message);
}

function reply(sessionId: string, result: ActionResult): void {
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

/** The person-facing "agent in control" indicator, drawn by the page engine. */
function indicator(tabId: number, phase: 'show' | 'idle' | 'hide' | 'ringHide'): void {
  // Only drawing waits for an open dialog: a hide must still land when it closes, or the border outlives the agent.
  if (phase === 'show' && dialogIsOpen(tabId)) return;
  runEngine(tabId, 'indicator', { phase }, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/**
 * The synthetic cursor: it stays parked at the last action point, idle or not,
 * until the session ends or the person takes over.
 */
function cursor(tabId: number, phase: 'idle' | 'hide'): void {
  runEngine(tabId, 'cursor', { phase }, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/** The on-page approval card ("Approve once" / "Deny") for a pending decision (K-8). */
function hideApproval(tabId: number): void {
  runEngine(tabId, 'approval', { phase: 'hide' }).catch(() => {});
}

/** Note commands run one after another per tab (C3), see createOrderedQueue. */
const orderedNote = createOrderedQueue<number>();
function queueNote(tabId: number, args: Record<string, unknown>): void {
  orderedNote(tabId, () => runEngine(tabId, 'note', args));
}

/** The short note on a tab the person keeps when the session ends (K-10). BrowserZap's own words only, never the agent's. */
function finishedNote(tabId: number): void {
  queueNote(tabId, { phase: 'show', message: 'The agent finished — this tab is yours.' });
  // No agent acts here any more: the page stops paying for change tracking (A12).
  runEngine(tabId, 'unwatch', {}, BOOKKEEPING_TIMEOUT_MS).catch(() => {});
}

/**
 * Finish the task, keep the agent (perf wave 1, A18): release this session's tabs by the session-end rules
 * (`releaseSessionTabs`), then start a fresh, empty task. The session id, its name, the MCP connection and its profile
 * binding stay; the next browser call opens a new main tab in a new group. Idempotent: nothing open is zeros.
 */
async function finishTask(session: AgentSession, options: { keepMain: boolean }, ownActionId: string): Promise<{ closed: number[]; kept: number[] }> {
  // The session's other calls still running stop first, as at session end (R1-08): a click on a tab being closed
  // must not carry on acting there.
  for (const [actionId, entry] of inflight) {
    if (actionId !== ownActionId && entry.session === session.id) entry.controller.abort();
  }
  const work = finishAndReset(session, options);
  finishing.set(session.id, work);
  try {
    return await work;
  } finally {
    if (finishing.get(session.id) === work) finishing.delete(session.id);
  }
}

/**
 * Sessions whose task is being finished. A call that arrives meanwhile waits for it, so it cannot open or adopt a tab
 * that the reset below would then forget (an orphaned tab no finish or session end would close).
 */
const finishing = new Map<string, Promise<unknown>>();

/** How long a call waits for its session's finish before it is refused (R2-07); the finish's own steps are bounded. */
const FINISH_WAIT_MS = 15_000;

/** Wait for a finish: `done`, or `cancelled` (the call's signal), or `timeout` after FINISH_WAIT_MS. */
function waitForFinish(work: Promise<unknown>, signal: AbortSignal): Promise<'done' | 'cancelled' | 'timeout'> {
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

async function finishAndReset(session: AgentSession, options: { keepMain: boolean }): Promise<{ closed: number[]; kept: number[] }> {
  const keepTabId = options.keepMain ? session.mainTabId : null;
  const released = await releaseSessionTabs(session.id, session, { keepTabId });
  // A fresh task: no tabs, no group, nothing pending. Workspaces the person joined go with the task.
  session.tabGroupId = null;
  session.activeTabId = null;
  session.mainTabId = null;
  session.ownedTabIds.clear();
  session.tabLastUsed = {};
  session.tabNotice = null;
  session.workspaceGroups = [];
  session.approvals = [];
  session.pendingUserAction = null;
  persistSessions();
  addLog({ source: 'ai', session: session.id, action: 'finish_task', status: 'success' });
  broadcastState();
  return released;
}

function finishedReply(id: string, released: { closed: number[]; kept: number[] }): ActionResult {
  const closed = released.closed.length;
  const kept = released.kept.length;
  const summary = !closed && !kept
    ? 'Task finished; nothing was open. The next browser call starts a new task.'
    : `Task finished: closed ${closed} tab(s)${kept ? `, kept ${kept} for the person (ungrouped, with a note)` : ''}. ` +
      'The next browser call starts a new task in a new tab; the profile stays selected.';
  return completed(id, summary, {
    payload: { finished: true, closed, kept, closedTabIds: released.closed, keptTabIds: released.kept },
  });
}

/**
 * The document id the engine reports for a tab, injecting the engine when the
 * document is new. `currentDocId` reads whatever engine the page already has,
 * which is nothing on a page that just replaced the one the agent worked on.
 */
async function docIdNow(tabId: number): Promise<string | null> {
  const obs = await runEngine<{ docId?: string }>(tabId, 'observe', {}).catch(() => null);
  return obs?.docId ?? null;
}

/** The on-page hand-off prompt ("Your turn") for an open pause. */
async function drawPrompt(session: AgentSession): Promise<void> {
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
function clearAgentOverlays(tabId: number, { note = true }: { note?: boolean } = {}): void {
  indicator(tabId, 'hide');
  cursor(tabId, 'hide');
  runEngine(tabId, 'handoff', { phase: 'hide' }).catch(() => {});
  hideApproval(tabId);
  if (note) hideNote(tabId);
}

function hideNote(tabId: number): void {
  queueNote(tabId, { phase: 'hide' });
}

/**
 * The user takes this session's tab: whatever it is doing is cancelled, and it
 * may not act again until they hand control back. Shared by the side panel's
 * control switch and by the Stop button drawn on the page itself, so both mean
 * exactly the same thing to the agent (CANCELLED, then USER_ACTION_REQUIRED).
 */
function takeControl(session: AgentSession, reason: string): void {
  session.controlMode = 'user';
  for (const entry of inflight.values()) {
    if (entry.session === session.id) entry.controller.abort();
  }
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
function handBack(session: AgentSession, userMessage: string | null): void {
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

// ─── Session Management ──────────────────────────────────────────────────────

async function createSession(sessionId: string, name: string): Promise<void> {
  // The same session came back within its grace period (bridge or MCP server
  // restart): it keeps its tabs.
  const orphaned = orphanTimers.get(sessionId);
  if (orphaned !== undefined) {
    clearTimeout(orphaned);
    orphanTimers.delete(sessionId);
    addLog({ source: 'system', session: sessionId, action: 'Agent reconnected', status: 'success' });
  }
  if (sessions.has(sessionId)) return;

  // Try to reclaim an existing tab group from a previous service worker lifecycle
  let tabGroupId: number | null = null;
  let activeTabId: number | null = null;
  let mainTabId: number | null = null;
  const ownedTabIds = new Set<number>();
  const workspaceGroups: number[] = [];

  try {
    const stored = await chrome.storage.local.get([SESSIONS_KEY, LEGACY_SESSIONS_KEY]);
    const sessionMap = (stored[SESSIONS_KEY] ?? stored[LEGACY_SESSIONS_KEY]) as Record<string, StoredSession> | undefined;
    const saved = sessionMap?.[sessionId];
    if (saved?.tabGroupId != null) {
      const groupTabs = await chrome.tabs.query({ groupId: saved.tabGroupId });
      if (groupTabs.length > 0) {
        tabGroupId = saved.tabGroupId;
        for (const t of groupTabs) {
          if (t.id) ownedTabIds.add(t.id);
        }
        mainTabId = saved.mainTabId != null && ownedTabIds.has(saved.mainTabId) ? saved.mainTabId : groupTabs[0].id ?? null;
        activeTabId = mainTabId;
      }
    }
    // Workspaces the person joined survive a service-worker restart with their tabs.
    for (const groupId of saved?.workspaceGroups ?? []) {
      const tabs = await chrome.tabs.query({ groupId }).catch(() => []);
      if (tabs.length === 0) continue;
      workspaceGroups.push(groupId);
      for (const t of tabs) if (t.id) ownedTabIds.add(t.id);
    }
  } catch {
    // Storage read failed — no reclaim
  }

  // The same session after a service-worker restart: the person's Stop and an open hand-off are still theirs. Read
  // before the session exists, so the first action after the restart is judged by them (SEC-H10).
  const control = await loadControl(sessionId);
  if (sessions.has(sessionId)) return;

  // Tabs are created on demand by getSessionTab, new_tab or navigate.
  const session: AgentSession = {
    id: sessionId,
    name,
    tabGroupId,
    activeTabId,
    controlMode: control?.controlMode ?? 'collaborative',
    pendingUserAction: control?.pendingUserAction ?? null,
    pause: control?.pause ?? null,
    approvals: [],
    ownedTabIds,
    mainTabId,
    tabLastUsed: {},
    workspaceGroups,
  };

  sessions.set(sessionId, session);
  persistSessions();
  addLog({ source: 'system', session: sessionId, action: `Agent "${name}" connected`, status: 'success' });
  // Panels the person already has open belong to the agent that arrives, when it is the only one.
  if (sessionId !== 'panel' && [...sessions.values()].filter((s) => s.id !== 'panel').length === 1) {
    // One after the other, so the workspace limit is checked against each join.
    void (async () => { for (const tabId of [...panelTabs]) await autoJoinOnPanelOpen(tabId); })();
  }
}

/** Storage key of the session→tab-group map; the "obc_" name came from the original project (audit AU-29). */
const SESSIONS_KEY = 'bz_sessions';
const LEGACY_SESSIONS_KEY = 'obc_sessions';

interface StoredSession { tabGroupId: number | null; mainTabId?: number | null; workspaceGroups?: number[] }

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
function persistSessions(): void {
  persisting = persisting.then(async () => {
    const stored = await chrome.storage.local.get([SESSIONS_KEY, LEGACY_SESSIONS_KEY]).catch(() => ({} as Record<string, unknown>));
    const data: Record<string, StoredSession> = {
      ...((stored[LEGACY_SESSIONS_KEY] ?? {}) as Record<string, StoredSession>),
      ...((stored[SESSIONS_KEY] ?? {}) as Record<string, StoredSession>),
    };
    for (const [id, session] of sessions) {
      delete data[id]; // re-added last: the most recent entries survive the cap
      data[id] = { tabGroupId: session.tabGroupId, mainTabId: session.mainTabId, workspaceGroups: session.workspaceGroups ?? [] };
    }
    const ids = Object.keys(data);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SAVED_SESSIONS))) delete data[id];
    await chrome.storage.local.set({ [SESSIONS_KEY]: data });
    await chrome.storage.local.remove(LEGACY_SESSIONS_KEY);
  }).catch(() => {});
}

/** The session ended for good: its saved group must not be reclaimed by anyone later. */
function forgetSavedSession(sessionId: string): void {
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
const MAX_SAVED_CONTROL = 20;
interface StoredControl { controlMode: ControlMode; pause: PauseState | null; pendingUserAction: string | null }
let controlWrites: Promise<void> = Promise.resolve();

/** Write one session's control state, or drop it when the session is back to the default (collaborative, no pause). */
function saveControl(session: AgentSession): void {
  // A call that was still running when the session ended must not write the entry back after `forgetControl` removed it:
  // an id that is announced again would find a Stop or a hand-off that belongs to a session that no longer exists.
  if (sessions.get(session.id) !== session) return;
  const entry: StoredControl | null = session.controlMode === 'collaborative' && !session.pause
    ? null
    : { controlMode: session.controlMode, pause: session.pause, pendingUserAction: session.pendingUserAction };
  changeControl(session.id, entry ? JSON.parse(JSON.stringify(entry)) as StoredControl : null);
}

function forgetControl(sessionId: string): void {
  changeControl(sessionId, null);
}

function changeControl(sessionId: string, entry: StoredControl | null): void {
  controlWrites = controlWrites.then(async () => {
    const stored = await chrome.storage.session.get(CONTROL_KEY);
    const data = { ...((stored[CONTROL_KEY] ?? {}) as Record<string, StoredControl>) };
    delete data[sessionId];
    if (entry) data[sessionId] = entry;
    for (const id of Object.keys(data).slice(0, Math.max(0, Object.keys(data).length - MAX_SAVED_CONTROL))) delete data[id];
    await chrome.storage.session.set({ [CONTROL_KEY]: data });
  }).catch(() => {});
}

/** The control state saved for a session id, or null. Waits for every earlier write, so it never reads a stale list. */
async function loadControl(sessionId: string): Promise<StoredControl | null> {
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

/**
 * The session is over. The tab group is the contract (K-7, owner decision
 * 2026-10-30): while the agent was connected its tabs stayed open in the
 * group, and now every tab still in that group closes — including the one on
 * screen, which is what left a pile of duplicate tabs after every run. A tab
 * the person dragged out of the group is theirs and stays. The one exception
 * is a hand-off they were actually typing in (or that they navigated while it
 * was open): closing a page someone is working in would lose their work, so it
 * is ungrouped, kept, and told so with the "the agent finished" note (K-10).
 */
async function cleanupSession(sessionId: string, session: AgentSession): Promise<void> {
  forgetSavedSession(sessionId);
  forgetControl(sessionId);
  await releaseSessionTabs(sessionId, session);
  for (const entry of inflight.values()) {
    if (entry.session === sessionId) entry.controller.abort();
  }
  addLog({ source: 'system', session: sessionId, action: `Agent "${session.name}" disconnected`, status: 'pending' });
}

/**
 * Release everything a session holds in the browser, by the session-end rules above (perf wave 1, A18): the one core
 * shared by session end (`cleanupSession`) and finishing a task (`finish_task`, and `close_tab` on the main tab), so
 * the two cannot drift. Shared tabs, a hand-off the person typed in, tabs dragged out of the group and `keepTabId` are
 * kept (ungrouped, with the "the agent finished" note); every other tab of the group closes; the debugger is let go
 * of; overlays, approvals, hand-off waiters and per-tab buffers go. A tab another live session holds is never
 * touched. It does not end the session or abort its calls: the caller decides that.
 */
async function releaseSessionTabs(
  sessionId: string,
  session: AgentSession,
  options: { keepTabId?: number | null } = {},
): Promise<{ closed: number[]; kept: number[] }> {
  // Decide the hand-off tab before anything is taken down: the engine reports a
  // boolean ("did the person type on this page"), never a value.
  const handoffOpen = Boolean(session.pause && !session.pause.done);
  const handoffTabId = handoffOpen ? session.activeTabId : null;
  let handoffTyped = false;
  if (handoffTabId !== null) {
    const status = await runEngine<{ typed?: boolean }>(handoffTabId, 'handoff', { phase: 'status' }).catch(() => null);
    handoffTyped = status?.typed === true;
    // The document changed under the prompt: the person was working there.
    if (session.pause?.docId) {
      const docId = await docIdNow(handoffTabId);
      if (docId && docId !== session.pause.docId) session.pause.moved = true;
    }
  }
  const keepHandoffTab = handoffTabId !== null && (handoffTyped || session.pause?.moved === true);

  // The session is going away: take its "agent in control" indicator, cursor,
  // approval card and any hand-off prompt with it. Not the note: a tab that is kept gets "the agent finished" below,
  // and a `note hide` sent now can land after that `note show` on a tab whose engine must be injected first (two
  // separate scripting round trips, not ordered), leaving no note (R2-03). The hide is sent below only to an active tab
  // that is neither kept nor closed.
  const activeAtEnd = session.activeTabId;
  if (activeAtEnd !== null) clearAgentOverlays(activeAtEnd, { note: false });
  // Let go of the debugger on every tab the session had, so Chrome's
  // "debugging this browser" bar goes away with the session (D-35).
  // A live session may already hold these tabs: the same agent coming straight back (a profile switch, a quick
  // reconnect) reclaims the saved group while this cleanup is still running. Never detach or close what it now holds
  // (backlog E-12: its first navigate failed with "Debugger is not attached", then "You stopped BrowserZap").
  const others = [...sessions.values()].filter((other) => other !== session);
  const heldElsewhere = (tab: { id?: number; groupId?: number }): boolean =>
    others.some((other) =>
      (tab.id !== undefined && (other.ownedTabIds.has(tab.id) || other.activeTabId === tab.id)) ||
      (tab.groupId !== undefined && tab.groupId !== -1 && other.tabGroupId === tab.groupId));
  const owned = new Set([...session.ownedTabIds].filter((id) => !heldElsewhere({ id })));
  if (session.activeTabId !== null && !heldElsewhere({ id: session.activeTabId })) owned.add(session.activeTabId);
  const tabs = (await sessionTabs(session)).filter((tab) => !heldElsewhere(tab));
  for (const tab of tabs) if (tab.id !== undefined) owned.add(tab.id);
  for (const tabId of owned) {
    // Checked again per tab: each step below waits, and the returning session may claim a tab meanwhile.
    if (heldElsewhere({ id: tabId })) continue;
    // The session is over: no tab is left emulated or zoomed, and no condition
    // page_emulate set is left on it. Cleared while the debugger is still
    // attached, then let go of (D-35).
    await resetViewport(tabId).then(({ held }) => { if (held) releaseDebugger(tabId); }).catch(() => {});
    void detachDebugger(tabId);
    // Everything a module keeps for this tab goes with the session: markDetached
    // is the one entry point that releases them all (0.9.1) — the request log,
    // the page-stream rings and the cached bodies (devlog.ts), the network
    // watcher (network.ts) and the emulation records (emulation.ts), plus this
    // tab's idle-detach countdown. A tab the person keeps is theirs to use with
    // no agent buffer left in it, and no stale hold on the debugger.
    markDetached(tabId);
    forgetDialogs(tabId);
  }
  clearTimeout(trimTimers.get(sessionId));
  trimTimers.delete(sessionId);
  tabNotes.delete(sessionId);
  tabSnapshots.delete(sessionId);
  for (const key of snapshotsInFlight.keys()) if (key.startsWith(`${sessionId}|`)) snapshotsInFlight.delete(key);
  // The one-line status ("● Claude is working: …") belongs to the session that
  // set it: a session that ended must not leave the panel spinning.
  clearActivity(sessionId);
  // An open hand-off is over with the session: its waiters would otherwise stay
  // in the map for good, waiting for a Done button that is no longer drawn.
  if (session.pause) {
    pauseWaiters.get(session.pause.id)?.splice(0).forEach((wake) => wake());
    pauseWaiters.delete(session.pause.id);
    session.pause = null;
    session.pendingUserAction = null;
    saveControl(session);
  }
  // The helper reminder is per tab, not per session: a tab the next agent gets
  // (a kept hand-off tab, a shared tab) must be reminded about again.
  for (const tabId of owned) remindedTabs.delete(tabId);
  const inGroup = new Set<number>();
  const close: number[] = [];
  const keep: number[] = [];
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    inGroup.add(tab.id);
    // A tab the person shared, or a hand-off they were typing in, is theirs: kept, not closed.
    if ((tab.id === handoffTabId && keepHandoffTab) || sharedTabs.has(tab.id) || tab.id === options.keepTabId) keep.push(tab.id);
    else close.push(tab.id);
  }
  // Tabs the person dragged out of the group are no longer the session's to
  // close; they stay, and say so.
  const movedOut = [...owned].filter((id) => !inGroup.has(id));
  if (keep.length > 0) {
    await chrome.tabs.ungroup(keep as [number, ...number[]]).catch(() => {});
    for (const id of keep) {
      // The agent is gone: its prompt goes, and the person is told the tab is theirs.
      runEngine(id, 'handoff', { phase: 'hide' }).catch(() => {});
      hideApproval(id);
      finishedNote(id);
    }
  }
  const closeNow = close.filter((id) => !heldElsewhere({ id }));
  if (closeNow.length > 0) await chrome.tabs.remove(closeNow).catch(() => {});
  const keptOut: number[] = [];
  for (const id of movedOut) {
    // Out of the group already (the person dragged it out): keep it, and say so.
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab) {
      finishedNote(id);
      keptOut.push(id);
    }
  }
  // The active tab neither kept (it got the note above) nor closed: an earlier note on it goes, as before.
  if (activeAtEnd !== null && !keep.includes(activeAtEnd) && !movedOut.includes(activeAtEnd) && !closeNow.includes(activeAtEnd)) {
    hideNote(activeAtEnd);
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
  return { closed: closeNow, kept: [...keep, ...keptOut] };
}

// No yellow, orange or grey: they disappear against warm and grey Chrome themes (owner report 2026-11-06, an orange
// theme hid the agent's group). An extension cannot read the theme, so the rotation keeps only colours that stand out.
const TAB_GROUP_COLORS = ['blue', 'purple', 'green', 'red', 'cyan', 'pink'] as const;

function pickColor(index: number): typeof TAB_GROUP_COLORS[number] {
  return TAB_GROUP_COLORS[index % TAB_GROUP_COLORS.length];
}

function tabBelongs(session: AgentSession, tab: chrome.tabs.Tab): boolean {
  if (tab.groupId !== undefined && tab.groupId !== -1 && (session.workspaceGroups ?? []).includes(tab.groupId)) return true;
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

  // The person shared a tab: use it rather than opening another.
  const shared = await freeSharedTab();
  if (shared?.id !== undefined) {
    await adoptTab(session, shared.id);
    session.activeTabId = shared.id;
    addLog({ source: 'system', session: session.id, action: `${session.name} is using the tab you shared`, status: 'success' });
    return shared.id;
  }

  // No tab exists — create one on demand
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  if (!tab.id) return null;
  await adoptTab(session, tab.id);
  session.activeTabId = tab.id;
  return tab.id;
}

// ─── Main and helper tabs (D-38) ─────────────────────────────────────────────
//
// One task, one tab: the session's first tab is its main tab. A side trip
// opens a helper, which the agent closes with close_tab and so returns to the
// main tab. While it works a session has at most MAX_SESSION_TABS; once it
// has been idle for TAB_TRIM_IDLE_MS it keeps at most MAX_IDLE_TABS; when it
// ends, its tabs close. Trims never take the main tab, the tab the agent is
// on, or a tab the person is looking at.

/**
 * Tabs the person gave to their agent from the side panel ("Let the agent use
 * this tab"). A session takes one when it needs a tab (instead of opening a new
 * one) or when it switches to it; it never takes a tab nobody shared. Such a tab
 * stays the person's: when the session ends it is ungrouped and kept, never
 * closed. Ids only, for this browser session (chrome.storage.session).
 */
const sharedTabs = new Set<number>();
const SHARED_KEY = 'bz_shared_tabs';

/**
 * The tab's state after each agent action, per session and tab (D-0.8-11):
 * lets the next result say what the person changed while the agent was away.
 * Counts and addresses only; never a field value.
 */
const tabSnapshots = new Map<string, Map<number, TabSnapshot>>();

/**
 * The post-action snapshot of each session tab, still being read. It is taken after the reply is sent (perf wave 1,
 * A2): the agent never waits for it, and the next action on that tab waits for it (bounded) before comparing.
 */
const snapshotsInFlight = new Map<string, Promise<void>>();

function snapshotKey(sessionId: string, tabId: number): string {
  return `${sessionId}|${tabId}`;
}

/**
 * Read the tab's state after an action and remember it, without holding the caller. `fallback` (the pre-action
 * snapshot) is kept when the page does not answer in time, exactly as before.
 */
function rememberTabSnapshotLater(sessionId: string, tabId: number, fallback: TabSnapshot | null): void {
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
async function previousTabSnapshot(sessionId: string, tabId: number): Promise<TabSnapshot | null> {
  const running = snapshotsInFlight.get(snapshotKey(sessionId, tabId));
  if (running) await running;
  return tabSnapshots.get(sessionId)?.get(tabId) ?? null;
}

async function readTabSnapshot(tabId: number): Promise<TabSnapshot | null> {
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

function forgetTabSnapshot(sessionId: string, tabId: number): void {
  snapshotsInFlight.delete(snapshotKey(sessionId, tabId));
  tabSnapshots.get(sessionId)?.delete(tabId);
}
chrome.storage.session.get(SHARED_KEY).then((s) => {
  if (Array.isArray(s[SHARED_KEY])) for (const id of s[SHARED_KEY]) if (Number.isInteger(id)) sharedTabs.add(id);
}).catch(() => {});
function persistShared(): void {
  chrome.storage.session.set({ [SHARED_KEY]: [...sharedTabs] }).catch(() => {});
}
const ownedBySession = (tabId: number) => [...sessions.values()].some((s) => s.ownedTabIds.has(tabId));

/**
 * The agent each tab last belonged to (B-14). Closing a panel hands the tab back
 * to the person, which ungroups it; reopening the panel gives it to the same
 * agent again, even when several agents are connected, and a message typed before
 * that still reaches it. Kept on disk so a restarted service worker remembers too.
 */
const TAB_OWNERS_KEY = 'bz_tab_owners';
const tabOwners = new Map<number, string>();
chrome.storage.local.get(TAB_OWNERS_KEY).then((stored) => {
  const data = stored[TAB_OWNERS_KEY];
  if (!data || typeof data !== 'object') return;
  for (const [tab, session] of Object.entries(data as Record<string, unknown>)) {
    const id = Number(tab);
    if (Number.isInteger(id) && typeof session === 'string' && session !== PANEL_SESSION_ID) tabOwners.set(id, session);
  }
}).catch(() => {});

function rememberOwner(tabId: number, sessionId: string): void {
  if (!Number.isInteger(tabId) || sessionId === PANEL_SESSION_ID || tabOwners.get(tabId) === sessionId) return;
  tabOwners.set(tabId, sessionId);
  while (tabOwners.size > 60) {
    const oldest = tabOwners.keys().next().value;
    if (oldest === undefined) break;
    tabOwners.delete(oldest);
  }
  const data: Record<string, string> = {};
  for (const [tab, owner] of tabOwners) data[tab] = owner;
  chrome.storage.local.set({ [TAB_OWNERS_KEY]: data }).catch(() => {});
}

/** The agent a message from this tab's panel is for; it answers there (chat_reply). */
function chatOwner(tabId: number): AgentSession | undefined {
  if (!Number.isInteger(tabId)) return undefined;
  const agents = [...sessions.values()].filter((s) => s.id !== PANEL_SESSION_ID);
  const owner = agents.find((s) => s.ownedTabIds.has(tabId))
    // Not in an agent's group right now (panel closed and reopened, or never joined): the agent that had this tab,
    // and failing that the only connected one. Its reply still lands here (session.chatTabId).
    ?? agents.find((s) => s.id === tabOwners.get(tabId))
    ?? (agents.length === 1 ? agents[0] : undefined);
  if (owner) owner.chatTabId = tabId;
  return owner;
}

/**
 * Writing to the agent from a tab is asking it to work there (B-16): join the tab to that agent first, so the
 * message is addressed to it, its group comes back and its next steps happen in this tab. The agent's active tab
 * does not move (joinTabToSession adds a workspace and tells it, D-21).
 */
async function adoptChatTab(tabId: number): Promise<AgentSession | undefined> {
  if (!Number.isInteger(tabId)) return undefined;
  const owner = chatOwner(tabId);
  if (owner?.ownedTabIds.has(tabId)) return owner;
  const agents = [...sessions.values()].filter((s) => s.id !== PANEL_SESSION_ID);
  const target = agents.find((s) => s.id === tabOwners.get(tabId)) ?? (agents.length === 1 ? agents[0] : undefined);
  if (target && !target.ownedTabIds.has(tabId)) await joinTabToSession(tabId, target);
  return chatOwner(tabId);
}

/** A shared tab no session holds yet, the most recently shared first. */
async function freeSharedTab(): Promise<chrome.tabs.Tab | null> {
  for (const id of [...sharedTabs].reverse()) {
    if (ownedBySession(id)) continue;
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab) return tab;
    sharedTabs.delete(id);
  }
  return null;
}

/** Per-session idle trim timers (kept off the session: the session is broadcast to the side panel). */
const trimTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** One-line notes for the agent's next result: a trim it did not ask for, a helper left open. */
const tabNotes = new Map<string, string[]>();
/** Helpers the agent has already been reminded to close. */
const remindedTabs = new Set<number>();
/** Sessions whose connection dropped, waiting SESSION_GRACE_MS for the same session to come back. */
const orphanTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** The tabs of this session that still exist and still belong to it: its own group and its workspaces. */
async function sessionTabs(session: AgentSession): Promise<chrome.tabs.Tab[]> {
  const tabs = session.tabGroupId !== null
    ? await chrome.tabs.query({ groupId: session.tabGroupId }).catch(() => [])
    : (await Promise.all([...session.ownedTabIds].map((id) => chrome.tabs.get(id).catch(() => null))))
      .filter((t): t is chrome.tabs.Tab => t !== null);
  const live: number[] = [];
  for (const groupId of session.workspaceGroups ?? []) {
    const inGroup = await chrome.tabs.query({ groupId }).catch(() => []);
    // Chrome deletes a group with its last tab: forget it.
    if (inGroup.length === 0) continue;
    live.push(groupId);
    for (const t of inGroup) if (!tabs.some((x) => x.id === t.id)) tabs.push(t);
  }
  session.workspaceGroups = live;
  return tabs.filter((t) => t.id !== undefined);
}

/** One-line note for the agent's next result. */
function noteForAgent(sessionId: string, note: string): void {
  const notes = tabNotes.get(sessionId) ?? [];
  notes.push(note);
  tabNotes.set(sessionId, notes);
}

/**
 * Close least-recently-used helpers until the session has at most `keep`
 * tabs. Returns how many were closed. Never closes the main tab, the tab the
 * agent is on, or a tab that is active in its window (the person may be
 * looking at it, and closing it would move the window to another tab).
 */
async function trimSessionTabs(session: AgentSession, keep: number): Promise<number> {
  // Tabs the person shared or joined are theirs: never counted, never trimmed.
  const tabs = (await sessionTabs(session)).filter((t) => !sharedTabs.has(t.id!));
  if (tabs.length <= keep) return 0;
  const candidates = tabs
    .filter((t) => t.id !== session.mainTabId && t.id !== session.activeTabId && !t.active)
    .sort((a, b) => (session.tabLastUsed[a.id!] ?? 0) - (session.tabLastUsed[b.id!] ?? 0));
  const close = candidates.slice(0, tabs.length - keep).map((t) => t.id!);
  if (close.length === 0) return 0;
  for (const id of close) {
    session.ownedTabIds.delete(id);
    delete session.tabLastUsed[id];
    void detachDebugger(id);
  }
  await chrome.tabs.remove(close).catch(() => {});
  addLog({ source: 'system', session: session.id, action: `Closed ${close.length} unused helper tab(s)`, status: 'success' });
  return close.length;
}

/** Start (or restart) the countdown after which an idle session keeps at most MAX_IDLE_TABS. */
function scheduleIdleTrim(session: AgentSession): void {
  clearTimeout(trimTimers.get(session.id));
  trimTimers.set(session.id, setTimeout(() => {
    trimTimers.delete(session.id);
    if (sessions.get(session.id) !== session) return;
    void trimSessionTabs(session, LIMITS.MAX_IDLE_TABS).then((closed) => {
      if (closed > 0) {
        noteForAgent(session.id, `Closed ${closed} helper tab(s) you had not used for a while (a session keeps at most ` +
          `${LIMITS.MAX_IDLE_TABS} tabs between tasks).`);
      }
    });
  }, LIMITS.TAB_TRIM_IDLE_MS));
}

/** The session's main tab, or the most recently used of its tabs when the main one is gone. */
function promoteMainTab(session: AgentSession): void {
  if (session.mainTabId !== null && session.ownedTabIds.has(session.mainTabId)) return;
  let best: number | null = null;
  for (const id of session.ownedTabIds) {
    if (best === null || (session.tabLastUsed[id] ?? 0) > (session.tabLastUsed[best] ?? 0)) best = id;
  }
  session.mainTabId = best;
  persistSessions();
}

/** Reminders about helpers the agent left open, once each. */
async function helperReminder(session: AgentSession): Promise<void> {
  const now = Date.now();
  for (const id of session.ownedTabIds) {
    if (id === session.mainTabId || id === session.activeTabId || remindedTabs.has(id)) continue;
    if (now - (session.tabLastUsed[id] ?? now) < LIMITS.TAB_TRIM_IDLE_MS) continue;
    remindedTabs.add(id);
    noteForAgent(session.id, `Helper tab ${id} is still open; close it with browser_close_tab if you are done with it.`);
  }
}

async function adoptTab(session: AgentSession, tabId: number): Promise<void> {
  session.ownedTabIds.add(tabId);
  rememberOwner(tabId, session.id);
  // The person can open the panel on a tab the agent works in, to approve or take over.
  enablePanelFor(tabId);
  session.tabLastUsed[tabId] = Date.now();
  if (session.mainTabId === null) {
    session.mainTabId = tabId;
    persistSessions();
  }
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
      title: groupLabel(session.name),
      color: pickColor(sessions.size),
      collapsed: false,
    });
    persistSessions();
  } catch {
    // Tab groups unavailable — ownedTabIds still isolates the session.
  }
}

// ─── Approvals (consequential actions): src/background/approvals.ts ───────────

const { approvals, approvalsFor, makeApprover, decideApproval, dropPendingApprovals } = createApprovals({ addLog, broadcastState });

/**
 * The toolbar badge: visible while a person's answer is waiting for them — an
 * approval or a hand-off — because Chrome never opens the side panel on its own
 * (K-8). Cleared the moment nothing waits.
 */
function updateBadge(): void {
  // Per tab (panel-scope.ts): "ON" on every tab a session controls or whose
  // side panel is open, the number of decisions waiting on the tabs of a
  // session that needs the person.
  const tabs = new Map<number, number>();
  for (const session of sessions.values()) {
    const waiting = approvalsFor(session.id).length + (session.pause && !session.pause.done ? 1 : 0);
    for (const tabId of session.ownedTabIds) tabs.set(tabId, (tabs.get(tabId) ?? 0) + waiting);
  }
  for (const tabId of panelTabs) if (!tabs.has(tabId)) tabs.set(tabId, 0);
  drawTabBadges(tabs);
  // The global badge is not used: a number with no tab would not say where to look.
  chrome.action.setBadgeText({ text: '' }).catch(() => {});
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
  if (/password|passcode|\bpwd\b|\bpin\b/.test(kind)) return 'password';
  if (/one[-\s]?time|\botp\b|2fa|\bmfa\b|verification code|security code/.test(kind)) return 'one-time code';
  if (/card|\bcvv\b|\bcvc\b|\bcsc\b/.test(kind)) return 'card number';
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

/** Whether a message came from a page of this extension (the side panel, Settings), not from a content script in a website. */
function isOwnExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

async function handleBridgeMessage(message: AgentMessage): Promise<void> {
  // A read-only question about this Chrome profile rather than about a session
  // (B4, B6; 0.9.1). It is answered on its own channel and never blocks the
  // session messages behind it — a probe may take seconds.
  if (message.type === 'profile_action') {
    void handleProfileAction(message);
    return;
  }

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
    clearTimeout(orphanTimers.get(message.session));
    orphanTimers.delete(message.session);
    // Also when this worker no longer knows the session (it was restarted while the agent ended): the saved control
    // entry would otherwise stay and count toward MAX_SAVED_CONTROL until the browser closes.
    forgetControl(message.session);
    if (session) {
      void cleanupSession(message.session, session);
      sessions.delete(message.session);
      persistSessions();
      broadcastState();
    }
    return;
  }

  if (message.type === 'session_update') {
    const session = sessions.get(message.session);
    if (session) {
      if (typeof message.listening === 'boolean') session.listening = message.listening;
      // The tab the agent last read a message from: its replies (chat_reply) are shown there, even when no agent
      // owned that tab when the person wrote (mcp-server.js updateChatTab).
      if (Number.isInteger(message.chatTabId) && Number(message.chatTabId) >= 0) session.chatTabId = Number(message.chatTabId);
      if (message.name) {
        session.name = message.name;
        if (session.tabGroupId !== null) {
          chrome.tabGroups.update(session.tabGroupId, { title: groupLabel(message.name) }).catch(() => {});
        }
        addLog({ source: 'system', session: message.session, action: `Session renamed to "${message.name}"`, status: 'success' });
      }
      broadcastState();
    }
    return;
  }

  if (message.type === 'cancel') {
    // A session can only cancel its own actions.
    const entry = inflight.get(message.id);
    if (entry && entry.session === message.session) entry.controller.abort();
    return;
  }

  if (message.type !== 'action') return;

  const sessionId = message.session;
  const session = sessions.get(sessionId);
  if (!session) {
    reply(sessionId, failed(message.id, 'BRIDGE_DISCONNECTED', `Unknown session: ${sessionId}`));
    return;
  }

  // Registered before any wait, so a cancel reaches a call that is still waiting for a finish (R2-07).
  // One id is one call: a duplicate would overwrite the first call's entry, and the first call's cleanup would then
  // delete the second's, leaving it impossible to cancel (S-4).
  if (inflight.has(message.id)) {
    reply(sessionId, failed(message.id, 'INVALID_ARGUMENT', 'That call id is already in use by a running call; nothing was done. Use a different id.'));
    return;
  }
  const controller = new AbortController();
  inflight.set(message.id, { controller, session: sessionId });
  // A finish of this session's task is under way: wait for it, then act in the fresh task (R1-08). Bounded and
  // cancellable (R2-07). A finish that has not ended in time is not raced: acting beside it could open a tab the
  // reset then forgets, so the call is refused and nothing is done.
  const finishingNow = finishing.get(sessionId);
  if (finishingNow) {
    const waited = await waitForFinish(finishingNow, controller.signal);
    if (waited !== 'done') {
      if (inflight.get(message.id)?.controller === controller) inflight.delete(message.id);
      reply(sessionId, waited === 'cancelled'
        ? failed(message.id, 'CANCELLED', 'The call was cancelled while the previous task was still being finished; nothing was done.')
        : failed(message.id, 'TIMEOUT', 'The previous task is still being finished, so nothing was done.', {
          nextAction: 'Retry the call in a moment.',
        }));
      return;
    }
  }
  // No idle detach while this call runs on the tab; its countdown starts when the call ends (D-35).
  const heldTab = session.activeTabId;
  if (heldTab !== null) holdDebugger(heldTab);
  // An action means the task is not over: no idle trim while it runs (D-38).
  clearTimeout(trimTimers.get(sessionId));
  if (heldTab !== null) session.tabLastUsed[heldTab] = Date.now();
  await helperReminder(session);
  const doing = describeActivity(message.action, message.params);
  if (doing) setActivity(sessionId, doing);
  try {
    await routeAction(message, session, controller.signal);
  } catch (err) {
    reply(sessionId, failed(message.id, 'INTERNAL', err instanceof Error ? err.message : String(err)));
  } finally {
    clearActivity(sessionId);
    if (inflight.get(message.id)?.controller === controller) inflight.delete(message.id);
    if (heldTab !== null) releaseDebugger(heldTab);
    if (session.activeTabId !== null) session.tabLastUsed[session.activeTabId] = Date.now();
    if (sessions.get(sessionId) === session) scheduleIdleTrim(session);
  }
}

// ─── Profile context and probe (B4, B6; 0.9.1) ───────────────────────────────
//
// Two read-only questions a bridge may ask one specific extension, so an agent
// can tell two Chrome profiles apart without guessing: what this profile has
// open, and whether a page here is signed in. Neither enters a session, a tab
// group or the action log, and neither ever reads a field value or page text.

/** How many open tabs the profile scan looks at; a browser can have hundreds. */
const PROFILE_SCAN_TABS = 500;
/** A probe tab must be usable within this, read every PROBE_POLL_MS (never a fixed sleep). */
const PROBE_READY_MS = 10_000;
const PROBE_POLL_MS = 250;
/** A final URL on one of these paths is a sign-in page (B6). */
const PROBE_SIGN_IN_PATH = /login|signin|sign-in|auth|sso|accounts\./i;

/** A probe that could not be answered: `code` travels to the bridge (the panel shows nothing). */
class ProfileProbeFailure extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProfileProbeFailure';
    this.code = code;
  }
}

/** The host of a tab, or null for anything that is not a web page. Never a path or a query. */
function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname || null : null;
  } catch {
    return null;
  }
}

/**
 * B4: what this Chrome profile has open — hosts only, never a title and never a
 * full URL. Bounded to PROFILE_SCAN_TABS, so a browser with hundreds of tabs
 * answers in one pass.
 */
async function profileInfo(): Promise<Record<string, unknown>> {
  const tabs = await chrome.tabs.query({});
  const perHost = new Map<string, number>();
  for (const tab of tabs.slice(0, PROFILE_SCAN_TABS)) {
    const host = hostOf(tab.url);
    if (host) perHost.set(host, (perHost.get(host) ?? 0) + 1);
  }
  const topHosts = [...perHost.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([host, count]) => ({ host, count }));
  // The host in front of the person, in the window they are looking at.
  const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const windows = await chrome.windows.getAll({ populate: false });
  return {
    openTabCount: tabs.length,
    activeHost: hostOf(focused?.url),
    topHosts,
    incognitoWindows: windows.filter((win) => win.incognito).length,
  };
}

/** What a probe tab reports. Control names only: never a field value, never page text. */
interface ProbeSignals {
  /** The address the page ended on. */
  url: string;
  /** The name of an account/avatar control, or null. */
  account: string | null;
  /** The name of a "Sign in" / "Log in" / "Sign up" control, or null. */
  signIn: string | null;
  /** Names of the visible primary controls, at most 20. */
  controls: string[];
  /** With `find`: how many link, button, heading or list-item names equal it, and how many only contain it. */
  exact?: number;
  partial?: number;
}

/** A probe's `find`: 3–100 characters, compared ignoring case and spacing. */
function probeFind(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return text.length >= 3 && text.length <= 100 ? text : null;
}


/** The person's last few probes in this profile, site only, so a search from another profile is never invisible. */
async function recordProbeActivity(site: string, outcome: string): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(PROBE_ACTIVITY_KEY);
    const list = Array.isArray(stored[PROBE_ACTIVITY_KEY]) ? stored[PROBE_ACTIVITY_KEY] as unknown[] : [];
    await chrome.storage.local.set({ [PROBE_ACTIVITY_KEY]: [{ at: Date.now(), site, outcome }, ...list].slice(0, 20) });
  } catch { /* a record that cannot be written never fails the probe */ }
}

/**
 * Runs inside the probe tab's isolated world, so it must stay self-contained
 * (chrome.scripting serialises it). It reads the document's address and the
 * accessible names of its controls, and nothing else: an input's typed value is
 * never read, page text is never read, and nothing is clicked, typed or approved.
 */
function collectProbeSignals(find: string | null = null): ProbeSignals {
  const SELECTOR = 'button, a, [role="button"], [role="link"], [role="menuitem"], [role="tab"], input[type="button"], input[type="submit"]';
  const visible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  // The control's own name: its aria-label, its title, or the words on it. An
  // input contributes only its label attributes, so a value is never read.
  const nameOf = (el: Element): string => {
    const label = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '';
    const own = el.tagName === 'INPUT' ? '' : (el.textContent ?? '');
    return (label || own).replace(/\s+/g, ' ').trim().slice(0, 40);
  };
  let account: string | null = null;
  let signIn: string | null = null;
  const controls: string[] = [];
  for (const el of Array.from(document.querySelectorAll(SELECTOR)).slice(0, 400)) {
    if (!visible(el)) continue;
    const name = nameOf(el);
    if (!name) continue;
    if (controls.length < 20 && !controls.includes(name)) controls.push(name);
    if (!/account|profile|avatar|sign in|log in|sign up/i.test(`${name} ${el.getAttribute('role') ?? ''}`)) continue;
    if (/sign in|sign-in|signin|log in|log-in|login|sign up|signup|register|create account/i.test(name)) {
      if (!signIn) signIn = name;
    } else if (!account) {
      account = name;
    }
  }
  // find: names of links, buttons, headings and list/tree items only (a project, an account, a document), never body
  // text, and only counts leave the page — never a name.
  if (!find) return { url: location.href, account, signIn, controls };
  const wanted = find.toLowerCase();
  const NAMED = 'a, button, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="treeitem"], ' +
    '[role="option"], [role="listitem"], [role="row"], h1, h2, h3, h4, h5, h6, [role="heading"], li, option';
  let exact = 0;
  let partial = 0;
  for (const el of Array.from(document.querySelectorAll(NAMED)).slice(0, 3000)) {
    const label = el.getAttribute('aria-label') ?? '';
    // An item's own name: its label, or its text when short (a list item holding a whole card is not one name).
    const own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const name = (label || (own.length <= 200 ? own : '')).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!name || !visible(el)) continue;
    if (name === wanted) exact++;
    else if (name.includes(wanted)) partial++;
  }
  return { url: location.href, account, signIn, controls, exact, partial };
}

/**
 * Whether a probe tab has ended up somewhere the session may not use. A tab that has not committed its first page yet
 * (no address, or about:blank) has not left anything; a non-http page (a Chrome error page) is not a site it may use.
 */
function probeLeftOrigins(url: string, allowed: string[]): boolean {
  if (!url || url === 'about:blank') return false;
  try {
    const parsed = new URL(url);
    return !((parsed.protocol === 'http:' || parsed.protocol === 'https:') && allowed.includes(parsed.origin));
  } catch {
    return true;
  }
}

/** What a probe knows about a page it must not read: its address, and no control at all. */
function addressOnlySignals(url: string): ProbeSignals {
  return { url, account: null, signIn: null, controls: [] };
}

/** B6's verdict from named signals only, so the agent can say why. */
function classifyProbe(signals: ProbeSignals): { verdict: 'signedIn' | 'signedOut' | 'unknown'; signals: string[] } {
  let signInPath = false;
  try {
    const parsed = new URL(signals.url);
    signInPath = PROBE_SIGN_IN_PATH.test(`${parsed.hostname}${parsed.pathname}`);
  } catch {
    signInPath = false;
  }
  const found: string[] = [];
  if (signInPath) found.push('the page ended on a sign-in path');
  // What kind of control decided it, never its text: an account control's name is often the person's name or email,
  // and this page belongs to another profile.
  if (signals.account) found.push('an account control');
  if (signals.signIn) found.push(`a sign-in control: ${/sign up|signup|register|create account/i.test(signals.signIn) ? 'Sign up' : 'Sign in'}`);
  found.push(`${signals.controls.length} visible control${signals.controls.length === 1 ? '' : 's'}`);
  if (signInPath || (signals.signIn && !signals.account)) return { verdict: 'signedOut', signals: found };
  if (signals.account) return { verdict: 'signedIn', signals: found };
  return { verdict: 'unknown', signals: found };
}

/**
 * B6: read one page in a single background tab and say whether this profile is
 * signed in there. The tab is never activated, never grouped, never clicked in;
 * it waits for the page with a bounded 250 ms poll (never a fixed sleep) and is
 * closed in a finally block whatever happens.
 */
async function profileProbe(rawUrl: unknown, rawAllowed?: unknown, rawFind?: unknown): Promise<Record<string, unknown>> {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!isSafeUrl(url)) throw new ProfileProbeFailure('INVALID_ARGUMENT', 'A profile_probe needs an http(s) url.');
  const find = rawFind === undefined ? null : probeFind(rawFind);
  if (rawFind !== undefined && !find) throw new ProfileProbeFailure('INVALID_ARGUMENT', 'find must be 3 to 100 characters.');
  // The person can keep this profile out of every agent search (Settings → Permissions); an agent cannot change it.
  const optOut = await chrome.storage.local.get(PROBE_OPT_OUT_KEY).catch(() => ({} as Record<string, unknown>));
  if (optOut[PROBE_OPT_OUT_KEY] === true) {
    throw new ProfileProbeFailure('POLICY_BLOCKED', 'The person keeps this profile out of agent searches (BrowserZap Settings in that profile).');
  }
  // The session's origin limit holds here too: a probe opens the page in a profile the session is not bound to.
  const allowed = Array.isArray(rawAllowed) ? rawAllowed.filter((origin): origin is string => typeof origin === 'string') : null;
  if (allowed && !allowed.includes(new URL(url).origin)) {
    throw new ProfileProbeFailure('POLICY_BLOCKED', 'That site is outside the origins this session may use.');
  }
  const started = Date.now();
  const deadline = started + PROBE_READY_MS;
  let tabId: number | undefined;
  // A tab opened at an address by us is not a closed tab coming back (tabs.onCreated).
  try {
    const tab = await createAgentTab(url);
    tabId = tab.id;
    if (tabId === undefined) throw new ProfileProbeFailure('INTERNAL', 'Chrome did not open a tab.');
    let signals: ProbeSignals | null = null;
    let lastFailure: unknown = null;
    // A redirect can end on a site the session may not use. Nothing is injected there (SEC-H5): the verdict comes from
    // the address alone, which is the honest answer for the usual case, a redirect to a login host ("signed out").
    let leftOrigins = false;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, PROBE_POLL_MS));
      const current = await chrome.tabs.get(tabId).catch(() => null);
      if (!current) throw new ProfileProbeFailure('TAB_CLOSED', 'The tab closed before the page could be read.');
      const here = current.url || current.pendingUrl || '';
      if (allowed && probeLeftOrigins(here, allowed)) {
        signals = addressOnlySignals(here);
        leftOrigins = true;
        break;
      }
      // A heavy app (a dashboard that keeps loading) may never report "complete": after half the time, read the page
      // as it is. A page without the signals yet is "cannot tell", never a guess.
      if (current.status !== 'complete' && Date.now() < started + PROBE_READY_MS / 2) continue;
      let read: ProbeSignals | null = null;
      try {
        const [frame] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: collectProbeSignals, args: [find] });
        read = (frame?.result as ProbeSignals | undefined) ?? null;
        // The page may have moved between the check above and the script: what it read there is dropped.
        if (read && allowed && probeLeftOrigins(read.url, allowed)) {
          signals = addressOnlySignals(read.url);
          leftOrigins = true;
          break;
        }
      } catch (err) {
        // A document being replaced cannot be scripted yet: read the tab again.
        lastFailure = err;
      }
      if (read) signals = read;
      // Without find, the first reading answers. With find, an app renders its list late: keep reading until the
      // target is there or the time is up, and answer with the last reading.
      // An app that has drawn nothing yet (a dashboard behind its spinner) is read again rather than answered empty.
      const drawn = Boolean(signals && (signals.controls.length > 0 || signals.account || signals.signIn));
      if (signals && drawn && (!find || (signals.exact ?? 0) > 0)) break;
    }
    if (!signals) {
      throw new ProfileProbeFailure('TIMEOUT', lastFailure instanceof Error
        ? `The page could not be read within ${PROBE_READY_MS} ms (${lastFailure.message}).`
        : `The page did not finish loading within ${PROBE_READY_MS} ms.`);
    }
    const classified = classifyProbe(signals);
    if (leftOrigins) classified.signals.push('the page ended outside the origins this session may use, so it was not read');
    // Origin and path only: a redirect's query can carry an OAuth code or a token.
    let finalUrl = '';
    try { const u = new URL(signals.url); finalUrl = `${u.origin}${u.pathname}`; } catch { /* left empty */ }
    const found = !find ? undefined : (signals.exact ?? 0) > 0 ? 'exact' : (signals.partial ?? 0) > 0 ? 'partial' : 'none';
    await recordProbeActivity(new URL(url).host, find ? `searched (${found})` : classified.verdict);
    return {
      verdict: classified.verdict, finalUrl, signals: classified.signals, elapsedMs: Date.now() - started,
      ...(find ? { found, matches: { exact: signals.exact ?? 0, partial: signals.partial ?? 0 } } : {}),
    };
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

/**
 * Answer one profile_action (B4, B6). Every path answers, so the bridge never
 * waits on a timeout: a failure is ok:false with a code and a short message.
 */
async function handleProfileAction(message: ProfileActionMessage): Promise<void> {
  const fail = (code: string, text: string) => send({
    type: 'profile_reply', id: message.id, ok: false, error: { code, message: text },
  });
  try {
    if (message.action === 'profile_info') {
      send({ type: 'profile_reply', id: message.id, ok: true, data: await profileInfo() });
      return;
    }
    if (message.action === 'profile_probe') {
      const args = message.args ?? {};
      send({ type: 'profile_reply', id: message.id, ok: true, data: await profileProbe(args.url, args.allowedOrigins, args.find) });
      return;
    }
    fail('INVALID_ARGUMENT', `Unknown profile action: ${String(message.action)}`);
  } catch (err) {
    fail(err instanceof ProfileProbeFailure ? err.code : 'INTERNAL', err instanceof Error ? err.message : String(err));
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

  // The agent writes to the person in the side panel's chat (chat_reply). Its own
  // words, shown only here; allowed while the person has control.
  if (message.action === 'say') {
    const text = typeof params.message === 'string' ? params.message.trim().slice(0, 2000) : '';
    if (!text) {
      reply(sessionId, failed(message.id, 'INVALID_ARGUMENT', 'The message is empty.'));
      return;
    }
    // Shown where the person last wrote from, so the answer lands in that tab group's conversation.
    addLog({ source: 'ai', session: sessionId, tabId: session.chatTabId ?? undefined, action: 'message', details: text, status: 'success' });
    reply(sessionId, completed(message.id, 'Shown to the person in the BrowserZap side panel.', {}));
    return;
  }

  // The person has control: every action is refused. The one exception is an agent's own task_pause while its own
  // hand-off is still open (a refused sensitive fill opens one, and the agent then asks in its own words). A pause when
  // the person took control (Stop, or the control switch) and no hand-off is open would bring the tab to the front, draw
  // a prompt and, when the person pressed Done, hand control back to an agent they had stopped (SEC-H4).
  if (session.controlMode === 'user' && !(message.action === 'pause' && session.pause)) {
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
    if (requestedUrl !== 'about:blank') {
      // The same rules as browser_navigate (SEC-H5): http(s) only, no user:password@ in the address, and an address
      // inside the session's allowed origins. A tab opened outside them could be read by the next page action only
      // after the fact; refuse it here, before anything is opened.
      const refusal = newTabRefusal(requestedUrl, params.allowedOrigins);
      if (refusal) {
        reply(sessionId, failed(message.id, refusal.code, refusal.message));
        return;
      }
    }
    // Make room first: at the limit, the least recently used helper goes (D-38).
    const closed = await trimSessionTabs(session, LIMITS.MAX_SESSION_TABS - 1);
    // An agent's new tab at an address is not a closed tab coming back (tabs.onCreated, reopenTranscript).
    const tab = await createAgentTab(requestedUrl);
    if (tab.id) await adoptTab(session, tab.id);
    session.activeTabId = tab.id ?? null;
    session.tabNotice = null;
    const role = tab.id === session.mainTabId ? 'main' : 'helper';
    addLog({ source: 'ai', session: sessionId, action: 'new_tab', status: 'success' });
    reply(sessionId, completed(message.id,
      (role === 'main' ? 'Opened the main tab of this session.' : 'Opened a helper tab. Close it with browser_close_tab when you are done; that takes you back to the main tab.') +
      (closed ? ` Closed ${closed} unused helper tab(s) to stay within ${LIMITS.MAX_SESSION_TABS} tabs.` : ''),
      { payload: { tabId: tab.id, role } }));
    broadcastState();
    return;
  }

  if (message.action === 'list_tabs') {
    const tabs = await sessionTabs(session);
    // Labels are kept in memory; after a service-worker restart, read them back from Chrome.
    for (const groupId of session.workspaceGroups ?? []) {
      if (!workspaceTitles.has(groupId)) {
        const group = await chrome.tabGroups.get(groupId).catch(() => null);
        if (group?.title) workspaceTitles.set(groupId, group.title);
      }
    }
    const offered = (await Promise.all([...sharedTabs].filter((id) => !ownedBySession(id)).map((id) => chrome.tabs.get(id).catch(() => null))))
      .filter((t): t is chrome.tabs.Tab => t !== null && t.id !== undefined);
    const extra = offered.length ? ` The person shared ${offered.length} more tab(s) with you: browser_switch_tab to use one.` : '';
    reply(sessionId, completed(message.id, `${tabs.length} tab(s) in this session.${extra}`, {
      payload: {
        tabs: [
          ...tabs.map((t) => ({
            id: t.id, url: t.url, title: t.title, active: t.id === session.activeTabId,
            role: t.id === session.mainTabId ? 'main'
              : (session.workspaceGroups ?? []).includes(t.groupId ?? -1) ? 'workspace'
              : sharedTabs.has(t.id!) ? 'shared' : 'helper',
            ...((session.workspaceGroups ?? []).includes(t.groupId ?? -1) ? { workspace: workspaceTitles.get(t.groupId!) ?? null } : {}),
          })),
          ...offered.map((t) => ({ id: t.id, url: t.url, title: t.title, active: false, role: 'shared-available' })),
        ],
      },
    }));
    return;
  }

  if (message.action === 'finish_task') {
    // Empty params are the normal case: the bridge sends browser_close_tab { all } and a main-tab close as
    // finish_task (owner-confirmed one-tool design). No keepTab: every tab of the group closes.
    const released = await finishTask(session, { keepMain: false }, message.id);
    reply(sessionId, finishedReply(message.id, released));
    return;
  }

  if (message.action === 'close_tab') {
    // `all: true` closes the whole group and ends the task (owner design 2026-12-09, A18): same core as the main tab.
    if (params.all === true) {
      reply(sessionId, finishedReply(message.id, await finishTask(session, { keepMain: false }, message.id)));
      return;
    }
    const tabId = params.tabId === undefined ? session.activeTabId : Number(params.tabId);
    const tab = tabId === null ? null : await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.id === undefined || !tabBelongs(session, tab)) {
      reply(sessionId, failed(message.id, 'PERMISSION_REQUIRED', 'That tab does not belong to this session (or is no longer in its tab group).'));
      return;
    }
    if (tab.id === session.mainTabId) {
      // Closing the main tab is how a person or an agent ends the task (owner follow-up 2026-12-09, A18): it finishes
      // the task exactly like finish_task { keepTab: false }, by the session-end rules.
      reply(sessionId, finishedReply(message.id, await finishTask(session, { keepMain: false }, message.id)));
      return;
    }
    const main = session.mainTabId !== null ? await chrome.tabs.get(session.mainTabId).catch(() => null) : null;
    // Back on the main tab before the helper goes, so its closing is not taken
    // for a tab change the agent did not choose (D-21).
    session.activeTabId = main?.id ?? null;
    session.tabNotice = null;
    if (tab.active && main?.id !== undefined && main.windowId === tab.windowId) {
      await chrome.tabs.update(main.id, { active: true }).catch(() => {});
    }
    session.ownedTabIds.delete(tab.id);
    delete session.tabLastUsed[tab.id];
    remindedTabs.delete(tab.id);
    void detachDebugger(tab.id);
    await chrome.tabs.remove(tab.id).catch(() => {});
    addLog({ source: 'ai', session: sessionId, action: 'close_tab', status: 'success' });
    if (main?.id !== undefined) {
      const origin = (() => { try { return new URL(main.url ?? '').origin; } catch { return main.url ?? ''; } })();
      reply(sessionId, completed(message.id, `Closed the helper tab. Back on the main tab (${origin || 'blank'}).`,
        { payload: { closedTabId: tab.id, tabId: main.id } }, { url: main.url ?? '', title: main.title ?? '', tabId: main.id }));
    } else {
      reply(sessionId, completed(message.id, 'Closed the helper tab. The main tab is gone; the next action opens a new one.',
        { payload: { closedTabId: tab.id } }));
    }
    broadcastState();
    return;
  }

  if (message.action === 'switch_tab' && params.tabId === undefined) {
    // "Show me": the agent's own tab comes to the front of its window, and the window gets focus. Tabs stay in the
    // background otherwise, so the person can keep working while the agent does.
    const tabId = session.activeTabId;
    const tab = tabId !== null && tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => null) : null;
    if (!tab || tabId === null || tabId === undefined) {
      reply(sessionId, failed(message.id, 'NO_ACTIVE_TAB', 'This session has no tab yet: call browser_navigate first.'));
      return;
    }
    await chrome.tabs.update(tabId, { active: true });
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    reply(sessionId, completed(message.id, `Brought the session tab to the front so the person can watch. Tabs stay in the background unless asked.`, {}, { url: tab.url ?? '', title: tab.title ?? '', tabId }));
    return;
  }

  if (message.action === 'switch_tab') {
    const tabId = Number(params.tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const takeShared = tab !== null && sharedTabs.has(tabId) && !ownedBySession(tabId);
    if (!tab || (!tabBelongs(session, tab) && !takeShared)) {
      reply(sessionId, failed(message.id, 'PERMISSION_REQUIRED', 'That tab does not belong to this session. The person can share a tab with you from its BrowserZap side panel.'));
      return;
    }
    if (takeShared) await adoptTab(session, tabId);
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
  // Where a call's time goes outside the action itself (REALBROWSER F2 / F6): `timings.prepare` is the tab lookup, the
  // "since you were last here" reads and the tab lock before the action ran; `timings.extension` is everything from
  // here to the reply. Server ms minus `extension` is the bridge and MCP server.
  const receivedAt = Date.now();
  let preparedMs: number | null = null;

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

  // What the person changed here since the agent's last action, read before
  // this one (D-0.8-11). Values are never part of it.
  const previousSnapshot = await previousTabSnapshot(sessionId, tabId);
  const preSnapshot = await readTabSnapshot(tabId);

  const logEntry = addLog({
    source: 'ai',
    session: sessionId,
    tabId,
    action: message.action,
    details: redactParams(message.action, params),
    status: 'pending',
  });

  const allowed = Array.isArray(params.allowedOrigins) && params.allowedOrigins.length
    ? (params.allowedOrigins as unknown[]).filter((o): o is string => typeof o === 'string')
    : null;
  // The agent is told when the person's permissions let a final action go
  // ahead without asking (D-0.8-12), the same way it is told when one is blocked.
  // B's first-call approval hold (perf wave 1, B7) applies only while the person has this tab's side panel open.
  // The cast keeps this compiling before B's optional `options` parameter is merged; drop it after the merge.
  const approver = (makeApprover as (s: AgentSession, sig: AbortSignal, options?: { watched?: () => boolean }) =>
    ReturnType<typeof makeApprover>)(session, signal, { watched: () => panelTabs.has(tabId) });
  let allowedBySettings = false;
  const ctx: ActionContext = {
    tabId,
    signal,
    allowedOrigins: allowed,
    approve: async (request, approvalId) => {
      const decision = await approver(request, approvalId);
      if (decision.status === 'approved' && decision.by === 'setting') allowedBySettings = true;
      return decision;
    },
    challengeCleared: (docId) => clearedChallenges.get(docId) === sessionId,
  };

  // The person watching this tab sees that an agent is acting on it, and where.
  // Both stay up for the whole call and linger briefly once the session goes
  // idle. A screenshot is the exception: it must show the page and nothing of
  // ours, so they stay down until the next action draws them again.
  const drawing = message.action !== 'screenshot';
  if (drawing) indicator(tabId, 'show');
  let result: ActionResult | 'busy';
  // Hold the tab this action really runs on. The call-level hold covers the
  // session's tab when the call started, which is none on a session's first
  // call (the tab is created here) and the old one after a switch: without this
  // the idle countdown could let go of the debugger mid-action (D-35).
  holdDebugger(tabId);
  try {
    result = await withTabLock(tabId, sessionId, () => {
      preparedMs = Date.now() - receivedAt;
      return executeAction(message, ctx);
    });
  } finally {
    releaseDebugger(tabId);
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
    // In place: state-delta.ts fingerprints log entries by time and status, so an in-place edit of another field needs a new fingerprint.
    logEntry.status = 'error';
    reply(sessionId, failed(message.id, 'TAB_BUSY', 'Another agent session is acting on this tab.'));
    broadcastState();
    return;
  }
  // "Since you were last here": the person may have clicked, typed or
  // navigated in this tab while the agent was away. It stays the agent's tab
  // (no NO_ACTIVE_TAB for a moved focus), and the result says what changed so
  // the agent can inspect before carrying on.
  const changes = diffTabState(previousSnapshot, preSnapshot);
  if (changes) attachTabChanges(result, changes);
  if (allowedBySettings && result.data) {
    result.data.summary = `${String(result.data.summary ?? '')} Allowed by the user's settings (Settings → Permissions); nobody was asked.`.trim();
    result.data.evidence = { ...((result.data.evidence as Record<string, unknown> | undefined) ?? {}), allowedBySettings: true };
  }
  // The baseline for the next action's "since you were last here" note. Read now, but not waited for: the agent's
  // result does not depend on it, and the next action on this tab waits for it before comparing (A2, D-0.8-11).
  rememberTabSnapshotLater(sessionId, tabId, preSnapshot);
  // A refused sensitive fill is not the end of the agent's job: it is the
  // person's turn. Start the same hand-off task_pause uses, and tell the agent
  // exactly what to do next — never what was offered as the value.
  if (!result.success && result.code === 'USER_ACTION_REQUIRED' && (message.action === 'fill' || message.action === 'press_key')) {
    await handOffSensitive(session, tabId, result);
  }
  // In place: state-delta.ts fingerprints log entries by time and status, so an in-place edit of another field needs a new fingerprint.
  logEntry.status = result.success ? 'success' : 'error';
  const timings = (result.data?.evidence as { timings?: Record<string, number> } | undefined)?.timings;
  if (timings && preparedMs !== null) Object.assign(timings, { prepare: preparedMs, extension: Date.now() - receivedAt });
  // A traced call (the bridge sets `trace` when BROWSERZAP_TRACE is on) also reports when this worker received it.
  if (timings && preparedMs !== null && (message as { trace?: boolean }).trace === true) timings.receivedAt = receivedAt;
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

/** Put the "since you were last here" note on a result, with no field values. */
function attachTabChanges(result: ActionResult, changes: TabChanges): void {
  const data = result.data;
  if (!data) return;
  data.summary = `${String(data.summary ?? '')} ${changes.summary}`.trim();
  data.evidence = {
    ...((data.evidence as Record<string, unknown> | undefined) ?? {}),
    tabChanges: changes,
  };
  if (!data.nextAction) {
    data.nextAction = 'Call page_inspect before acting: this tab changed since your last action.';
  }
}

// ─── Tab Tracking ────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  // The person looking at another tab of the group does not take the agent's
  // tab away (D-0.8-11). The session keeps acting on the tab it chose; what
  // the person changed there is reported on the agent's next action as
  // `tabChanges`, without a NO_ACTIVE_TAB failure.
  //
  // A prompt that was drawn into a background tab is put on screen the moment
  // the person brings that tab forward.
  for (const session of sessions.values()) {
    if (session.activeTabId === activeInfo.tabId && session.pause && !session.pause.done) void drawPrompt(session);
  }
  broadcastState();
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url) noteTabUrl(tabId, info.url);
  workflowPanel?.onTabUpdated(tabId, info);
  // A saved site fix goes in as soon as the new page is committed, before its first paint (no flash of the old
  // style); the page engine takes over at `complete` below.
  if (info.status === 'loading') void applyStylesEarly(tabId, info.url).catch(() => {});
  // A login redirect is the normal end of a password hand-off: the document is
  // replaced, and everything drawn on the old one is gone. While the hand-off
  // is still open the prompt is drawn again on the new document.
  if (info.status !== 'complete') return;
  // A per-tab zoom does not survive a navigation in Chrome; the agent's view does (0.9).
  void reapplyZoom(tabId).catch(() => {});
  // A saved site style fix is applied again on every page load of its origin
  // (0.9); a dynamically written style sheet cannot be registered as a
  // content script, so this is the one mechanism that needs no new permission.
  void applyStyles(tabId, info.url).catch(() => {});
  // A full navigation replaces the document Comment mode was drawn on: draw it again.
  if (commentMode?.view().activeTabId === tabId) void commentMode.start(tabId);
  for (const session of sessions.values()) {
    if (session.activeTabId === tabId && session.pause && !session.pause.done) void drawPrompt(session);
  }
});

/**
 * Chrome cleared its emulation overrides with the debugger (idle, Stop, a
 * Cancel on its bar): the side panel must stop saying "Viewing as…" at once.
 */
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) emulationDetached(source.tabId);
  broadcastState();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  // Its conversation waits for the tab to come back (Ctrl+Shift+T, restore at start), never for a new tab (D-0.8-9).
  void closeTranscript(tabId);
  // Tab-scope style fixes end with their tab (0.9).
  void forgetTabStyles(tabId).catch(() => {});
  if (sharedTabs.delete(tabId)) persistShared();
  if (panelTabs.delete(tabId)) updateBadge();
  workflowPanel?.onTabRemoved(tabId);
  commentMode?.tabGone(tabId);
  markDetached(tabId);
  remindedTabs.delete(tabId);
  for (const session of sessions.values()) {
    const owned = session.ownedTabIds.delete(tabId);
    forgetTabSnapshot(session.id, tabId);
    delete session.tabLastUsed[tabId];
    if (session.activeTabId === tabId) {
      session.activeTabId = null;
      session.tabNotice = 'The tab this session was acting on was closed.';
    }
    if (owned && session.mainTabId === tabId) {
      session.mainTabId = null;
      promoteMainTab(session);
    }
  }
});

// Settings → Style fixes: a fix turned off or removed is taken out of the open
// tabs of that origin, and one turned on is applied to them (0.9).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[STYLES_KEY]) return;
  void restyleTabs(changes[STYLES_KEY].oldValue, changes[STYLES_KEY].newValue).catch(() => {});
});

// A tab the site opens from one of the session's tabs (target="_blank",
// window.open) is a helper of that session: Chrome puts it in the same group,
// and it closes with the session like any other helper (D-38).
chrome.tabs.onCreated.addListener((tab) => {
  // A tab nobody opened from a page and no agent opened, already at an address: a closed tab coming back.
  const at = tab.pendingUrl ?? tab.url;
  if (tab.id !== undefined && tab.openerTabId === undefined && !isAgentTabUrl(at)) void reopenTranscript(tab.id, at);
  if (tab.id === undefined || tab.openerTabId === undefined) return;
  for (const session of sessions.values()) {
    if (!session.ownedTabIds.has(tab.openerTabId) || session.ownedTabIds.has(tab.id)) continue;
    session.ownedTabIds.add(tab.id);
    session.tabLastUsed[tab.id] = Date.now();
    if (session.tabGroupId !== null && tab.groupId !== session.tabGroupId) {
      chrome.tabs.group({ tabIds: [tab.id], groupId: session.tabGroupId }).catch(() => {});
    }
    // The site opened it, so it is allowed past the limit for a moment; the
    // least recently used helper makes room.
    void trimSessionTabs(session, LIMITS.MAX_SESSION_TABS);
    return;
  }
});

chrome.tabs.onReplaced.addListener((added, removed) => { void replaceTranscriptTab(added, removed); });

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
function broadcastState(urgent?: boolean): void {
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
const broadcastTracker = createStateDelta();
const stateDelta = (state: ExtensionState): Partial<ExtensionState> | null => broadcastTracker.delta(state);

// ─── Store updates ───────────────────────────────────────────────────────────

/**
 * Chrome downloads a store update but installs it only when the service worker
 * goes idle, and the bridge WebSocket keeps ours alive for as long as Chrome
 * runs: without this, an update waited for a browser restart. Reload into the
 * new version as soon as nothing is in use (no agent session, no open side
 * panel, no Comment mode); otherwise the next state change after that does it.
 */
let updateWaiting: string | null = null;

chrome.runtime.onUpdateAvailable.addListener((details) => {
  updateWaiting = details.version;
  addLog({ source: 'system', action: `BrowserZap ${details.version} is ready; it installs when no agent is working`, status: 'pending' });
  applyUpdateWhenIdle();
});

function applyUpdateWhenIdle(): void {
  if (!updateWaiting) return;
  if (sessions.size > 0 || panelTabs.size > 0 || commentMode?.view().activeTabId != null) return;
  chrome.runtime.reload();
}

// The open side panel holds a port; that keeps the service worker alive while
// the user is watching. The bridge WebSocket keepalive covers the rest.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel-keepalive') return;
  port.onDisconnect.addListener(() => {});
});

// ─── Closing the side panel hands the tab back ───────────────────────────────
//
// A tab's panel (panel-scope.ts) holds a `sidepanel-tab:<id>` port for as long
// as it is open. When the person closes it on the tab in front of them, nothing
// of ours may keep running there: Comment mode ends (it would come back on the
// next reload), a recording is dropped, and an agent session lets go of the tab
// — out of its group, so the session's end never closes it — with every overlay
// gone and the debugger detached. The page itself is left exactly as it is.

/** A panel reload reconnects within this; only a panel that stays closed releases its tab. */
const PANEL_RELEASE_GRACE_MS = 1_000;
const panelReleases = new Map<number, ReturnType<typeof setTimeout>>();

chrome.runtime.onConnect.addListener((port) => {
  const match = /^sidepanel-tab:(\d+)$/.exec(port.name);
  if (!match) return;
  const tabId = Number(match[1]);
  clearTimeout(panelReleases.get(tabId));
  panelReleases.delete(tabId);
  void autoJoinOnPanelOpen(tabId);
  // The panel is open on this tab: mark the tab at once, agent or no agent (B-03).
  if (!panelTabs.has(tabId)) {
    panelTabs.add(tabId);
    updateBadge();
  }
  port.onDisconnect.addListener(() => {
    panelReleases.set(tabId, setTimeout(() => {
      panelReleases.delete(tabId);
      // A reload reconnects within the grace; a real close is no longer BrowserZap's tab.
      if (panelTabs.delete(tabId)) updateBadge();
      void panelClosed(tabId);
    }, PANEL_RELEASE_GRACE_MS));
  });
});

async function panelClosed(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  // Closed with the tab (tabs.onRemoved cleans up), or only hidden because the
  // person switched to another tab: there is nothing to hand back.
  if (!tab?.active) return;
  // (a)/(c) An agent's own tab keeps its agent when the panel opens or closes.
  // (b) A tab the person shared from the panel goes back to them, as before.
  if (panelCloseAction({ shared: sharedTabs.has(tabId), owned: ownedBySession(tabId) }) === 'release-shared') {
    await releaseTabToPerson(tabId);
    return;
  }
  // Comment mode and a recording belong to the person's panel: they always end.
  await endPersonModes(tabId);
}

/** End the person's in-page tools on a tab: Comment mode and a demo recording. */
async function endPersonModes(tabId: number): Promise<boolean> {
  let ended = false;
  if (commentMode?.view().activeTabId === tabId) {
    await commentMode.stop();
    ended = true;
  }
  if (workflowPanel?.state().recording?.tabId === tabId) {
    workflowPanel.discardRecording();
    ended = true;
  }
  return ended;
}

/**
 * The person shared a tab. With exactly one agent connected (and not already
 * there), that agent moves to it now: the tab joins its group and becomes its
 * session tab, its other tabs stay its own. Its next page action is stopped
 * once with the reason (tabNotice), so it never acts somewhere it did not
 * expect (D-21). With several agents the tab is offered to all of them
 * (browser_list_tabs shows it), and whoever switches first takes it.
 */
/** Most tab groups one agent session works in: its own plus three workspaces. */
const MAX_WORKSPACES_PER_SESSION = 4;
/** Workspace group id → its label, for browser_list_tabs. A group Chrome removes (its last tab closed) takes its label. */
const workspaceTitles = new Map<number, string>();
chrome.tabGroups?.onRemoved.addListener((group) => { workspaceTitles.delete(group.id); });

/** A session's tab-group title: branded, so the person can tell BrowserZap's tabs from another extension's. */
function groupLabel(name: string): string {
  return `BrowserZap · ${name}`.slice(0, 60);
}

/**
 * The person opened BrowserZap on a tab (or picked an agent for it): the tab
 * becomes a new workspace of that agent session — its own labelled tab group,
 * "<session> · <site>". The agent is told on its next call and can switch to it;
 * nothing moves under it. The tab is the person's: kept, never trimmed, when the
 * session ends, and closing its panel hands it back (releaseTabToPerson).
 * Returns the workspace label, or null when it cannot join.
 */
async function joinTabToSession(tabId: number, session: AgentSession): Promise<string | null> {
  if ([...sessions.values()].some((s) => s.ownedTabIds.has(tabId))) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isSafeUrl(tab.url ?? '')) return null;
  await sessionTabs(session); // forgets workspaces whose group is gone
  if (1 + (session.workspaceGroups ?? []).length >= MAX_WORKSPACES_PER_SESSION) return null;
  const site = (() => { try { return new URL(tab.url ?? '').host; } catch { return 'tab'; } })();
  const title = groupLabel(`${session.name} · ${site}`);
  sharedTabs.add(tabId);
  persistShared();
  session.ownedTabIds.add(tabId);
  session.tabLastUsed[tabId] = Date.now();
  rememberOwner(tabId, session.id);
  try {
    const groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, { title, color: pickColor(sessions.size + (session.workspaceGroups ?? []).length + 1), collapsed: false });
    session.workspaceGroups = [...(session.workspaceGroups ?? []), groupId];
    workspaceTitles.set(groupId, title);
  } catch {
    // Tab groups unavailable — ownedTabIds still isolates it.
  }
  persistSessions();
  noteForAgent(session.id, `The person opened BrowserZap on tab ${tabId} ("${tab.title ?? ''}", ${site}) and added it to your session ` +
    `as workspace "${title}". browser_list_tabs lists it; call browser_switch_tab with that tabId to work there.`);
  addLog({ source: 'system', session: session.id, action: `This tab joined ${session.name} as "${title}"`, status: 'success' });
  broadcastState();
  return title;
}

/** Opening the panel on a tab joins it to the agent when exactly one agent is connected. */
async function autoJoinOnPanelOpen(tabId: number): Promise<void> {
  if (ownedBySession(tabId)) return;
  const agents = [...sessions.values()].filter((s) => s.id !== PANEL_SESSION_ID);
  // The tab was this agent's before the panel closed: give it back, whatever else is connected (B-14).
  const remembered = agents.find((s) => s.id === tabOwners.get(tabId));
  if (remembered) {
    await joinTabToSession(tabId, remembered);
    return;
  }
  if (agents.length !== 1) return; // none: nothing to join; several: the panel asks which one
  await joinTabToSession(tabId, agents[0]);
}

async function giveTabToAgent(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return false;
  const agents = [...sessions.values()].filter((s) => s.id !== PANEL_SESSION_ID);
  const remind = () => {
    for (const s of agents) noteForAgent(s.id, `The person shared tab ${tabId} ("${tab.title ?? ''}") with you: call browser_switch_tab with that tabId to work in it.`);
  };
  if (agents.some((s) => s.ownedTabIds.has(tabId))) {
    remind();
    addLog({ source: 'system', action: 'Tab shared with your agent', status: 'success' });
    return false;
  }
  // Several agents and no history for this tab: the panel asks which one (PickAgent). Say what is true — the tab is
  // shared and the next agent action can use it — instead of claiming one agent already has it (B-15).
  const remembered = agents.find((s) => s.id === tabOwners.get(tabId));
  if (agents.length > 1 && !remembered) {
    remind();
    addLog({ source: 'system', action: 'Tab shared: the next agent action can use it', status: 'success' });
    return false;
  }
  const session = remembered ?? agents[0];
  if (!session) {
    remind();
    addLog({ source: 'system', action: 'Tab shared: the next agent action can use it', status: 'success' });
    return false;
  }
  const previous = session.activeTabId;
  await adoptTab(session, tabId);
  session.activeTabId = tabId;
  session.tabNotice = `The person gave you the tab they are looking at: "${tab.title ?? ''}" (${redactUrl(tab.url ?? '')}). Your next action works there; call page_inspect first.`
    + (previous !== null && previous !== tabId ? ` Your previous tab ${previous} is still yours (browser_switch_tab to go back).` : '');
  persistSessions();
  addLog({ source: 'system', session: session.id, action: `${session.name} now works in this tab`, status: 'success' });
  return true;
}

async function releaseTabToPerson(tabId: number): Promise<void> {
  let released = sharedTabs.delete(tabId);
  if (released) persistShared();
  if (await endPersonModes(tabId)) released = true;
  for (const session of sessions.values()) {
    if (!session.ownedTabIds.has(tabId)) continue;
    session.ownedTabIds.delete(tabId);
    delete session.tabLastUsed[tabId];
    remindedTabs.delete(tabId);
    if (session.mainTabId === tabId) session.mainTabId = null;
    if (session.activeTabId === tabId) {
      session.activeTabId = null;
      // The agent's next page action fails once with this, so it never acts on a tab it lost (D-21).
      session.tabNotice = 'The person closed the BrowserZap side panel on that tab and took it back. Open a new tab with browser_new_tab, or ask the person.';
    }
    await chrome.tabs.ungroup(tabId).catch(() => {});
    released = true;
  }
  if (!released) return;
  clearAgentOverlays(tabId);
  // The tab is the person's again: back to its real window, then let go.
  await resetViewport(tabId).then(({ held }) => { if (held) releaseDebugger(tabId); }).catch(() => {});
  void detachDebugger(tabId);
  persistSessions();
  addLog({ source: 'system', action: 'Side panel closed: the tab is yours again', status: 'success' });
  broadcastState();
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // The page engine reports the person's own actions while recording; only
  // from our own extension, and only the recorded tab is listened to.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-recorder') {
    workflowPanel?.onRecorderMessage(message, sender.tab?.id);
    return false;
  }
  // Comment mode: the person saved a comment card, or pressed Escape to finish.
  // The engine sends only after a trusted click or key.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-comment') {
    void commentMode?.onEngine(message, sender.tab?.id);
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
  // The person pressed Approve once or Deny on the page's approval card. Same
  // rules as Stop and Done: a trusted click only, and the decision is re-checked
  // here — the approval must still be pending for the session that owns this tab.
  if (sender.id === chrome.runtime.id && message?.source === 'engine-approval') {
    const tabId = sender.tab?.id;
    const session = tabId === undefined ? undefined : Array.from(sessions.values())
      .find((candidate) => candidate.activeTabId === tabId || candidate.ownedTabIds.has(tabId));
    const approvalId = String(message.approvalId ?? '');
    const record = approvals.get(approvalId);
    if (message.type === 'decide' && session && tabId !== undefined && record &&
      record.sessionId === session.id && record.status === 'pending') {
      decideApproval(session.id, approvalId, message.approve === true, message.remember === true);
      indicator(tabId, 'ringHide');
      hideApproval(tabId);
      // An expired request is removed undecided: nothing was approved or denied, so nothing is logged.
      if (approvals.has(approvalId)) {
        addLog({
          source: 'user',
          session: session.id,
          action: message.approve === true ? 'Approved on the page' : 'Denied on the page',
          details: record.summary,
          status: message.approve === true ? 'success' : 'error',
        });
      }
    }
    return false;
  }
  // Only our own side panel (or Settings) may drive control state. `sender.id` is also ours for the page engine, which
  // runs in web pages as a content script, so the sender must be one of this extension's own pages (SEC-M8). Not
  // `!sender.tab`: the panel and Settings are opened as tabs too (the options page, the E2E harness).
  if (sender.id !== chrome.runtime.id || message?.source !== 'sidepanel' || !isOwnExtensionPage(sender)) return false;

  switch (message.type) {
    case 'get_state':
      sendResponse(getState());
      // A panel that just read the whole state must not miss a later change back to an older value: the next
      // broadcast sends every key again (A16).
      broadcastTracker.reset();
      break;

    case 'connect':
      if (isValidPort(message.port)) bridge.setPort(message.port);
      bridge.connect();
      sendResponse({ ok: true });
      break;

    case 'set_profile_label': {
      // The person names this Chrome profile so an agent can tell "Work" from
      // "Personal" when both are connected (docs/MULTI_PROFILE.md) — and gives it
      // the other names an agent may match (B1). The name and the aliases are
      // sent together, so a rename keeps the aliases and an alias change keeps
      // the name. A message without `aliases` (an older page) keeps what is stored.
      const label = typeof message.label === 'string' ? message.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '';
      const aliasesGiven = Array.isArray(message.aliases);
      Promise.all([getInstanceId(), chrome.storage.local.get(['bridgeToken', PROFILE_ALIASES_KEY])])
        .then(async ([instanceId, stored]) => {
          const aliases = aliasesGiven ? normalizeAliases(message.aliases) : normalizeAliases(stored[PROFILE_ALIASES_KEY]);
          profileAliases = aliases;
          await chrome.storage.local.set({ bz_profile_label: label, [PROFILE_ALIASES_KEY]: aliases });
          bridge.setIdentity({
            browser: 'chrome', instanceId, token: typeof stored.bridgeToken === 'string' ? stored.bridgeToken : '',
            label: label || undefined, aliases,
          });
          bridge.send({ type: 'profile_update', label, aliases });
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
        const stored = await chrome.storage.local.get(['bz_profile_label', PROFILE_ALIASES_KEY]);
        profileAliases = normalizeAliases(stored[PROFILE_ALIASES_KEY]);
        bridge.setIdentity({
          browser: 'chrome', instanceId, token,
          label: typeof stored.bz_profile_label === 'string' ? stored.bz_profile_label : undefined,
          aliases: profileAliases,
        });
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

    case 'comment_start':
      commentMode?.start(Number(message.tabId)).then(sendResponse);
      return true;

    case 'comment_stop':
      commentMode?.stop().then(() => sendResponse({ ok: true }));
      return true;

    case 'comment_update':
      commentMode?.update(String(message.cid), String(message.text ?? '')).then(sendResponse);
      return true;

    case 'comment_delete':
      commentMode?.remove(String(message.cid)).then(sendResponse);
      return true;

    case 'comment_attach':
      commentMode?.attach(String(message.cid), String(message.dataUrl ?? '')).then(sendResponse);
      return true;

    case 'comment_detach':
      commentMode?.removeAttachment(String(message.cid), Number(message.index)).then(sendResponse);
      return true;

    case 'comment_clear':
      commentMode?.clear().then(() => sendResponse({ ok: true }));
      return true;

    case 'comment_send': {
      // Notes (and a question typed with them) go to the agent that owns the panel's tab.
      const tabId = Number(message.tabId);
      const typed = typeof message.text === 'string' ? message.text.trim().slice(0, 2000) : '';
      const question = typed
        ? { text: message.text, page: message.page && typeof message.page.url === 'string' ? { url: String(message.page.url), title: String(message.page.title ?? '') } : null }
        : null;
      void (async () => {
        const owner = await adoptChatTab(tabId);
        const reply = await commentMode?.send(owner?.id ?? null, question, Number.isInteger(tabId) ? tabId : null);
        if (reply?.ok && typed && Number.isInteger(tabId)) void appendTranscript(tabId, { t: Date.now(), kind: 'person', text: typed, session: owner?.id });
        sendResponse(reply);
      })();
      return true;
    }

    case 'join_tab': {
      // The panel asked which agent this tab is for (several are connected). Only the person can do this.
      const tabId = Number(message.tabId);
      const session = sessions.get(String(message.sessionId ?? ''));
      if (!Number.isInteger(tabId) || !session || session.id === 'panel') { sendResponse({ ok: false }); break; }
      void joinTabToSession(tabId, session).then((title) => sendResponse({ ok: title !== null, title }));
      return true;
    }

    case 'share_tab': {
      // "Let the agent use this tab" in that tab's side panel. Only the person can do this.
      const tabId = Number(message.tabId);
      if (!Number.isInteger(tabId)) { sendResponse({ ok: false }); break; }
      if (message.share === false) {
        sharedTabs.delete(tabId);
        persistShared();
        broadcastState();
        sendResponse({ ok: true });
        break;
      }
      sharedTabs.add(tabId);
      persistShared();
      void giveTabToAgent(tabId).then((moved) => {
        broadcastState();
        sendResponse({ ok: true, moved });
      });
      return true;
    }

    case 'send_message': {
      // The side panel's message box: the page the person is looking at gives the agent context, and the
      // message is addressed to the agent that owns the panel's tab (any agent when none does).
      const page = message.page && typeof message.page.url === 'string' ? { url: String(message.page.url), title: String(message.page.title ?? '') } : null;
      const tabId = Number(message.tabId);
      const typed = String(message.text ?? '').trim().slice(0, 2000);
      void (async () => {
        // Writing here is asking the agent to work here: the tab joins its session before the message is addressed.
        const owner = await adoptChatTab(tabId);
        const reply = await commentMode?.sendMessage(String(message.text ?? ''), page, owner?.id ?? null, Number.isInteger(tabId) ? tabId : null);
        // The person's own words belong in the tab's conversation too, not only in the panel that typed them.
        if (reply?.ok && typed && Number.isInteger(tabId)) void appendTranscript(tabId, { t: Date.now(), kind: 'person', text: typed, session: owner?.id });
        sendResponse(reply);
      })();
      return true;
    }

    case 'get_transcript':
      readTranscript(Number(message.tabId)).then((entries) => sendResponse(entries));
      return true;

    case 'clear_transcript':
      clearTranscript(Number(message.tabId)).then(() => sendResponse({ ok: true }));
      return true;

    case 'set_history_days':
      setHistoryDays(Number(message.days)).then(() => sendResponse({ ok: true }));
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
      decideApproval(String(message.sessionId), String(message.approvalId), message.approve === true, message.remember === true);
      // The decision ends the question; the ring and the page card go too.
      const waiting = sessions.get(String(message.sessionId));
      if (waiting?.activeTabId != null) {
        indicator(waiting.activeTabId, 'ringHide');
        hideApproval(waiting.activeTabId);
      }
      sendResponse({ ok: true });
      break;
    }

    // The side panel's "Viewing as … · Reset": back to the real window, without
    // waiting for the agent's next call or the end of the session.
    case 'viewport_reset': {
      const tabId = Number(message.tabId);
      if (!Number.isInteger(tabId)) break;
      resetViewport(tabId, true)
        .then(({ held }) => { if (held) releaseDebugger(tabId); })
        .catch(() => {})
        .finally(() => {
          addLog({ source: 'user', action: 'Viewport reset', status: 'success' });
          broadcastState();
          sendResponse({ ok: true });
        });
      return true;
    }

    case 'set_control_mode': {
      const sessionId = message.sessionId as string;
      const newMode = message.data as ControlMode;
      const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
      if (!session || !['ai', 'user', 'collaborative'].includes(newMode)) break;

      const oldMode = session.controlMode;
      session.controlMode = newMode;
      saveControl(session);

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

initPanelScope();

// ─── Startup ─────────────────────────────────────────────────────────────────

// Conversation history (background/transcripts.ts): prune on start and once a day, so a retention change or a
// long absence is honoured even when no panel is open.
chrome.alarms.create('bz-history-prune', { periodInMinutes: 24 * 60 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bz-history-prune') void pruneTranscripts();
});
void pruneTranscripts();

Promise.all([
  chrome.storage.local.get(['bridgePort', 'bridgeToken', 'bz_profile_label', PROFILE_ALIASES_KEY]),
  getInstanceId(),
]).then(([storage, instanceId]) => {
  if (typeof storage.bridgePort === 'number') {
    bridge.setPort(storage.bridgePort as number);
  }
  profileAliases = normalizeAliases(storage[PROFILE_ALIASES_KEY]);
  bridge.setIdentity({
    browser: 'chrome',
    instanceId,
    token: typeof storage.bridgeToken === 'string' ? storage.bridgeToken : '',
    label: typeof storage.bz_profile_label === 'string' ? storage.bz_profile_label : undefined,
    aliases: profileAliases,
  });
  bridge.connect();
});

console.log('[BrowserZap] Background service worker started');
