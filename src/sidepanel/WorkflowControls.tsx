import { useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { panelRequest, sendToBackground, type PanelReply } from './api';

/** Keep Stop and Cancel outside every scrolling workspace. */
export function WorkflowControls({ state, review }: { state: ExtensionState | null; review: () => void }) {
  const [failure, setFailure] = useState('');
  const draft = state?.recording;
  const run = state?.workflowRun;
  const active = run && (run.status === 'running' || run.status === 'awaiting_approval');
  if ((!draft || draft.stopped) && !active) return null;

  async function request(pending: Promise<PanelReply>, onDone?: () => void) {
    setFailure('');
    const reply = await pending.catch(() => null);
    if (!reply?.ok) setFailure(reply?.error?.message ?? 'No response. Check the workflow before continuing.');
    else onDone?.();
  }

  return (
    <div class="shrink-0 border-b border-line bg-bg-1 px-3 py-1.5 text-[12px]">
      {draft && !draft.stopped && <div class="flex items-center justify-between gap-2">
        <span class="font-medium">Recording · {draft.steps.length} steps</span>
        <button class="btn btn-primary wf-rec-stop" type="button"
          onClick={() => request(sendToBackground<PanelReply>('record_stop', { draftId: draft.draftId }), review)}>Stop and review</button>
      </div>}
      {active && run && <div class="flex items-center justify-between gap-2">
        <span class="min-w-0 truncate" title={run.workflow}>{run.workflow} · {Math.min(run.stepIndex + 1, run.totalSteps)}/{run.totalSteps}</span>
        <button class="btn btn-danger wf-cancel shrink-0" type="button"
          onClick={() => request(panelRequest('cancel', { runId: run.runId }))}>Cancel run</button>
      </div>}
      {failure && <p class="text-danger" role="alert">{failure}</p>}
    </div>
  );
}
