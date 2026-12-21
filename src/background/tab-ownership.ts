/**
 * Which tabs the person gave to their agent and which agent each tab last belonged to, both kept across a service-worker
 * restart (chrome.storage.session and chrome.storage.local). service-worker.ts reads them back once at start-up
 * (`restoreSharedTabs`, `restoreTabOwners`), in the place where it used to read them inline.
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import type { AgentSession } from '../types/protocol';
import { PANEL_SESSION_ID, sessions } from './session-store';

/**
 * Tabs the person gave to their agent from the side panel ("Let the agent use
 * this tab"). A session takes one when it needs a tab (instead of opening a new
 * one) or when it switches to it; it never takes a tab nobody shared. Such a tab
 * stays the person's: when the session ends it is ungrouped and kept, never
 * closed. Ids only, for this browser session (chrome.storage.session).
 */
export const sharedTabs = new Set<number>();
const SHARED_KEY = 'bz_shared_tabs';

/** Read the shared tabs back from chrome.storage.session (once, at start-up). */
export function restoreSharedTabs(): void {
  chrome.storage.session.get(SHARED_KEY).then((s) => {
    if (Array.isArray(s[SHARED_KEY])) for (const id of s[SHARED_KEY]) if (Number.isInteger(id)) sharedTabs.add(id);
  }).catch(() => {});
}
export function persistShared(): void {
  chrome.storage.session.set({ [SHARED_KEY]: [...sharedTabs] }).catch(() => {});
}
export const ownedBySession = (tabId: number) => [...sessions.values()].some((s) => s.ownedTabIds.has(tabId));

/**
 * The agent each tab last belonged to (B-14). Closing a panel hands the tab back
 * to the person, which ungroups it; reopening the panel gives it to the same
 * agent again, even when several agents are connected, and a message typed before
 * that still reaches it. Kept on disk so a restarted service worker remembers too.
 */
const TAB_OWNERS_KEY = 'bz_tab_owners';
export const tabOwners = new Map<number, string>();

/** Read the tab owners back from chrome.storage.local (once, at start-up). */
export function restoreTabOwners(): void {
  chrome.storage.local.get(TAB_OWNERS_KEY).then((stored) => {
    const data = stored[TAB_OWNERS_KEY];
    if (!data || typeof data !== 'object') return;
    for (const [tab, session] of Object.entries(data as Record<string, unknown>)) {
      const id = Number(tab);
      if (Number.isInteger(id) && typeof session === 'string' && session !== PANEL_SESSION_ID) tabOwners.set(id, session);
    }
  }).catch(() => {});
}

export function rememberOwner(tabId: number, sessionId: string): void {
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
export function chatOwner(tabId: number): AgentSession | undefined {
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

/** A shared tab no session holds yet, the most recently shared first. */
export async function freeSharedTab(): Promise<chrome.tabs.Tab | null> {
  for (const id of [...sharedTabs].reverse()) {
    if (ownedBySession(id)) continue;
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab) return tab;
    sharedTabs.delete(id);
  }
  return null;
}
