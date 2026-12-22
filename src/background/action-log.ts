/**
 * What the side panel shows about the agent: the activity log (bounded, kept per tab as the conversation, D-0.8-7), the
 * one-line "what it is doing now" status, and the redaction that keeps every value out of both (plan §7).
 * Moved out of service-worker.ts (audit phase 6f); behaviour unchanged.
 */

import type { ActionLogEntry } from '../types/protocol';
import { normalizeEntry, type TranscriptEntry } from '../utils/transcript';
import { broadcastState } from './broadcast';
import { PANEL_SESSION_ID, sessions } from './session-store';
import { appendTranscript } from './transcripts';

export const actionLog: ActionLogEntry[] = [];

/**
 * What the agent is doing right now, for the one-line status in the side panel
 * ("● Claude is working: Clicking “Submit”"). Set when an action arrives, cleared
 * when it answers, so the panel never spins while nothing is happening. The text
 * never contains a typed value (redactParams rules).
 */
let activity: { sessionId: string; text: string; since: number } | null = null;

/** The status line as it is now, for the state the panel reads. */
export function currentActivity(): { sessionId: string; text: string; since: number } | null {
  return activity;
}

/** A short present-tense description of an action, or null when it is not worth showing. */
export function describeActivity(action: string, params: Record<string, unknown> | undefined): string | null {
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

export function setActivity(sessionId: string, text: string): void {
  if (activity && activity.sessionId === sessionId && activity.text === text) return;
  activity = { sessionId, text, since: Date.now() };
  broadcastState();
}

export function clearActivity(sessionId: string): void {
  if (activity?.sessionId !== sessionId) return;
  activity = null;
  broadcastState();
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

export function addLog(entry: Omit<ActionLogEntry, 'timestamp'>): ActionLogEntry {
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
export function redactParams(action: string, params: Record<string, unknown> | undefined): string {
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
