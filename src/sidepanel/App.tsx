/**
 * BrowserZap side panel (Preact). One tab, one panel (background/panel-scope.ts):
 * the conversation with the agents working in this tab, their approvals and
 * hand-offs, the message box, and saved workflows.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentSession } from '../types/protocol';
import type { TranscriptEntry } from '../utils/transcript';
import { PANEL_TAB, sendToBackground, useExtensionState } from './api';
import { Chat, type SentMessage } from './Chat';
import { Composer, Sessions } from './Dock';
import { ConnectionNotice, Header, PANEL_SESSION, connectionOf } from './Header';
import { Workflows, startRecording, useLibrary } from './Workflows';
import { DEFAULT_BYPASS, bypassFor, isBypassActive } from '../permissions/bypass';
import { STYLES_KEY, normalizeStyles, siteStyles as fixesForSite } from '../styles/rules';

type Workspace = 'activity' | 'workflows';
const TABS: Array<{ id: Workspace; label: string; panel: string }> = [
  { id: 'activity', label: 'Chat', panel: 'log-panel' },
  { id: 'workflows', label: 'Workflows', panel: 'workflows-panel' },
];

/** Messages the person sent from this panel, kept for this browser session only (never on disk). */
const SENT_KEY = `bz_sent_${PANEL_TAB ?? 'any'}`;
const MAX_SENT = 50;

function useSentMessages(): [SentMessage[], (text: string, info?: { live?: boolean; agent?: string; batchId?: string }) => void] {
  const [sent, setSent] = useState<SentMessage[]>([]);
  useEffect(() => {
    chrome.storage.session.get(SENT_KEY).then((s) => { if (Array.isArray(s[SENT_KEY])) setSent(s[SENT_KEY]); }).catch(() => {});
  }, []);
  const add = (text: string, info?: { live?: boolean; agent?: string; batchId?: string }) => setSent((prev) => {
    const next = [...prev, { at: Date.now(), text, tab: PANEL_TAB, ...info }].slice(-MAX_SENT);
    chrome.storage.session.set({ [SENT_KEY]: next }).catch(() => {});
    return next;
  });
  return [sent, add];
}

/**
 * The tabs in this panel's tab group (its workspace), refreshed with every state change; null when the panel is not
 * scoped to one tab. An ungrouped tab is a group of one.
 */
function useGroupTabs(sessionKey: string): Set<number> | null {
  const [tabs, setTabs] = useState<Set<number> | null>(PANEL_TAB === null ? null : new Set([PANEL_TAB]));
  useEffect(() => {
    if (PANEL_TAB === null) return;
    let live = true;
    chrome.tabs.get(PANEL_TAB)
      .then((tab) => (tab.groupId >= 0 ? chrome.tabs.query({ groupId: tab.groupId }) : [tab]))
      // The same tabs as before keep the same Set: a new one would render the whole panel again for nothing, and the
      // answer is usually unchanged (the state changes on every step of an agent, the group seldom does).
      .then((list) => {
        if (!live) return;
        const next = new Set(list.map((t) => t.id).filter((id): id is number => id !== undefined));
        setTabs((previous) => (previous !== null && previous.size === next.size && [...next].every((id) => previous.has(id)) ? previous : next));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [sessionKey]);
  return tabs;
}

/**
 * "N style fixes on this site" for the tab this panel belongs to (0.9). The
 * service worker applies the CSS; the panel only counts what Settings holds.
 */
function useSiteStyleCount(): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const tabId = PANEL_TAB;
    if (tabId === null) return;
    let live = true;
    const read = async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!/^https?:/i.test(tab.url ?? '')) {
          if (live) setCount(null);
          return;
        }
        const origin = new URL(tab.url as string).origin;
        const stored = await chrome.storage.local.get(STYLES_KEY);
        if (live) setCount(fixesForSite(normalizeStyles(stored[STYLES_KEY]), origin).length);
      } catch {
        if (live) setCount(null);
      }
    };
    void read();
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[STYLES_KEY]) void read();
    };
    const onUpdated = (updatedTabId: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (updatedTabId === tabId && info.status === 'complete') void read();
    };
    chrome.storage.onChanged.addListener(onChange);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      live = false;
      chrome.storage.onChanged.removeListener(onChange);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);
  return count;
}

/**
 * "Viewing as iPhone 15 · Reset": the agent emulated a device (or zoomed) in
 * this tab (0.9). One line, and the person can end it without waiting for the
 * agent or the session to finish.
 */
function ViewportNotice({ viewports, tabId }: { viewports?: Array<{ tabId: number; label: string }>; tabId: number | null }) {
  if (tabId === null) return null;
  const viewing = (viewports ?? []).find((v) => v.tabId === tabId);
  if (!viewing) return null;
  return (
    <div id="viewport-notice" class="notice notice-muted flex shrink-0 items-center justify-between gap-2">
      <span class="text-[12px]">Viewing as <strong>{viewing.label}</strong><span class="text-fg-2"> · </span></span>
      <button class="btn shrink-0" type="button" onClick={() => sendToBackground('viewport_reset', { tabId })}>Reset</button>
    </div>
  );
}

export function App() {
  const state = useExtensionState();
  const library = useLibrary(state);
  const [workspace, setWorkspace] = useState<Workspace>('activity');
  const [recordError, setRecordError] = useState('');
  const styleFixCount = useSiteStyleCount();
  const [sent, addSent] = useSentMessages();
  // This tab's stored conversation, so closing and reopening the panel (or Chrome) shows it again (D-0.8-7).
  const [history, setHistory] = useState<TranscriptEntry[]>([]);
  useEffect(() => {
    if (PANEL_TAB === null) return;
    let live = true;
    sendToBackground<TranscriptEntry[]>('get_transcript', { tabId: PANEL_TAB })
      .then((entries) => { if (live && Array.isArray(entries)) setHistory(entries); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const clearConversation = () => {
    setHistory([]);
    if (PANEL_TAB !== null) void sendToBackground('clear_transcript', { tabId: PANEL_TAB });
  };
  const scroller = useRef<HTMLElement>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const all = state?.sessions ?? [];
  const agents = all.filter((s) => s.id !== PANEL_SESSION);
  // The built-in workflow runner is not an agent: it shows only when it needs the person.
  const runner = all.filter((s) => s.id === PANEL_SESSION && ((s.approvals ?? []).length > 0 || s.pendingUserAction));
  const inThisTab = (s: AgentSession) => PANEL_TAB === null || (s.tabIds ?? []).includes(PANEL_TAB);
  const here = [...agents.filter(inThisTab), ...runner];
  const elsewhere = agents.filter((s) => !inThisTab(s));
  const hereIds = new Set(here.map((s) => s.id));
  // This panel's conversation: entries that happened in its tab group, plus events that belong to no tab. A reply
  // from an agent that answered a message written here counts even when it does not own the tab (B-15).
  const groupKey = all.map((s) => `${s.id}:${s.tabGroupId ?? ''}:${(s.tabIds ?? []).join(',')}`).join('|');
  const groupTabs = useGroupTabs(groupKey);
  const inGroup = (tabId: number | undefined) => tabId !== undefined && PANEL_TAB !== null
    && (tabId === PANEL_TAB || groupTabs === null || groupTabs.has(tabId));
  const log = (state?.actionLog ?? []).filter((e) => !e.session || PANEL_TAB === null
    || inGroup(e.tabId) || (e.tabId === undefined && hereIds.has(e.session)));
  const listening = here.find((s) => s.listening)?.name ?? null;

  // What the agent is doing right now (src/background/action-log.ts, activity) — the one-line status under the chat.
  const activity = state?.activity ?? null;
  const workingSession = activity ? here.find((s) => s.id === activity.sessionId) : undefined;
  const working = workingSession && activity ? { name: workingSession.name, text: activity.text } : null;
  const agentName = agents.filter(inThisTab)[0]?.name ?? null;
  // The last message's fate, until an answer lands: honest about whether an agent was there to take it.
  const lastSent = sent.length > 0 ? sent[sent.length - 1] : null;
  const answered = lastSent ? log.some((e) => e.source === 'ai' && e.action === 'message' && e.timestamp > lastSent.at) : false;
  const recent = lastSent ? Date.now() - lastSent.at < 15 * 60_000 : false;
  const sentStatus = lastSent && recent && !answered
    ? { text: lastSent.live === false
      ? (agents.length > 0
        ? 'Saved for your agent. It reads this when it next works in this tab.'
        : 'Saved. No agent is connected right now; the next one reads it.')
      : `Sent to ${lastSent.agent ?? 'your agent'}. It reads this on its next step.` }
    : null;

  const port = state?.bridgePort ?? 9334;
  const connection = connectionOf(state, port, agents.length, agents.filter(inThisTab).length);
  const detail = state?.authorizationError ?? state?.conflictReason ?? '';
  // Which Chrome profile this panel is in, and how many are connected (A4). Both
  // arrive with the handshake and the bridge's profiles list (service-worker.ts,
  // connectedProfiles): no extra request, no poll.
  const connectedProfiles = state?.connectedProfiles?.length || state?.profile?.connected || 0;
  const profileLine = state?.connected && state.profile?.label
    ? `This profile: ${state.profile.label} · ${connectedProfiles} connected`
    : null;

  const activate = (id: Workspace, focus = false) => {
    setWorkspace(id);
    if (focus) tabRefs.current[id]?.focus();
  };

  const onTabKey = (e: KeyboardEvent) => {
    const index = TABS.findIndex((t) => t.id === workspace);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (index + 1) % TABS.length;
    if (e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    activate(TABS[next].id, true);
  };

  const onRecord = async () => {
    activate('workflows');
    if (!state?.recording) setRecordError(await startRecording());
  };

  // The mode of this tab's agent: the one its task started in, or the person's own switch.
  const switchedOn = state?.bypass ?? DEFAULT_BYPASS;
  const bypassOn = here.length > 0
    ? here.some((s) => isBypassActive(bypassFor(s.mode, switchedOn)))
    : isBypassActive(switchedOn);

  return (
    <div id="app-shell" class="flex h-screen flex-col">
      <Header connection={connection} bypass={bypassOn} />
      <ConnectionNotice connection={connection} detail={detail} />
      {bypassOn && (
        <div id="bypass-notice" class="notice flex shrink-0 items-center justify-between gap-2">
          <span class="text-[12px]">
            <strong>Bypass mode is on</strong>
            <span class="text-fg-2"> · actions run without asking</span>
          </span>
          <button id="bypass-off-btn" class="btn shrink-0" type="button"
            onClick={() => void sendToBackground('set_bypass_mode', { enabled: false })}>Back to default mode</button>
        </div>
      )}
      {profileLine && (
        <p id="profile-line" class="shrink-0 border-b border-line px-3 py-1 text-[11px] text-fg-2">{profileLine}</p>
      )}
      {styleFixCount !== null && styleFixCount > 0 && (
        <p id="style-fixes-line" class="shrink-0 border-b border-line px-3 py-1 text-[11px] text-fg-2">
          {styleFixCount} style fix{styleFixCount === 1 ? '' : 'es'} on this site
        </p>
      )}
      <ViewportNotice viewports={state?.viewports} tabId={PANEL_TAB} />
      <nav class="workspace-nav shrink-0" role="tablist" aria-label="BrowserZap workspace" onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button key={t.id} id={`workspace-tab-${t.id}`} ref={(el) => { tabRefs.current[t.id] = el; }} class="workspace-tab" type="button" role="tab"
            aria-selected={(workspace === t.id) ? 'true' : 'false'} aria-controls={t.panel} tabIndex={workspace === t.id ? 0 : -1} data-workspace-tab={t.id}
            onClick={() => activate(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      <main id="workspace" ref={scroller} class="min-h-0 flex-1 overflow-y-auto">
        <Chat log={log} sent={sent} history={history} sessions={here} scroller={scroller} hidden={workspace !== 'activity'} onClear={clearConversation} />
        <Workflows state={state} library={library} hidden={workspace !== 'workflows'} notice={recordError} />
      </main>
      <Sessions sessions={here} elsewhere={elsewhere} tabId={PANEL_TAB} connected={Boolean(state?.connected)} activity={activity}
        shared={PANEL_TAB !== null && (state?.sharedTabs ?? []).includes(PANEL_TAB)} />
      <Composer connected={Boolean(state?.connected)} listening={listening} comments={state?.comments ?? { activeTabId: null, comments: [] }}
        recording={Boolean(state?.recording && !state.recording.stopped)} onSent={addSent} onRecord={onRecord}
        agentName={agentName} working={working} sentStatus={sentStatus} />
    </div>
  );
}
