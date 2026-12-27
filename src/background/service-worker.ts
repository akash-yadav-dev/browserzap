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
import { lastNativeError, requestNativeHello } from '../bridge/native-messaging';
import { LIMITS } from '../types/limits';
import {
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
} from '../actions/browser-actions';
import type {
  ActionResult,
  AgentAction,
  AgentMessage,
  AgentSession,
  ExtensionMessage,
  ExtensionState,
  ProfileSummary,
} from '../types/protocol';
import { createWorkflowPanel } from './workflow-panel';
import { createCommentMode } from './comment-mode';
import { initPanelScope, drawTabBadges } from './panel-scope';
import { createApprovals, notify } from './approvals';
import { getInstanceId } from '../utils/instance-id';
import { closeTranscript, noteTabUrl, pruneTranscripts, reopenTranscript, replaceTranscriptTab } from './transcripts';
import { diffTabState, type TabChanges } from './tab-changes';
import { panelCloseAction } from './panel-release';
import { closeTabs, ungroupTabs } from './close-tabs';
import { applyStyles, applyStylesEarly, forgetTabStyles, restyleTabs } from './styles';
import { STYLES_KEY } from '../styles/rules';
import { PROFILE_ALIASES_KEY, normalizeAliases } from '../settings/aliases';
import { emulationDetached, reapplyZoom, resetViewport, viewportList } from '../actions/emulation';
import { forgetDialogs } from '../actions/dialogs';
import { isAgentTabUrl, createAgentTab } from './agent-tab-urls';
import { actionLog, addLog, clearActivity, currentActivity, describeActivity, redactParams, setActivity } from './action-log';
import { isBypassActive } from '../permissions/bypass';
import { TOOLBAR_KEY, toolbarIcon } from '../theme/tokens';
import { BYPASS_EXPIRY_ALARM, cachedBypass, currentBypass, handleBypassAlarm, onBypassChanged } from './bypass';
import { connectBroadcast, broadcastState } from './broadcast';
import { connectCalls, inflight, finishing, reply, send, tabNotes, waitForFinish, withTabLock } from './calls';
import { clearedChallenges, connectHandoff, handlePause, handleResume, handOffSensitive, pauseWaiters } from './handoff';
import { clearAgentOverlays, finishedNote, hideApproval, hideNote, indicator, cursor, docIdNow, drawPrompt } from './overlays';
import { handleProfileAction } from './profile-probe';
import { handleRuntimeMessage, type RuntimeMessageKit } from './runtime-messages';
import { forgetMode, handleSetMode, inBypass, loadMode, lockMode, onQuestionWindowClosed, resetMode } from './session-mode';
import { PANEL_SESSION_ID, SESSIONS_KEY, controlSaved, forgetSavedSession, forgetControl, loadControl, persistSessions, saveControl, sessions, type StoredSession } from './session-store';
import {
  adoptTab, autoJoinOnPanelOpen, getSessionTab, groupLabel, helperReminder, promoteMainTab, remindedTabs,
  scheduleIdleTrim, sessionTabs, tabBelongs, trimSessionTabs, trimTimers, workspaceTitles,
} from './session-tabs';
import { forgetTabSnapshot, previousTabSnapshot, readTabSnapshot, rememberTabSnapshotLater, snapshotsInFlight, tabSnapshots } from './tab-snapshots';
import { ownedBySession, restoreSharedTabs, restoreTabOwners, persistShared, sharedTabs } from './tab-ownership';

// ─── State ───────────────────────────────────────────────────────────────────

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

function getState(): ExtensionState {
  return {
    connected: bridge.status === 'connected',
    sessions: Array.from(sessions.values()).map(({ ownedTabIds, workspaceGroups, ...rest }) => ({
      ...rest,
      approvals: approvalsFor(rest.id),
      ownedTabIds: new Set<number>(),
      // The side panel shows a session only in the panels of its own tabs.
      tabIds: [...ownedTabIds],
      workspaceGroups: workspaceGroups ?? [],
    })),
    actionLog,
    activity: currentActivity(),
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
    bypass: cachedBypass(),
  };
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

// The modules that answer calls and push state reach the bridge and the three functions below through these two hooks
// (phase 6f); nothing can call them before this line runs.
connectCalls(bridge);
connectBroadcast({ updateBadge, getState, applyUpdateWhenIdle });
onBypassChanged(() => broadcastState(true));

workflowPanel = createWorkflowPanel({
  send: (message) => bridge.send(message),
  connected: () => bridge.status === 'connected',
  changed: (urgent) => broadcastState(urgent),
  // A run that ended (cancelled, failed, completed) can no longer use its approval: the card goes (R2-02).
  runEnded: () => dropApprovals(PANEL_SESSION_ID),
  log: (action, details, status = 'success') => { addLog({ source: 'user', action, details, status }); },
});

commentMode = createCommentMode({
  request: (op, args) => workflowPanel
    ? workflowPanel.request(op, args).then((r) => ({ ok: r.ok, data: (r as { data?: Record<string, unknown> }).data, error: r.error }))
    : Promise.resolve({ ok: false, error: { code: 'BRIDGE_DISCONNECTED', message: 'The BrowserZap bridge is not running.' } }),
  changed: () => broadcastState(),
  log: (action, details, status = 'success') => { addLog({ source: 'user', action, details, status }); },
});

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
  resetMode(session);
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
    const stored = await chrome.storage.local.get(SESSIONS_KEY);
    const sessionMap = stored[SESSIONS_KEY] as Record<string, StoredSession> | undefined;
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
  const mode = await loadMode(sessionId, ownedTabIds.size > 0);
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
    ...mode,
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
  forgetMode(sessionId);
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
    await ungroupTabs(keep);
    for (const id of keep) {
      // The agent is gone: its prompt goes, and the person is told the tab is theirs.
      runEngine(id, 'handoff', { phase: 'hide' }).catch(() => {});
      hideApproval(id);
      finishedNote(id);
    }
  }
  const closeNow = close.filter((id) => !heldElsewhere({ id }));
  await closeTabs(closeNow);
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

/** Sessions whose connection dropped, waiting SESSION_GRACE_MS for the same session to come back. */
const orphanTimers = new Map<string, ReturnType<typeof setTimeout>>();

restoreSharedTabs();
restoreTabOwners();

// ─── Approvals (consequential actions): src/background/approvals.ts ───────────

const { approvals, approvalsFor, makeApprover, decideApproval, dropApprovals } = createApprovals({ addLog, broadcastState });
connectHandoff({ dropApprovals });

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
  const bypass = new Set<number>();
  for (const session of sessions.values()) {
    const waiting = approvalsFor(session.id).length + (session.pause && !session.pause.done ? 1 : 0);
    for (const tabId of session.ownedTabIds) {
      tabs.set(tabId, (tabs.get(tabId) ?? 0) + waiting);
      if (inBypass(session)) bypass.add(tabId);
    }
  }
  for (const tabId of panelTabs) {
    if (tabs.has(tabId)) continue;
    tabs.set(tabId, 0);
    if (isBypassActive(cachedBypass())) bypass.add(tabId);
  }
  drawTabBadges(tabs, bypass);
  // The global badge is not used: a number with no tab would not say where to look.
  chrome.action.setBadgeText({ text: '' }).catch(() => {});
}

// ─── Message Handling ────────────────────────────────────────────────────────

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
    // entry would otherwise remain until the browser closes.
    forgetControl(message.session);
    forgetMode(message.session);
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

/** Calls that neither open nor read a page: an agent may still choose its mode after them. */
const STARTS_NOTHING: ReadonlySet<string> = new Set(['list_tabs', 'close_tab', 'finish_task']);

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
          mode: inBypass(session) ? 'bypass' : 'default',
          modeFixed: Boolean(session.modeLocked),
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
    await controlSaved();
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

  if (message.action === 'set_mode') {
    reply(sessionId, await handleSetMode(message, session, signal));
    return;
  }

  // The task begins with the first call that opens, reads or acts on a page: its mode is fixed from here (D-0.10-3).
  if (!STARTS_NOTHING.has(message.action)) lockMode(session);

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
  const approver = makeApprover(session, signal, {
    watched: () => panelTabs.has(tabId),
    tabId,
    gone: async (ref) => {
      const old = await runEngine<{ ok: boolean; code?: string }>(tabId, 'resolve', { target: { ref }, purpose: 'probe', scroll: false }, BOOKKEEPING_TIMEOUT_MS).catch(() => null);
      return old?.ok === false && old.code === 'STALE_SNAPSHOT';
    },
  });
  await currentBypass();
  const bypassActive = inBypass(session);
  let allowedBySettings = false;
  let allowedByBypass = false;
  const ctx: ActionContext = {
    tabId,
    signal,
    allowedOrigins: allowed,
    // Read live, so a timer that runs out (or the person's switch) in the middle of a wait never carries over.
    bypass: {
      get active() { return inBypass(session); },
    },
    approve: async (request, approvalId) => {
      const decision = await approver(request, approvalId);
      if (decision.status === 'approved' && decision.by === 'setting') allowedBySettings = true;
      if (decision.status === 'approved' && decision.by === 'bypass') allowedByBypass = true;
      return decision;
    },
    challengeCleared: (docId) => clearedChallenges.get(docId) === sessionId,
  };

  // The person watching this tab sees that an agent is acting on it, and where.
  // Both stay up for the whole call and linger briefly once the session goes
  // idle. A screenshot is the exception: it must show the page and nothing of
  // ours, so they stay down until the next action draws them again.
  const drawing = message.action !== 'screenshot';
  if (drawing) indicator(tabId, 'show', bypassActive);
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
        indicator(tabId, 'idle', bypassActive);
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
  if (allowedByBypass && result.data) {
    result.data.summary = `${String(result.data.summary ?? '')} Allowed by bypass mode; nobody was asked.`.trim();
    result.data.evidence = { ...((result.data.evidence as Record<string, unknown> | undefined) ?? {}), allowedByBypass: true };
  } else if (allowedBySettings && result.data) {
    result.data.summary = `${String(result.data.summary ?? '')} Allowed by the user's settings (Settings → Permissions); nobody was asked.`.trim();
    result.data.evidence = { ...((result.data.evidence as Record<string, unknown> | undefined) ?? {}), allowedBySettings: true };
  }
  // The baseline for the next action's "since you were last here" note. Read-only actions do not mutate page fields,
  // so storing `preSnapshot` directly avoids a redundant executeScript round trip (perf audit P-4).
  const READ_ONLY_PAGE_ACTIONS = new Set([
    'inspect', 'console', 'network', 'measure', 'check', 'styles', 'storage',
    'request_detail', 'streams', 'har', 'style_list', 'screenshot',
  ]);
  if (READ_ONLY_PAGE_ACTIONS.has(message.action)) {
    if (preSnapshot) {
      let byTab = tabSnapshots.get(sessionId);
      if (!byTab) {
        byTab = new Map();
        tabSnapshots.set(sessionId, byTab);
      }
      byTab.set(tabId, preSnapshot);
    }
  } else {
    rememberTabSnapshotLater(sessionId, tabId, preSnapshot);
  }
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
  let drew = false;
  for (const session of sessions.values()) {
    if (session.activeTabId === activeInfo.tabId && session.pause && !session.pause.done) {
      void drawPrompt(session);
      drew = true;
    }
  }
  if (drew) broadcastState();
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

chrome.tabGroups?.onRemoved.addListener((group) => { workspaceTitles.delete(group.id); });

// The person closed the small "Start in bypass mode?" window: that is a no.
chrome.windows.onRemoved.addListener((windowId) => onQuestionWindowClosed(windowId));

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

const runtimeKit: RuntimeMessageKit = {
  bridge,
  getState,
  approvals,
  decideApproval,
  get workflowPanel() { return workflowPanel; },
  get commentMode() { return commentMode; },
  get profileAliases() { return profileAliases; },
  set profileAliases(value) { profileAliases = value; },
  get authorizationError() { return authorizationError; },
  set authorizationError(value) { authorizationError = value; },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => handleRuntimeMessage(runtimeKit, message, sender, sendResponse));

// ─── Extension Icon → Open Side Panel ────────────────────────────────────────

initPanelScope();

// ─── Startup ─────────────────────────────────────────────────────────────────

// Conversation history (background/transcripts.ts): prune on start and once a day, so a retention change or a
// long absence is honoured even when no panel is open.
chrome.alarms.create('bz-history-prune', { periodInMinutes: 24 * 60 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bz-history-prune') void pruneTranscripts();
  if (alarm.name === BYPASS_EXPIRY_ALARM) void handleBypassAlarm();
});
void pruneTranscripts();

// The toolbar button's icon goes back to the black mark with every start of Chrome. The panel and Settings noted whether
// the browser is dark (src/theme/page.ts).
void chrome.storage.local.get(TOOLBAR_KEY)
  .then((stored) => (stored[TOOLBAR_KEY] === true ? chrome.action.setIcon({ path: toolbarIcon(true) }) : undefined))
  .catch(() => {});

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
