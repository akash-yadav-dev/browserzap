/**
 * BrowserZap side panel (Preact). One tab, one panel (background/panel-scope.ts):
 * the conversation with the agents working in this tab, their approvals and
 * hand-offs, the message box, and saved workflows.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentSession } from '../types/protocol';
import { PANEL_TAB, useExtensionState } from './api';
import { Chat, type SentMessage } from './Chat';
import { Composer, Sessions } from './Dock';
import { ConnectionNotice, Header, PANEL_SESSION, connectionOf } from './Header';
import { Workflows, startRecording, useLibrary } from './Workflows';

type Workspace = 'activity' | 'workflows';
const TABS: Array<{ id: Workspace; label: string; panel: string }> = [
  { id: 'activity', label: 'Chat', panel: 'log-panel' },
  { id: 'workflows', label: 'Workflows', panel: 'workflows-panel' },
];

/** Messages the person sent from this panel, kept for this browser session only (never on disk). */
const SENT_KEY = `bz_sent_${PANEL_TAB ?? 'any'}`;
const MAX_SENT = 50;

function useSentMessages(): [SentMessage[], (text: string) => void] {
  const [sent, setSent] = useState<SentMessage[]>([]);
  useEffect(() => {
    chrome.storage.session.get(SENT_KEY).then((s) => { if (Array.isArray(s[SENT_KEY])) setSent(s[SENT_KEY]); }).catch(() => {});
  }, []);
  const add = (text: string) => setSent((prev) => {
    const next = [...prev, { at: Date.now(), text, tab: PANEL_TAB }].slice(-MAX_SENT);
    chrome.storage.session.set({ [SENT_KEY]: next }).catch(() => {});
    return next;
  });
  return [sent, add];
}

export function App() {
  const state = useExtensionState();
  const library = useLibrary(state);
  const [workspace, setWorkspace] = useState<Workspace>('activity');
  const [recordError, setRecordError] = useState('');
  const [sent, addSent] = useSentMessages();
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
  // This panel's conversation: the agents in this tab, plus events that belong to no session.
  const log = (state?.actionLog ?? []).filter((e) => !e.session || PANEL_TAB === null || hereIds.has(e.session));

  const port = 9334;
  const connection = connectionOf(state, port, agents.length, agents.filter(inThisTab).length);
  const detail = state?.authorizationError ?? state?.conflictReason ?? '';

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

  return (
    <div id="app-shell" class="flex h-screen flex-col">
      <Header connection={connection} plan={library.plan} device={library.device} onPlanChanged={() => library.refresh()} />
      <ConnectionNotice connection={connection} detail={detail} />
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
        <Chat log={log} sent={sent} sessions={here} scroller={scroller} hidden={workspace !== 'activity'} />
        <Workflows state={state} library={library} hidden={workspace !== 'workflows'} notice={recordError} />
      </main>
      <Sessions sessions={here} elsewhere={elsewhere} tabId={PANEL_TAB} connected={Boolean(state?.connected)}
        shared={PANEL_TAB !== null && (state?.sharedTabs ?? []).includes(PANEL_TAB)} />
      <Composer connected={Boolean(state?.connected)} agents={agents.length} comments={state?.comments ?? { activeTabId: null, comments: [] }}
        recording={Boolean(state?.recording && !state.recording.stopped)} onSent={addSent} onRecord={onRecord} />
    </div>
  );
}
