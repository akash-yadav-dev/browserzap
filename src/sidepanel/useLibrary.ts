import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { panelRequest } from './api';

interface WorkflowSummary {
  name: string;
  description?: string;
  version?: number;
  steps?: number;
  params?: string[];
  origins?: string[];
  broken?: string;
}

interface LastRun {
  at: string;
  ok: boolean;
  code: string | null;
  stoppedAt: number | null;
  completedSteps: number;
  totalSteps: number;
  summary: string;
}

/** The library, loaded from the bridge; reloaded when the bridge (re)connects and when a run ends. */
export function useLibrary(state: ExtensionState | null) {
  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [lastRuns, setLastRuns] = useState<Record<string, LastRun>>({});
  const [error, setError] = useState('');
  const generation = useRef(0);
  const [loading, setLoading] = useState(true);
  const connected = Boolean(state?.connected);

  const refresh = async () => {
    const request = ++generation.current;
    setLoading(connected);
    setError('');
    if (!connected) {
      setItems([]);
      setLastRuns({});
      return;
    }
    const reply = await panelRequest('list').catch(() => null);
    if (request !== generation.current) return;
    setLoading(false);
    if (!reply?.ok) {
      setError(reply?.error?.message ?? 'Could not load workflows.');
      return;
    }
    setItems((reply.data?.workflows as WorkflowSummary[]) ?? []);
    setLastRuns((reply.data?.lastRuns as Record<string, LastRun>) ?? {});
    setError('');
  };

  const run = state?.workflowRun;
  const finished = run && !['running', 'awaiting_approval'].includes(run.status) ? `${run.runId}:${run.status}` : '';
  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [connected, finished]);

  return { items, lastRuns, error, loading, connected, refresh };
}
