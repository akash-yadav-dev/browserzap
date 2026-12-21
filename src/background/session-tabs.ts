/**
 * Which tabs belong to a session: its group and workspaces, the main tab and helpers (D-38), adopting, trimming and
 * closing idle helpers, and joining a tab the person opened the panel on or shared (D-21, B-14/B-15/B-16).
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import { detachDebugger } from '../actions/browser-actions';
import { redactUrl } from '../actions/secret-redact';
import { LIMITS } from '../types/limits';
import type { AgentSession } from '../types/protocol';
import { isSafeUrl } from '../utils/url-utils';
import { addLog } from './action-log';
import { broadcastState } from './broadcast';
import { noteForAgent } from './calls';
import { closeTabs } from './close-tabs';
import { enablePanelFor } from './panel-scope';
import { PANEL_SESSION_ID, persistSessions, sessions } from './session-store';
import { chatOwner, freeSharedTab, ownedBySession, persistShared, rememberOwner, sharedTabs, tabOwners } from './tab-ownership';

// No yellow, orange or grey: they disappear against warm and grey Chrome themes (owner report 2026-11-06, an orange
// theme hid the agent's group). An extension cannot read the theme, so the rotation keeps only colours that stand out.
const TAB_GROUP_COLORS = ['blue', 'purple', 'green', 'red', 'cyan', 'pink'] as const;

function pickColor(index: number): typeof TAB_GROUP_COLORS[number] {
  return TAB_GROUP_COLORS[index % TAB_GROUP_COLORS.length];
}

export function tabBelongs(session: AgentSession, tab: chrome.tabs.Tab): boolean {
  if (tab.groupId !== undefined && tab.groupId !== -1 && (session.workspaceGroups ?? []).includes(tab.groupId)) return true;
  return session.tabGroupId !== null
    ? tab.groupId === session.tabGroupId
    : tab.id !== undefined && session.ownedTabIds.has(tab.id);
}

/** Get the active tab for a session (must be in the session's tab group) */
export async function getSessionTab(session: AgentSession): Promise<number | null> {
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

/** Per-session idle trim timers (kept off the session: the session is broadcast to the side panel). */
export const trimTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Helpers the agent has already been reminded to close. */
export const remindedTabs = new Set<number>();

/**
 * Writing to the agent from a tab is asking it to work there (B-16): join the tab to that agent first, so the
 * message is addressed to it, its group comes back and its next steps happen in this tab. The agent's active tab
 * does not move (joinTabToSession adds a workspace and tells it, D-21).
 */
export async function adoptChatTab(tabId: number): Promise<AgentSession | undefined> {
  if (!Number.isInteger(tabId)) return undefined;
  const owner = chatOwner(tabId);
  if (owner?.ownedTabIds.has(tabId)) return owner;
  const agents = [...sessions.values()].filter((s) => s.id !== PANEL_SESSION_ID);
  const target = agents.find((s) => s.id === tabOwners.get(tabId)) ?? (agents.length === 1 ? agents[0] : undefined);
  if (target && !target.ownedTabIds.has(tabId)) await joinTabToSession(tabId, target);
  return chatOwner(tabId);
}

/** The tabs of this session that still exist and still belong to it: its own group and its workspaces. */
export async function sessionTabs(session: AgentSession): Promise<chrome.tabs.Tab[]> {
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

/**
 * Close least-recently-used helpers until the session has at most `keep`
 * tabs. Returns how many were closed. Never closes the main tab, the tab the
 * agent is on, or a tab that is active in its window (the person may be
 * looking at it, and closing it would move the window to another tab).
 */
export async function trimSessionTabs(session: AgentSession, keep: number): Promise<number> {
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
  await closeTabs(close);
  addLog({ source: 'system', session: session.id, action: `Closed ${close.length} unused helper tab(s)`, status: 'success' });
  return close.length;
}

/** Start (or restart) the countdown after which an idle session keeps at most MAX_IDLE_TABS. */
export function scheduleIdleTrim(session: AgentSession): void {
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
export function promoteMainTab(session: AgentSession): void {
  if (session.mainTabId !== null && session.ownedTabIds.has(session.mainTabId)) return;
  let best: number | null = null;
  for (const id of session.ownedTabIds) {
    if (best === null || (session.tabLastUsed[id] ?? 0) > (session.tabLastUsed[best] ?? 0)) best = id;
  }
  session.mainTabId = best;
  persistSessions();
}

/** Reminders about helpers the agent left open, once each. */
export async function helperReminder(session: AgentSession): Promise<void> {
  const now = Date.now();
  for (const id of session.ownedTabIds) {
    if (id === session.mainTabId || id === session.activeTabId || remindedTabs.has(id)) continue;
    if (now - (session.tabLastUsed[id] ?? now) < LIMITS.TAB_TRIM_IDLE_MS) continue;
    remindedTabs.add(id);
    noteForAgent(session.id, `Helper tab ${id} is still open; close it with browser_close_tab if you are done with it.`);
  }
}

export async function adoptTab(session: AgentSession, tabId: number): Promise<void> {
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
export const workspaceTitles = new Map<number, string>();

/** A session's tab-group title: branded, so the person can tell BrowserZap's tabs from another extension's. */
export function groupLabel(name: string): string {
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
export async function joinTabToSession(tabId: number, session: AgentSession): Promise<string | null> {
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
export async function autoJoinOnPanelOpen(tabId: number): Promise<void> {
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

export async function giveTabToAgent(tabId: number): Promise<boolean> {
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
