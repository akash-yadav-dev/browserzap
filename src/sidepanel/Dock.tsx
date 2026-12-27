/**
 * Everything at the bottom of the panel, always in reach: the agent sessions
 * of this tab with their approvals and hand-offs, notes pinned on the page,
 * and the message box.
 */

import { useRef, useState } from 'preact/hooks';
import type { AgentSession, CommentItem, CommentState, ControlMode } from '../types/protocol';
import { CATEGORY_INFO } from '../permissions/rules';
import { approvalText } from '../types/approval-text';
import { panelTab, sendToBackground } from './api';
import { CHAT_ENABLED } from './features';
import { IconClose, IconPin, IconRecord, IconSend } from './icons';

const waitingIn = (s: AgentSession) => (s.approvals ?? []).length + (s.pendingUserAction ? 1 : 0);

/** "https://www.medium.com" → "medium.com", for "Always allow on …". */
const hostOf = (origin: string) => origin.replace(/^https?:\/\/(www\.)?/, '');

/**
 * The person gives this tab to their agent (or takes the offer back). An agent
 * never takes a tab nobody shared; a shared tab is kept, not closed, when the
 * agent's session ends (src/background/tab-ownership.ts, sharedTabs).
 */
function ShareTab({ tabId, shared, connected, agentName }: { tabId: number; shared: boolean; connected: boolean; agentName: string | null }) {
  const toggle = () => sendToBackground('share_tab', { tabId, share: !shared });
  return shared ? (
    <div id="share-tab" class="notice notice-muted m-0 flex items-center justify-between gap-2">
      <span><strong>Shared.</strong> {agentName ? <>Your agent can work in this tab on its next step.</> : <>The next agent action can work in this tab.</>}</span>
      <button class="btn shrink-0" onClick={toggle}>Stop sharing</button>
    </div>
  ) : (
    <div id="share-tab" class="flex items-center justify-between gap-2 rounded-xl border border-dashed border-line px-3 py-2 text-[12px]">
      <span class="text-fg-1">{agentName ? <>Move <strong>{agentName}</strong> to this tab? Its other tab stays open.</> : 'Want your agent to work in this tab?'}</span>
      <button class="btn btn-primary shrink-0" disabled={!connected} onClick={toggle}>{agentName ? 'Work here' : 'Let the agent use this tab'}</button>
    </div>
  );
}

/** Several agents are connected: the person says which one this tab is for. It becomes that agent's workspace. */
function PickAgent({ tabId, agents }: { tabId: number; agents: AgentSession[] }) {
  return (
    <div id="pick-agent" class="flex flex-col gap-1.5 rounded-xl border border-dashed border-line px-3 py-2 text-[12px]">
      <span class="text-fg-1">Which agent should work in this tab? It gets its own tab group.</span>
      <div class="flex flex-wrap gap-1.5">
        {agents.map((s) => (
          <button key={s.id} class="btn join-agent" data-session={s.id} onClick={() => sendToBackground('join_tab', { tabId, sessionId: s.id })}>{s.name}</button>
        ))}
      </div>
    </div>
  );
}

export function Sessions({ sessions, elsewhere, tabId, shared, connected, activity }: {
  sessions: AgentSession[]; elsewhere: AgentSession[]; tabId: number | null; shared: boolean; connected: boolean;
  /** What an agent is doing right now, for the one-line status in its card. */
  activity?: { sessionId: string; text: string } | null;
}) {
  // Offered only on the panel of a real tab that no agent works in yet.
  const offer = tabId !== null && sessions.every((s) => s.id === 'panel');
  if (sessions.length === 0 && elsewhere.length === 0 && !offer) return null;
  const show = (s: AgentSession) => s.activeTabId !== null && chrome.tabs.update(s.activeTabId, { active: true }).catch(() => {});
  return (
    <div id="sessions-container" class="flex shrink-0 flex-col gap-2 px-2 pt-2">
      {/* Agents busy in other tabs are named here, so this panel never looks idle while one works. */}
      {elsewhere.map((s) => (
        <div key={`away-${s.id}`} class={`away-agent notice m-0 flex items-center justify-between gap-2 ${waitingIn(s) > 0 ? '' : 'notice-muted'}`}>
          <span><strong>{s.name}</strong> {waitingIn(s) > 0 ? 'needs you in another tab.' : 'is working in another tab.'}</span>
          <button class="btn shrink-0" onClick={() => show(s)}>Show</button>
        </div>
      ))}
      {offer && elsewhere.length > 1 && <PickAgent tabId={tabId} agents={elsewhere} />}
      {offer && elsewhere.length <= 1 && <ShareTab tabId={tabId} shared={shared} connected={connected} agentName={elsewhere.length === 1 ? elsewhere[0].name : null} />}
      {sessions.map((s) => <SessionCard key={s.id} session={s} activity={activity} />)}
    </div>
  );
}

function SessionCard({ session, activity }: { session: AgentSession; activity?: { sessionId: string; text: string } | null }) {
  const note = useRef<HTMLTextAreaElement>(null);
  const setMode = (mode: ControlMode, userMessage?: string) => sendToBackground('set_control_mode', { sessionId: session.id, data: mode, userMessage });
  const mine = session.controlMode === 'user';
  const waiting = waitingIn(session) > 0;
  // What it is doing right now, from the action in flight (src/background/action-log.ts, activity).
  const doing = activity?.sessionId === session.id ? activity.text : null;
  const status = waiting ? 'waiting for you' : mine ? 'you have control' : doing ? `working: ${doing}` : 'working';
  return (
    <section class="session-card">
      <div class="flex items-center justify-between gap-2">
        <span class="flex min-w-0 items-center gap-1.5">
          <span class={`inline-block size-1.5 shrink-0 rounded-full ${waiting ? 'bg-warn' : mine ? 'bg-fg-2' : 'bg-ok animate-pulse motion-reduce:animate-none'}`} />
          <span class="truncate text-[12px] font-semibold" title={session.id}>{session.name}</span>
          <span class="truncate text-[11px] text-fg-2">{status}</span>
        </span>
        {mine
          ? <button class="mode-btn btn" data-session={session.id} data-mode="collaborative" title="Let the agent continue" onClick={() => setMode('collaborative')}>Hand back</button>
          : <button class="mode-btn btn" data-session={session.id} data-mode="user" title="Pause the agent and use the tab yourself" onClick={() => setMode('user')}>Take over</button>}
      </div>
      {(session.approvals ?? []).map((a) => {
        const { title, place } = approvalText(a.summary);
        return (
        <div key={a.id} class="user-action-alert approval-alert chat-alert border border-warn-line bg-bg-1">
          <h3 class="pill pill-warn m-0 self-start">Needs your approval</h3>
          <p class="m-0 text-[13px] font-medium break-words">{title}</p>
          <p class="meta m-0 break-words">{[a.category ? CATEGORY_INFO[a.category].label : a.risk.replace(/_/g, ' '), hostOf(a.origin), place].filter(Boolean).join(' · ')}</p>
          <div class="mt-1 flex gap-2">
            <button class="btn btn-primary approval-btn flex-1" data-session={session.id} data-approval={a.id} data-decision="approve"
              onClick={() => sendToBackground('decide_approval', { sessionId: session.id, approvalId: a.id, approve: true })}>Approve once</button>
            <button class="btn approval-btn flex-1" data-session={session.id} data-approval={a.id} data-decision="deny"
              onClick={() => sendToBackground('decide_approval', { sessionId: session.id, approvalId: a.id, approve: false })}>Deny</button>
          </div>
          {a.canRemember && (
            <button class="approval-always self-center px-2 py-1 text-[12px] font-medium text-danger underline underline-offset-[3px]" type="button" data-session={session.id} data-approval={a.id}
              onClick={() => sendToBackground('decide_approval', { sessionId: session.id, approvalId: a.id, approve: true, remember: true })}>
              Always allow on {hostOf(a.origin)}
            </button>
          )}
        </div>
        );
      })}
      {session.pendingUserAction && (
        <div class="user-action-alert chat-alert tint-brand">
          <h3 class="m-0 text-[12px] font-semibold">Your turn</h3>
          <p class="m-0">{session.pendingUserAction}</p>
          <textarea ref={note} data-session={session.id} placeholder="Tell the agent what you did (optional)" rows={2} />
          <button class="btn btn-primary w-full user-done-btn" data-session={session.id} onClick={() => {
            const message = note.current?.value.trim() || undefined;
            setMode('collaborative', message);
            if (note.current) note.current.value = '';
          }}>Done, hand back to the agent</button>
        </div>
      )}
    </section>
  );
}

function commentWhere(c: CommentItem): string {
  const comp = c.component as { component?: string; source?: { file?: string; line?: number | null } | null } | null;
  const file = comp?.source?.file ? `${comp.source.file.split(/[\\/]/).slice(-2).join('/')}${comp.source.line ? `:${comp.source.line}` : ''}` : '';
  const what = c.info.name ? `${c.info.role ?? c.info.tag} “${c.info.name}”` : (c.info.role && c.info.role !== 'generic' ? c.info.role : c.info.tag ?? 'element');
  return [what, comp?.component ? `<${comp.component}>` : '', file].filter(Boolean).join(' · ');
}

function readImage(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Notes pinned on page elements (Comment mode), waiting to go out with the next message. */
function PageNotes({ comments, say }: { comments: CommentItem[]; say: (text: string, error?: boolean) => void }) {
  const attach = async (cid: string, file: Blob) => {
    const reply = await sendToBackground<{ ok: boolean; error?: string }>('comment_attach', { cid, dataUrl: await readImage(file) });
    if (!reply?.ok) say(reply?.error ?? 'Could not add the image.', true);
  };
  return (
    <div id="cm-list" class="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
      {comments.map((c) => (
        <div key={c.cid} class="cm-item flex flex-col gap-1 rounded-xl border border-line bg-bg-2 p-2">
          <div class="flex items-center justify-between gap-2">
            <span class="flex min-w-0 items-center gap-1.5"><span class="pill pill-warn">{c.n}</span><span class="meta truncate">{commentWhere(c)}</span></span>
            <button class="icon-btn cm-delete size-6" title="Remove this note" aria-label="Remove this note" onClick={() => sendToBackground('comment_delete', { cid: c.cid })}><IconClose /></button>
          </div>
          <textarea class="cm-text h-12" data-cid={c.cid} maxLength={2000} spellcheck defaultValue={c.text}
            onBlur={(e) => sendToBackground('comment_update', { cid: c.cid, text: (e.target as HTMLTextAreaElement).value })}
            onPaste={(e) => {
              const image = Array.from(e.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))?.getAsFile();
              if (!image) return;
              e.preventDefault();
              void attach(c.cid, image);
            }} />
          {(c.screenshot || c.attachments.length > 0) && (
            <div class="flex flex-wrap items-start gap-1.5">
              {c.screenshot && <img src={`data:image/png;base64,${c.screenshot}`} alt="The element" class="max-h-16 max-w-full rounded border border-line object-contain" />}
              {c.attachments.map((a, i) => (
                <span key={i} class="relative inline-block">
                  <img src={`data:${a.mimeType};base64,${a.data}`} alt={`Attached image ${i + 1}`} class="max-h-16 max-w-[6rem] rounded border border-line object-contain" />
                  <button class="btn btn-ghost cm-detach absolute right-0 top-0 px-1 py-0 text-[10px]" title="Remove image" onClick={() => sendToBackground('comment_detach', { cid: c.cid, index: i })}>×</button>
                </span>
              ))}
            </div>
          )}
          {c.attachments.length < 3 && (
            <label class="meta cursor-pointer self-start hover:text-fg-0">+ Add image
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="cm-file hidden"
                onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void attach(c.cid, f); }} />
            </label>
          )}
        </div>
      ))}
    </div>
  );
}

export function Composer({ connected, listening, comments, recording, onSent, onRecord, agentName, working, sentStatus }: {
  connected: boolean; listening: string | null; comments: CommentState; recording: boolean;
  onSent: (text: string, info?: { live?: boolean; agent?: string; batchId?: string }) => void; onRecord: () => void;
  /** The agent that owns this tab, for "Sent to <name>". */
  agentName: string | null;
  /** What an agent is doing right now, if it is this tab's agent. */
  working: { name: string; text: string } | null;
  /** What happened to the last message ("Sent to …", "Saved, no agent connected"), until an answer arrives. */
  sentStatus: { text: string } | null;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const say = (t: string, error = false) => setMessage(t ? { text: t, error } : null);
  const pointing = comments.activeTabId !== null;
  const notes = comments.comments;
  const canSend = connected && !busy && ((CHAT_ENABLED && text.trim().length > 0) || notes.length > 0);

  const togglePointing = async () => {
    if (pointing) {
      await sendToBackground('comment_stop');
      say('');
      return;
    }
    const tab = await panelTab();
    const reply = await sendToBackground<{ ok: boolean; error?: string }>('comment_start', { tabId: tab?.id });
    say(reply?.ok ? 'Click anything on the page, write a note, press Save. Esc stops.' : reply?.error ?? 'Could not point at this page.', !reply?.ok);
  };

  const send = async () => {
    if (!canSend) return;
    setBusy(true);
    try {
      const tab = await panelTab();
      const page = tab?.url ? { url: tab.url, title: tab.title ?? '' } : null;
      const typed = CHAT_ENABLED ? text.trim() : '';
      // Addressed to the agent that owns this tab; a question typed with notes goes with them in one batch.
      if (notes.length) {
        const reply = await sendToBackground<{ ok: boolean; error?: string; batchId?: string; session?: string | null; live?: boolean }>('comment_send', { tabId: tab?.id, text: typed, page });
        if (!reply?.ok) return say(reply?.error ?? 'Could not send the notes.', true);
        if (typed) onSent(typed, { live: reply?.live, agent: agentName ?? undefined, batchId: reply?.batchId });
        onSent(`Sent ${notes.length} note${notes.length === 1 ? '' : 's'} on the page.`, { live: reply?.live, agent: agentName ?? undefined });
      } else if (typed) {
        const reply = await sendToBackground<{ ok: boolean; error?: string; batchId?: string; session?: string | null; live?: boolean }>('send_message', { text: typed, page, tabId: tab?.id });
        if (!reply?.ok) return say(reply?.error ?? 'Could not send the message.', true);
        onSent(typed, { live: reply?.live, agent: agentName ?? undefined, batchId: reply?.batchId });
      }
      if (typed) setText('');
      say('');
    } finally {
      setBusy(false);
    }
  };

  const placeholder = notes.length ? 'Add a message to your notes (optional)' : 'Message your agent…';

  return (
    <footer id="composer" class="shrink-0 p-2">
      <div class="composer">
        {notes.length > 0 && <PageNotes comments={notes} say={say} />}
        {/* Always typeable: a draft is kept while the panel reconnects; only Send waits for the connection. */}
        {CHAT_ENABLED && <textarea id="message-input" class="composer-input" rows={2} placeholder={placeholder} value={text} maxLength={2000}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send();
            }
          }} />}
        {!CHAT_ENABLED && notes.length === 0 && (
          <span class="px-1 text-[12px] text-fg-2">Point at something on the page to leave your agent a note, or teach it a task.</span>
        )}
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex items-center gap-1.5">
            <button id="composer-comment-btn" class="chip" type="button" aria-pressed={pointing ? 'true' : 'false'}
              title="Click elements on this page and attach a note to each" onClick={togglePointing}>
              <IconPin /><span>{pointing ? 'Done pointing' : 'Point at page'}</span>
            </button>
            <button id="composer-record-btn" class="chip" type="button" aria-pressed={recording ? 'true' : 'false'}
              title="Do a task once in this tab; BrowserZap saves it as a workflow you can replay" onClick={onRecord}>
              <IconRecord /><span>{recording ? 'Recording…' : 'Record'}</span>
            </button>
          </div>
          {CHAT_ENABLED ? (
            <button id="message-send-btn" class="send-btn" type="button" disabled={!canSend} title="Send (Enter)" aria-label="Send" onClick={send}>
              <IconSend />
            </button>
          ) : notes.length > 0 && (
            <button id="cm-send-btn" class="btn btn-primary" type="button" disabled={!canSend} onClick={send}>
              Send {notes.length} note{notes.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      </div>
      <p id="cm-message" class={`hint mt-1.5 px-1 ${message?.error ? 'text-danger' : ''}`} role="status">
        {message?.text ?? (!connected
          ? 'Connecting to BrowserZap…'
          : working ? <span id="working-hint" class="text-ok">● {working.name} is working: {working.text}</span>
          : listening ? <span id="listening-hint" class="text-ok">● {listening} is listening and answers here.</span>
          : sentStatus ? <span id="sent-status" class="text-fg-1">{sentStatus.text}</span>
          : CHAT_ENABLED ? 'Your agent reads this when it next acts. To get answers right away, ask it to listen to you in BrowserZap.'
          : 'Your agent reads your notes the next time it uses the browser.')}
      </p>
    </footer>
  );
}
