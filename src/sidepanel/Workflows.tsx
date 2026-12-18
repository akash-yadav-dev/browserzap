/**
 * Workflows: the library, a run in progress, and teach-by-demonstration.
 * Class names such as .wf-open, .wf-start and .wf-many-text are test hooks.
 * Values typed for a run are kept only for "Continue" and never stored.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { panelRequest, panelTab, sendToBackground } from './api';
import type { DeviceInfo, PlanInfo } from './Header';

interface WorkflowSummary { name: string; description?: string; version?: number; steps?: number; params?: string[]; origins?: string[]; broken?: string }
interface WorkflowDetail { name: string; params: Record<string, { description?: string; default?: string }> }
interface LastRun { at: string; ok: boolean; code: string | null; stoppedAt: number | null; completedSteps: number; totalSteps: number; summary: string }

const isSensitiveParam = (spec?: { description?: string }) => /is sensitive/.test(spec?.description ?? '');
const words = (code: string | null | undefined, fallback = 'failed') => (code ?? fallback).toLowerCase().replace(/_/g, ' ');

/** The library, loaded from the bridge; reloaded when the bridge (re)connects and when a run ends. */
export function useLibrary(state: ExtensionState | null) {
  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [lastRuns, setLastRuns] = useState<Record<string, LastRun>>({});
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  const [device, setDevice] = useState<DeviceInfo | null>(null);
  const [error, setError] = useState('');

  const refresh = async () => {
    const reply = await panelRequest('list');
    if (!reply?.ok) {
      setItems([]);
      setError(reply?.error?.message ?? 'Could not load workflows.');
      return;
    }
    setItems((reply.data?.workflows as WorkflowSummary[]) ?? []);
    setLastRuns((reply.data?.lastRuns as Record<string, LastRun>) ?? {});
    setPlan((reply.data?.plan as PlanInfo | undefined) ?? null);
    setDevice((reply.data?.device as DeviceInfo | undefined) ?? null);
    setError('');
  };

  const connected = Boolean(state?.connected);
  useEffect(() => { void refresh(); }, [connected]);
  const run = state?.workflowRun;
  const finished = run && !['running', 'awaiting_approval'].includes(run.status) ? `${run.runId}:${run.status}` : '';
  useEffect(() => { if (finished) void refresh(); }, [finished]);

  return { items, lastRuns, plan, device, error, refresh };
}

export async function startRecording(): Promise<string> {
  const tab = await panelTab();
  const reply = await sendToBackground<{ ok: boolean; error?: string }>('record_start', { tabId: tab?.id });
  return reply?.ok ? '' : reply?.error ?? 'Could not start recording.';
}

export function Workflows({ state, library, hidden, notice }: {
  state: ExtensionState | null; library: ReturnType<typeof useLibrary>; hidden: boolean; notice: string;
}) {
  const [message, setMessage] = useState<{ text: string; error: boolean }>({ text: '', error: false });
  const [open, setOpen] = useState<WorkflowDetail | null>(null);
  const [dismissed, setDismissed] = useState('');
  const runParams = useRef<Record<string, string>>({});
  const say = (text: string, error = false) => setMessage({ text, error });
  useEffect(() => { if (notice) say(notice, true); }, [notice]);

  const run = state?.workflowRun && state.workflowRun.runId !== dismissed ? state.workflowRun : null;

  const openForm = async (name: string) => {
    const reply = await panelRequest('get', { name });
    if (!reply?.ok) return say(reply?.error?.message ?? 'Could not open the workflow.', true);
    setOpen(reply.data!.workflow as WorkflowDetail);
  };

  const start = async (form: HTMLElement, name: string) => {
    const params: Record<string, string> = {};
    for (const [key, spec] of Object.entries(open?.params ?? {})) if (isSensitiveParam(spec)) params[key] = '';
    form.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((input) => { params[input.dataset.param!] = input.value; });
    runParams.current = params;
    const reply = await panelRequest('run', { name, params });
    if (!reply?.ok) return say(reply?.error?.message ?? 'Could not start the run.', true);
    say('');
    setDismissed('');
    setOpen(null);
  };

  const startMany = async (form: HTMLElement, name: string) => {
    const text = (form.querySelector('.wf-many-text') as HTMLTextAreaElement).value;
    const reply = await panelRequest('run_batch', { name, text });
    if (!reply?.ok) return say(reply?.error?.message ?? 'Could not start the runs.', true);
    say('');
    setDismissed('');
    setOpen(null);
  };

  return (
    <section id="workflows-panel" class="workspace-pane flex flex-col gap-2 p-3" role="tabpanel" aria-labelledby="workspace-tab-workflows" tabIndex={0} hidden={hidden}>
      <div class="flex items-center justify-between">
        <div class="flex flex-col">
          <h2 class="m-0 text-[13px] font-semibold">Saved workflows</h2>
          <span class="hint">Tasks you showed once, replayed for you.</span>
        </div>
        <div class="flex gap-1.5">
          <button id="wf-record-btn" class="btn" title="Record what you do in this tab" onClick={async () => say(await startRecording(), true)}>Record</button>
          <button id="wf-refresh-btn" class="btn btn-ghost" onClick={() => library.refresh()}>Refresh</button>
        </div>
      </div>
      <Recording recording={state?.recording ?? null} say={say} onSaved={() => library.refresh()} />
      <div id="wf-run">
        {run && <RunCard run={run} onDismiss={() => { setDismissed(run.runId); runParams.current = {}; }} say={say} params={runParams} />}
      </div>
      <p id="wf-message" class={`hint ${message.error ? 'text-danger' : ''}`} role="status">{message.text || library.error}</p>
      <div id="wf-list" class="flex flex-col gap-2">
        {library.items.length === 0
          ? <div class="rounded-xl border border-dashed border-line p-3 text-center"><p class="hint">No workflows yet. Press <b>Record</b>, do a task once in this tab, then save it.</p></div>
          : library.items.map((wf) => {
            if (wf.broken) return <div key={wf.name} class="card"><span class="break-words font-semibold">{wf.name}</span><span class="meta">Cannot be used: {wf.broken}</span></div>;
            const last = library.lastRuns[wf.name];
            const form = open?.name === wf.name ? open : null;
            return (
              <div key={wf.name} class="card">
                <div class="flex items-center justify-between gap-2">
                  <span class="break-words font-semibold">{wf.name}</span>
                  {last
                    ? <span class={`pill ${last.ok ? 'pill-ok' : last.code === 'USER_ACTION_REQUIRED' ? 'pill-warn' : 'pill-bad'}`}>{last.ok ? 'last run ok' : words(last.code)}</span>
                    : <span class="pill pill-muted">never run</span>}
                </div>
                {wf.description && <span class="meta">{wf.description}</span>}
                <span class="meta">{wf.steps ?? 0} steps · {(wf.origins ?? []).join(', ')}{last ? ` · ${new Date(last.at).toLocaleString()}` : ''}</span>
                {last && !last.ok && <span class="meta">{last.summary}</span>}
                {form
                  ? <ParamForm detail={form} onStart={start} onStartMany={startMany} onClose={() => setOpen(null)} />
                  : <div class="flex flex-wrap gap-1.5"><button class="btn btn-primary wf-open" data-name={wf.name} onClick={() => openForm(wf.name)}>Run…</button></div>}
              </div>
            );
          })}
      </div>
    </section>
  );
}

function ParamForm({ detail, onStart, onStartMany, onClose }: {
  detail: WorkflowDetail; onStart: (form: HTMLElement, name: string) => void; onStartMany: (form: HTMLElement, name: string) => void; onClose: () => void;
}) {
  const form = useRef<HTMLDivElement>(null);
  const entries = Object.entries(detail.params ?? {});
  const names = entries.filter(([, spec]) => !isSensitiveParam(spec)).map(([key]) => key);
  return (
    <div ref={form} class="wf-form flex flex-col gap-1.5" data-name={detail.name}>
      {entries.length === 0 && <span class="meta">No values needed.</span>}
      {entries.map(([key, spec]) => isSensitiveParam(spec)
        ? <label key={key} class="meta flex flex-col gap-0.5">{key}<span class="meta">Sensitive: the run pauses and you type it yourself in the page.</span></label>
        : <label key={key} class="meta flex flex-col gap-0.5">{spec.description || key}
          <input type="text" data-param={key} defaultValue={spec.default ?? ''} autocomplete="off" spellcheck={false} /></label>)}
      <div class="flex flex-wrap gap-1.5">
        <button class="btn btn-primary wf-start" data-name={detail.name} onClick={() => onStart(form.current!, detail.name)}>Start</button>
        <button class="btn btn-ghost wf-close" onClick={onClose}>Close</button>
      </div>
      {names.length > 0 && (
        // Pro: one run per row, unattended. The bridge parses the list and refuses it on the free plan.
        <details class="wf-many">
          <summary class="meta cursor-pointer">Run for many (Pro)</summary>
          <div class="mt-1.5 flex flex-col gap-1.5">
            <label class="meta flex flex-col gap-0.5">One row per run. First row: {names.join(',')}{names.length === 1 ? ' (or just one value per line)' : ''}
              <textarea class="wf-many-text h-24 font-mono" spellcheck={false} placeholder={names.join(',')} /></label>
            <span class="meta">Runs one after the other. A row that fails is reported and the next one runs.</span>
            <div class="flex flex-wrap gap-1.5"><button class="btn btn-primary wf-start-many" data-name={detail.name} onClick={() => onStartMany(form.current!, detail.name)}>Run all</button></div>
          </div>
        </details>
      )}
    </div>
  );
}

function Recording({ recording, say, onSaved }: { recording: ExtensionState['recording']; say: (t: string, e?: boolean) => void; onSaved: () => void }) {
  const name = useRef<HTMLInputElement>(null);
  const desc = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLInputElement>(null);
  const overwrite = useRef<HTMLInputElement>(null);
  if (!recording) return <div id="wf-recording" />;
  const steps = (
    <ol class="m-0 flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">
      {recording.steps.map((s, i) => (
        <li key={i}>{s.label}
          {s.sensitive && <span class="ml-1 text-[10px] font-bold text-accent" title="You type this yourself on every run">sensitive</span>}
          {s.ambiguous && <span class="ml-1 text-[10px] font-bold text-warn" title="This target is not unique; the run may stop here">check</span>}
          {i > 0 && <button class="btn btn-ghost wf-remove ml-1 px-1 py-0 text-[10px]" title="Remove this step" onClick={() => sendToBackground('record_remove_step', { index: i })}>✕</button>}
        </li>
      ))}
    </ol>
  );
  if (!recording.stopped) {
    return (
      <div id="wf-recording">
        <div class="card border-danger/40 bg-danger/10">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold"><span class="mr-1.5 inline-block size-2 animate-pulse rounded-full bg-danger motion-reduce:animate-none" />Recording</span>
            <span class="meta">{recording.steps.length} steps</span>
          </div>
          <span class="meta">Do the task in this tab as you normally would. Only your own clicks and typing are recorded.</span>
          {steps}
          <div class="flex flex-wrap gap-1.5">
            <button class="btn btn-primary wf-rec-stop" onClick={() => sendToBackground('record_stop')}>Stop</button>
            <button class="btn btn-ghost wf-rec-discard" onClick={() => sendToBackground('record_discard')}>Discard</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div id="wf-recording">
      <div class="card border-accent/40 bg-accent/10">
        <div class="flex items-center justify-between gap-2"><span class="font-semibold">Review and save</span><span class="meta">{recording.steps.length} steps</span></div>
        {steps}
        <div class="wf-form flex flex-col gap-1.5">
          <label class="meta flex flex-col gap-0.5">Name (lowercase letters, digits, - and _)<input ref={name} type="text" id="wf-save-name" placeholder="e.g. enable-comments" autocomplete="off" spellcheck={false} /></label>
          <label class="meta flex flex-col gap-0.5">Description<input ref={desc} type="text" id="wf-save-desc" autocomplete="off" /></label>
          <label class="meta flex flex-row items-center gap-1.5"><input ref={keep} type="checkbox" id="wf-save-keep" /> Keep what I typed as default values</label>
          <label class="meta flex flex-row items-center gap-1.5"><input ref={overwrite} type="checkbox" id="wf-save-overwrite" /> Replace a workflow with the same name</label>
          <div class="flex flex-wrap gap-1.5">
            <button class="btn btn-primary wf-rec-save" onClick={async () => {
              const n = name.current?.value.trim() ?? '';
              const reply = await sendToBackground<{ ok: boolean; error?: { message: string } }>('record_save', {
                name: n, description: desc.current?.value.trim() ?? '', keepValues: keep.current?.checked === true, overwrite: overwrite.current?.checked === true,
              });
              say(reply?.ok ? `Saved "${n}".` : reply?.error?.message ?? 'Could not save.', !reply?.ok);
              if (reply?.ok) onSaved();
            }}>Save workflow</button>
            <button class="btn btn-ghost wf-rec-discard" onClick={() => sendToBackground('record_discard')}>Discard</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function RunCard({ run, onDismiss, say, params }: {
  run: NonNullable<ExtensionState['workflowRun']>; onDismiss: () => void; say: (t: string, e?: boolean) => void; params: { current: Record<string, string> };
}) {
  const active = run.status === 'running' || run.status === 'awaiting_approval';
  const pill = run.status === 'completed' ? 'ok' : active || run.status === 'needs_user' ? 'warn' : 'bad';
  const batch = run.batch;
  return (
    <div class="card border-accent/40 bg-accent/10">
      <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold">{run.workflow}</span><span class={`pill pill-${pill}`}>{run.status.replace(/_/g, ' ')}</span></div>
      {!(batch && !active) && <span class="meta">Step {Math.min(run.stepIndex + 1, run.totalSteps)} of {run.totalSteps}</span>}
      {batch && (
        <>
          <span class="meta">{active ? `Set ${batch.index + 1} of ${batch.total} · ` : ''}{batch.done} done{batch.failed ? ` · ${batch.failed} need attention` : ''}</span>
          {batch.attention.length > 0 && (
            <ul class="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
              {batch.attention.map((a, i) => (
                <li key={i} class="rounded-md border border-danger/30 bg-danger/5 px-2 py-1">
                  <span class="font-semibold">{a.label}</span>: {a.step ? `step ${a.step} (${a.tool ?? ''}${a.target ? ` ${a.target}` : ''})` : 'did not start'} — {words(a.code)}{a.cause ? `, ${a.cause.replace(/_/g, ' ')}` : ''}
                  {a.screenshot && <span class="meta block break-all" title="Saved on this computer">Screenshot: {a.screenshot}</span>}
                </li>
              ))}
            </ul>
          )}
          {batch.report && <span class="meta break-all">Report: {batch.report}</span>}
        </>
      )}
      <span class="meta">{run.summary}</span>
      {run.status === 'awaiting_approval' && <span class="text-[12px] font-semibold">Approve or deny the step at the bottom of the panel.</span>}
      {run.nextAction && <span class="text-[12px] font-semibold">{run.nextAction}</span>}
      {!(batch && !active) && run.steps.length > 0 && (
        <ol class="m-0 flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">
          {run.steps.map((s, i) => <li key={i}>{s.ok ? '✓' : '✗'} {s.tool}{s.ok ? '' : ` — ${s.summary}`}</li>)}
        </ol>
      )}
      <div class="flex flex-wrap gap-1.5">
        {active && <button class="btn btn-danger wf-cancel" onClick={() => panelRequest('cancel')}>Cancel run</button>}
        {batch?.canRerun && !active && <button class="btn btn-primary wf-rerun-failed" onClick={async () => {
          const reply = await panelRequest('rerun_failed');
          say(reply?.ok ? '' : reply?.error?.message ?? 'Could not run the failed sets again.', !reply?.ok);
        }}>Re-run failed</button>}
        {run.canContinueFrom !== null && !active && <button class="btn btn-primary wf-continue" data-name={run.workflow} data-start={run.canContinueFrom} onClick={async () => {
          const reply = await panelRequest('continue', { name: run.workflow, params: params.current, startAt: Number(run.canContinueFrom) });
          say(reply?.ok ? '' : reply?.error?.message ?? 'Could not continue.', !reply?.ok);
        }}>Continue</button>}
        {!active && <button class="btn btn-ghost wf-dismiss" onClick={onDismiss}>Dismiss</button>}
      </div>
    </div>
  );
}
