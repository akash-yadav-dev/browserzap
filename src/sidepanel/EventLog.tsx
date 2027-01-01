import { useMemo, useState } from 'preact/hooks';
import type { ActionLogEntry } from '../types/protocol';
import { ToolCall } from './ToolCall';

/** Live events from the same tab scope as Chat, newest first. No additional storage. */
export function EventLog({ entries }: { entries: ActionLogEntry[] }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const events = useMemo(() => entries
    .filter((e) => e.action !== 'message' && (!errorsOnly || e.status === 'error'))
    .reverse(), [entries, errorsOnly]);
  return (
    <>
      <div class="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-bg-1 px-3 py-2">
        <span class="text-[11px] text-fg-2">Newest first · {events.length} events</span>
        <label class="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={errorsOnly}
          onChange={event => setErrorsOnly(event.currentTarget.checked)} />Errors only</label>
      </div>
      <p class="px-3 py-2 text-[11px] text-fg-2">Recent activity in memory. Clearing Chat leaves this log intact.</p>
      {events.length === 0 && <p class="p-4 text-center text-[12px] text-fg-2">{errorsOnly ? 'No errors in this log.' : 'Actions will appear here as your agent works.'}</p>}
      <ol class="m-0 list-none divide-y divide-line px-1">
        {events.map((entry, index) => (
          <li key={`${entry.session ?? ''}-${entry.timestamp}-${entry.action}-${events.length - index}`}>
            <ToolCall entry={entry} compact />
          </li>
        ))}
      </ol>
    </>
  );
}
