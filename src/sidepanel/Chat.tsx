/**
 * The conversation: what the agent did in this tab, and what the person said
 * to it. Agent steps sit on the left under the agent's name, the person's own
 * messages on the right, and housekeeping (connections, modes) as small
 * centred lines. Never a form value: the action log carries labels only.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ActionLogEntry, AgentSession } from '../types/protocol';
import { copyText } from './api';
import { CHAT_ENABLED } from './features';
import { PANEL_SESSION } from './Header';
import type { TranscriptEntry } from '../utils/transcript';
import { Markdown } from './markdown';

export interface SentMessage {
  at: number;
  text: string;
  tab: number | null;
  /** The bridge's answer: `live` means an agent was connected to this tab when it was sent. */
  live?: boolean;
  /** The agent it was addressed to, if one was working in this tab. */
  agent?: string;
  batchId?: string;
}

const STARTERS = [
  'Use BrowserZap to read this page and tell me what it is for.',
  'Use BrowserZap to check this page for console errors and failed requests.',
  'Use BrowserZap to fill in this form from my notes, and ask me before you submit.',
];

const timeOf = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const LOG_DOT: Record<string, string> = { success: 'bg-ok', error: 'bg-danger', pending: 'bg-warn animate-pulse motion-reduce:animate-none' };

/**
 * The log keeps the wire names (`fill`, `target=Email value=<12 chars>`); the
 * conversation says what happened in words. Display only: nothing new is read.
 */
function describe(action: string, details?: string): { text: string; detail: string } {
  const target = /target=(.+?)(?= within=| value=| onto=|$)/.exec(details ?? '')?.[1];
  const onto = /onto=(.+?)(?= target=| within=|$)/.exec(details ?? '')?.[1];
  const what = target ? `“${target}”` : '';
  const url = action === 'navigate' ? (details ?? '').replace(/^https?:\/\//, '') : '';
  const words: Record<string, string> = {
    inspect: 'Read the page',
    click: what ? `Clicked ${what}` : 'Clicked',
    fill: what ? `Typed into ${what}` : 'Typed into a field',
    select_option: what ? `Chose an option in ${what}` : 'Chose an option',
    wait_for: 'Waited for the page',
    navigate: url ? `Opened ${url}` : 'Opened a page',
    screenshot: 'Took a screenshot',
    upload: what ? `Attached a file to ${what}` : 'Attached a file',
    console: 'Read the console',
    network: 'Read the network requests',
    press_key: /^text=/.test(details ?? '') ? 'Typed text at the cursor'
      : `Pressed ${(details ?? '').replace(/target=.*$/, '').trim() || 'a key'}`,
    drag: what ? `Dragged ${what}${onto ? ` onto “${onto}”` : ''}` : 'Dragged',
    select_text: what ? `Selected text in ${what}` : 'Selected text',
    hover: what ? `Pointed at ${what}` : 'Pointed at an element',
    scroll: 'Scrolled',
    new_tab: 'Opened a helper tab',
    close_tab: 'Closed a helper tab',
    'Needs approval': 'Asked for your approval',
    'Needs the user to type it': 'Asked you to type this yourself',
    pause: 'Handed the tab to you',
  };
  const text = words[action] ?? action.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  // Keep a detail only when it adds something the sentence does not already say.
  const known = action in words && action !== 'Needs approval' && action !== 'Needs the user to type it' && action !== 'pause';
  return { text, detail: known ? '' : details ?? '' };
}

/**
 * Noise the person does not need in a conversation: the built-in runner coming and going, and connection
 * plumbing the header already shows (its status badge and agent list). Problems (a conflict, a rejected token)
 * still show here.
 */
const PLUMBING = /^(Connected to bridge|Disconnected from bridge|Paired with the bridge automatically|Bridge credentials received|Pairing token (saved|cleared)|Native messaging host (found|not registered)|Agent ".*" (connected|disconnected)|Agent reconnected|Session renamed to|Closed \d+ unused helper tab)/;
const isNoise = (e: ActionLogEntry) => e.session === PANEL_SESSION
  || /"(BrowserZap workflows|native host|version check)"/.test(e.action)
  || (e.source === 'system' && PLUMBING.test(e.action));

/** Steps in a row beyond this fold into "N earlier steps": the latest step and the agent's words stay in view. */
const STEPS_SHOWN = 2;

type Item =
  | { kind: 'agent'; at: number; who: string; key: string; entries: ActionLogEntry[] }
  | { kind: 'me'; at: number; text: string }
  | { kind: 'system'; at: number; entry: ActionLogEntry };

function buildItems(log: ActionLogEntry[], sent: SentMessage[], names: Map<string, string>): Item[] {
  const events = [
    ...log.filter((e) => !isNoise(e)).map((entry) => ({ at: entry.timestamp, entry })),
    ...sent.map((m) => ({ at: m.at, message: m })),
  ].sort((a, b) => a.at - b.at);
  const items: Item[] = [];
  for (const ev of events) {
    if ('message' in ev) {
      items.push({ kind: 'me', at: ev.at, text: ev.message.text });
      continue;
    }
    const e = ev.entry;
    if (e.source !== 'ai') {
      items.push({ kind: 'system', at: e.timestamp, entry: e });
      continue;
    }
    const key = e.session ?? 'agent';
    const last = items[items.length - 1];
    if (last?.kind === 'agent' && last.key === key) last.entries.push(e);
    else items.push({ kind: 'agent', at: e.timestamp, key, who: names.get(key) ?? (e.session ? `Agent ${e.session.slice(0, 4)}` : 'Agent'), entries: [e] });
  }
  return items;
}

type Run = { kind: 'message'; entry: ActionLogEntry } | { kind: 'steps'; steps: ActionLogEntry[] };

/** An agent's entries as runs: each reply on its own, the steps between replies together. */
function runsOf(entries: ActionLogEntry[]): Run[] {
  const runs: Run[] = [];
  for (const e of entries) {
    if (e.action === 'message') { runs.push({ kind: 'message', entry: e }); continue; }
    const last = runs[runs.length - 1];
    if (last?.kind === 'steps') last.steps.push(e);
    else runs.push({ kind: 'steps', steps: [e] });
  }
  return runs;
}

function Step({ e }: { e: ActionLogEntry }) {
  const { text, detail } = describe(e.action, e.details);
  return (
    <div class="log-entry log-source ai msg" title={`${timeOf(e.timestamp)} · ${e.action}`}>
      <span class={`log-status ${e.status} mt-1.5 size-1.5 shrink-0 rounded-full ${LOG_DOT[e.status] ?? 'bg-fg-2'}`} />
      <div class="min-w-0 flex-1">
        <div class="break-words">{text}</div>
        {detail && <div class="text-[11px] text-fg-2">{detail}</div>}
      </div>
    </div>
  );
}

/** A run of steps: the last few, with the earlier ones one click away (a failed step is never folded away). */
function StepRun({ steps }: { steps: ActionLogEntry[] }) {
  const [open, setOpen] = useState(false);
  const folded = open ? [] : steps.slice(0, -STEPS_SHOWN).filter((e) => e.status !== 'error');
  const hidden = new Set(folded);
  return (
    <>
      {folded.length > 1 && (
        <button type="button" class="step-fold btn btn-ghost self-start px-1 text-[11px] text-fg-2" onClick={() => setOpen(true)}>
          {folded.length} earlier steps
        </button>
      )}
      {steps.filter((e) => folded.length <= 1 || !hidden.has(e)).map((e, k) => <Step key={`${e.timestamp}-${k}`} e={e} />)}
    </>
  );
}

/** The stored conversation as the log/sent lists the renderer already knows (background/transcripts.ts). */
function restoredLog(history: TranscriptEntry[]): ActionLogEntry[] {
  return history.filter((h) => h.kind !== 'person').map((h) => ({
    timestamp: h.t,
    source: h.kind === 'system' ? 'system' : 'ai',
    session: h.session,
    action: h.action ?? '',
    details: h.details,
    status: h.status ?? 'success',
  }));
}

function restoredSent(history: TranscriptEntry[]): SentMessage[] {
  return history.filter((h) => h.kind === 'person').map((h) => ({ at: h.t, text: h.text ?? '', tab: null }));
}

/** Live and stored lists overlap after a reload; the same moment and words are one item. */
function dedupe<T>(list: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function Chat({ log, sent, history, sessions, scroller, hidden, onClear }: {
  log: ActionLogEntry[]; sent: SentMessage[]; history: TranscriptEntry[]; sessions: AgentSession[];
  scroller: { current: HTMLElement | null }; hidden: boolean; onClear: () => void;
}) {
  const [clearedAt, setClearedAt] = useState(0);
  const { items, conversation } = useMemo(() => {
    const names = new Map(sessions.map((s) => [s.id, s.name]));
    const allLog = dedupe([...restoredLog(history), ...log], (e) => `${e.timestamp}|${e.action}|${e.details ?? ''}`);
    // The person's message is recorded both by the panel and by the background; a minute plus the text is enough.
    const allSent = dedupe([...restoredSent(history), ...sent], (m) => `${Math.floor(m.at / 60_000)}|${m.text}`);
    const built = buildItems(allLog.filter((e) => e.timestamp > clearedAt).slice(-80), allSent.filter((m) => m.at > clearedAt), names);
    return { items: built, conversation: built.some((i) => i.kind !== 'system') };
  }, [log, sent, history, sessions, clearedAt]);

  // Follow new steps only when the person is already at the bottom.
  const pinned = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => { pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scroller.current]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items.length, log[log.length - 1]?.status]);

  return (
    <section id="log-panel" class="workspace-pane flex min-h-full flex-col" role="tabpanel" aria-labelledby="workspace-tab-activity" tabIndex={0} hidden={hidden}>
      {!conversation && <Welcome />}
      <div id="action-log" class="flex flex-col gap-0.5 px-3 py-2" aria-live="polite">
        {items.map((item, i) => {
          if (item.kind === 'me') {
            return <div key={`me-${item.at}-${i}`} class="msg-user mt-2 whitespace-pre-wrap break-words">{item.text}</div>;
          }
          if (item.kind === 'system') {
            const e = item.entry;
            return (
              <div key={`s-${e.timestamp}-${i}`} class={`log-entry log-source ${e.source} log-status ${e.status} msg-system ${e.status === 'error' ? 'text-danger' : ''}`} title={timeOf(e.timestamp)}>
                {e.action}{e.details ? ` · ${e.details}` : ''}
              </div>
            );
          }
          return (
            <div key={`a-${item.at}-${i}`} class="msg-group">
              <div class="msg-author">
                <img src="logo.svg" width={14} height={14} alt="" class="size-3.5" />
                {item.who}<span class="font-normal text-fg-2">{timeOf(item.at)}</span>
              </div>
              {runsOf(item.entries).map((run, k) => (run.kind === 'message'
                // The agent talking to the person (chat_reply): a speech bubble, not a step.
                ? <div key={`m-${run.entry.timestamp}-${k}`} class="log-entry log-source ai msg-agent break-words" title={timeOf(run.entry.timestamp)}><Markdown text={run.entry.details ?? ''} /></div>
                : <StepRun key={`r-${run.steps[0].timestamp}-${k}`} steps={run.steps} />))}
            </div>
          );
        })}
      </div>
      {items.length > 0 && (
        <div class="mt-auto flex justify-center pb-2">
          <button id="clear-log-btn" class="btn btn-ghost text-[11px]" onClick={() => { setClearedAt(Date.now()); onClear(); }}>Clear conversation</button>
        </div>
      )}
    </section>
  );
}

/** First visit: what this is, in three steps, and something to try. */
function Welcome() {
  const [copied, setCopied] = useState(-1);
  return (
    <div id="activity-empty" class="flex flex-1 flex-col gap-4 px-4 py-6">
      <div class="flex flex-col gap-1">
        <h2 class="m-0 text-[16px] font-semibold tracking-[-0.01em]">Your AI agent, in this tab</h2>
        <p class="hint text-[12px]">BrowserZap lets the agent you already use (Claude Code, Codex, Cursor) work in your browser, with you watching here.</p>
      </div>
      <ol class="m-0 flex list-none flex-col gap-2.5 p-0">
        {[
          ['Ask your agent', 'In your agent, start a request with “Use BrowserZap to…”.'],
          ['Watch it work', 'Each step appears here. Anything risky, like submitting or paying, waits for your Approve.'],
          CHAT_ENABLED
            ? ['Talk to it any time', 'Type below, or point at something on the page. The agent reads it on its next step.']
            : ['Show it what you mean', 'Point at something on the page and leave a note. The agent reads it on its next step.'],
        ].map(([title, text], i) => (
          <li key={title} class="flex gap-2.5">
            <span class="flex size-5 shrink-0 items-center justify-center rounded-full bg-bg-3 text-[11px] font-semibold text-fg-1">{i + 1}</span>
            <span class="flex flex-col gap-0.5"><span class="text-[12px] font-semibold">{title}</span><span class="hint text-[12px]">{text}</span></span>
          </li>
        ))}
      </ol>
      <p class="hint m-0 text-[12px]">
        Chrome shows “BrowserZap started debugging this browser” while the agent works — that is Chrome telling you an
        extension is connected, and pressing <strong>Cancel</strong> on that bar stops the agent.
      </p>
      <div class="flex flex-col gap-1.5">
        <span class="meta">Try one (click to copy, then paste into your agent)</span>
        {STARTERS.map((prompt, i) => (
          <button key={prompt} class="starter" type="button" onClick={async () => { await copyText(prompt); setCopied(i); setTimeout(() => setCopied(-1), 2000); }}>
            {copied === i ? 'Copied. Paste it into your agent.' : prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
