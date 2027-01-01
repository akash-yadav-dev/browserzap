import { useMemo } from 'preact/hooks';
import { describe } from './action-description';
import type { ActionLogEntry } from '../types/protocol';

const LOG_DOT: Record<string, string> = { success: 'bg-ok', error: 'bg-danger', pending: 'bg-warn animate-pulse motion-reduce:animate-none' };

const clock = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Use the existing display-safe log only. Never request raw arguments to expand a call. */
export function ToolCall({ entry, compact = false, onInspect }: {
  entry: ActionLogEntry; compact?: boolean; onInspect?: () => void;
}) {
  const { timestamp, action, details, status } = entry;
  const time = useMemo(() => clock.format(timestamp), [timestamp]);
  const title = useMemo(() => compact ? action : describe(action, details), [compact, action, details]);
  const label = status === 'error' ? 'Failed' : status === 'pending' ? 'Pending' : 'Done';
  return (
    <details class={`group min-w-0 rounded-md text-[12px] open:bg-bg-2 ${compact ? '' : 'log-entry log-source ai'}`}>
      <summary onFocus={onInspect} onClick={onInspect} class="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 hover:bg-bg-2">
        <svg aria-hidden="true" viewBox="0 0 16 16" class="size-3 shrink-0 text-fg-2 group-open:rotate-90" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m6 3 5 5-5 5" /></svg>
        {compact && <span class="shrink-0 font-mono text-[11px] tabular-nums text-fg-2">{time}</span>}
        <span class={`min-w-0 flex-1 break-words ${compact ? 'font-mono' : 'text-fg-1'}`}>{title}</span>
        <span class={`log-status ${status} size-1.5 shrink-0 rounded-full ${LOG_DOT[status] ?? 'bg-fg-2'}`} />
        <span class={status === 'error' ? 'text-danger' : 'text-[11px] text-fg-2'}>{label}</span>
      </summary>
      <div class="mx-3 mb-2 border-l border-line py-1 pl-3">
        <div class="break-words font-mono text-[11px] text-fg-2">{compact ? entry.source : action} · {time}</div>
        {details && <div class="mt-1 whitespace-pre-wrap break-words">{details}</div>}
      </div>
    </details>
  );
}
