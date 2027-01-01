/**
 * Workflows: the library, a run in progress, and teach-by-demonstration.
 * Class names such as .wf-open, .wf-start and .wf-many-text are test hooks.
 * Values typed for a run are kept only for "Continue" and never stored.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExtensionState } from '../types/protocol';
import { panelRequest, panelTab, sendToBackground } from './api';

import { useLibrary } from './useLibrary';
export { useLibrary };

interface WorkflowDetail { name: string; version: number; params: Record<string, { description?: string; default?: string }> }
const isSensitiveParam = (spec?: { description?: string }) => /is sensitive/.test(spec?.description ?? '');
const words = (code: string | null | undefined, fallback = 'failed') => (code ?? fallback).toLowerCase().replace(/_/g, ' ');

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
  const stale = !library.connected || library.loading || Boolean(library.error);
  useEffect(() => {
    if (open && !library.items.some(wf => wf.name === open.name && wf.version === open.version && !wf.broken)) {
      setOpen(null);
      say('The workflow changed. Refresh and review it before running.', true);
    }
  }, [library.items, open]);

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
    const reply = await panelRequest('run', { name, params, expectedVersion: open?.version });
    if (!reply?.ok) return say(reply?.error?.message ?? 'Could not start the run.', true);
    say('');
    setDismissed('');
    setOpen(null);
  };

  const startMany = async (form: HTMLElement, name: string) => {
    const text = (form.querySelector('.wf-many-text') as HTMLTextAreaElement).value;
    const reply = await panelRequest('run_batch', { name, text, expectedVersion: open?.version });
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
          <button id="wf-record-btn" class="btn" title="Record what you do in this tab" onClick={async () => {
            if (state?.recording) {
              document.getElementById(state.recording.stopped ? 'wf-save-name' : 'wf-recording')?.scrollIntoView({ block: 'nearest' });
              if (state.recording.stopped) document.getElementById('wf-save-name')?.focus();
              return;
            }
            say(await startRecording(), true);
          }}>{state?.recording ? (state.recording.stopped ? 'Review draft' : 'Recording') : 'Record'}</button>
          <button id="wf-refresh-btn" class="btn btn-ghost" onClick={() => library.refresh()}>Refresh</button>
        </div>
      </div>
      <Recording key={state?.recording?.draftId ?? 'empty'} recording={state?.recording ?? null} say={say} onSaved={() => library.refresh()} />
      <div id="wf-run">
        {run && <RunCard run={run} onDismiss={() => { setDismissed(run.runId); runParams.current = {}; }} say={say} params={runParams} />}
      </div>
      <p id="wf-message" class={`hint ${message.error ? 'text-danger' : ''}`} role="status">{message.text}</p>
      {library.error && <div role="alert" class="hint text-danger">
        {library.error} <button type="button" class="btn" onClick={() => void library.refresh()}>Retry</button>
      </div>}
      <fieldset id="wf-list" disabled={stale} class="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        {!library.connected ? <p class="hint">Connect the bridge to see saved workflows.</p>
          : library.items.length === 0 && library.loading ? <p class="hint" role="status">Loading workflows…</p>
          : library.items.length === 0 && library.error ? null
          : library.items.length === 0
          ? <div class="rounded-xl border border-dashed border-line p-3 text-center"><p class="hint">No workflows yet. Press <b>Record</b>, do a task once in this tab, then save it.</p></div>
          : library.items.map((wf) => {
            if (wf.broken) return <div key={wf.name} class="card"><span class="break-words font-semibold">{wf.name}</span><span class="meta">Cannot be used: {wf.broken}</span></div>;
            const last = library.lastRuns[wf.name];
            const form = open?.name === wf.name && open.version === wf.version ? open : null;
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
      </fieldset>
    </section>
  );
}

function ParamForm({ detail, onStart, onStartMany, onClose }: {
  detail: WorkflowDetail; onStart: (form: HTMLElement, name: string) => void; onStartMany: (form: HTMLElement, name: string) => void; onClose: () => void;
}) {
  const form = useRef<HTMLDivElement>(null);
  const entries = Object.entries(detail.params ?? {});
  const names = entries.filter(([, spec]) => !isSensitiveParam(spec)).map(([key]) => key);
  const [many, setMany] = useState(false);
  return (
    <div ref={form} class="wf-form flex flex-col gap-1.5" data-name={detail.name}>
      {names.length > 0 && <div class="flex gap-1" role="group" aria-label="Run scope">
        <button type="button" class="btn" aria-pressed={many ? 'false' : 'true'} onClick={() => setMany(false)}>Run once</button>
        <button type="button" class="btn wf-many" aria-pressed={many ? 'true' : 'false'} onClick={() => setMany(true)}>Run multiple</button>
      </div>}
      <div hidden={many} class="flex flex-col gap-1.5">
        {entries.length === 0 && <span class="meta">No values needed.</span>}
        {entries.map(([key, spec]) => isSensitiveParam(spec)
          ? <label key={key} class="meta flex flex-col gap-0.5">{key}<span class="meta">Sensitive: the run pauses and you type it yourself in the page.</span></label>
          : <label key={key} class="meta flex flex-col gap-0.5">{spec.description || key}
            <input type="text" data-param={key} defaultValue={spec.default ?? ''} autocomplete="off" spellcheck={false} /></label>)}
      </div>
      {names.length > 0 && (
        <div hidden={!many} class="flex flex-col gap-1.5">
            <label class="meta flex flex-col gap-0.5">One row per run. First row: {names.join(',')}{names.length === 1 ? ' (or just one value per line)' : ''}
              <textarea class="wf-many-text h-24 font-mono" spellcheck={false} placeholder={names.join(',')} /></label>
            <span class="meta">Runs one after the other. A row that fails is reported and the next one runs.</span>
        </div>
      )}
      <div class="flex flex-wrap gap-1.5">
        {many
          ? <button class="btn btn-primary wf-start-many" data-name={detail.name} onClick={() => onStartMany(form.current!, detail.name)}>Run all</button>
          : <button class="btn btn-primary wf-start" data-name={detail.name} onClick={() => onStart(form.current!, detail.name)}>Start</button>}
        <button class="btn btn-ghost wf-close" onClick={onClose}>Close</button>
      </div>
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
    <ol class="m-0 max-h-44 overflow-y-auto flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">
      {recording.steps.map((s, i) => (
        <li key={i}>{s.label}
          {s.sensitive && <span class="block text-[11px] text-accent">You enter this value on each run.</span>}
          {s.ambiguous && <span class="block text-[11px] text-warn">Multiple matches. Remove this step or record it again with a more specific target.</span>}
          {i > 0 && <button class="btn btn-ghost wf-remove ml-1 px-1 py-0 text-[10px]" title="Remove this step" onClick={() => sendToBackground('record_remove_step', { draftId: recording.draftId, index: i })}>✕</button>}
        </li>
      ))}
    </ol>
  );
  if (!recording.stopped) {
    return (
      <div id="wf-recording">
        <div class="card tint-bad">
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold"><span class="mr-1.5 inline-block size-2 animate-pulse rounded-full bg-danger motion-reduce:animate-none" />Recording</span>
            <span class="meta">{recording.steps.length} steps</span>
          </div>
          <span class="meta">Do the task in this tab as you normally would. Only your own clicks and typing are recorded.</span>
          {steps}
          <div class="flex flex-wrap gap-1.5">

            <button class="btn btn-ghost wf-rec-discard" onClick={() => sendToBackground('record_discard', { draftId: recording.draftId })}>Discard</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div id="wf-recording">
      <div class="card tint-brand">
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
                draftId: recording.draftId, name: n, description: desc.current?.value.trim() ?? '', keepValues: keep.current?.checked === true, overwrite: overwrite.current?.checked === true,
              });
              say(reply?.ok ? `Saved "${n}".` : reply?.error?.message ?? 'Could not save.', !reply?.ok);
              if (reply?.ok) onSaved();
            }}>Save workflow</button>
            <button class="btn btn-ghost wf-rec-discard" onClick={() => sendToBackground('record_discard', { draftId: recording.draftId })}>Discard</button>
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
    <div class="card tint-brand">
      <div class="flex items-center justify-between gap-2"><span class="break-words font-semibold">{run.workflow}</span><span class={`pill pill-${pill}`}>{run.status.replace(/_/g, ' ')}</span></div>
      {!(batch && !active) && <span class="meta">Step {Math.min(run.stepIndex + 1, run.totalSteps)} of {run.totalSteps}</span>}
      {batch && (
        <>
          <span class="meta">{active ? `Set ${batch.index + 1} of ${batch.total} · ` : ''}{batch.done} done{batch.failed ? ` · ${batch.failed} need attention` : ''}</span>
          {batch.attention.length > 0 && (
            <ul class="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
              {batch.attention.map((a, i) => (
                <li key={i} class="rounded-md tint-bad px-2 py-1">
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
        <ol class="m-0 max-h-44 overflow-y-auto flex list-decimal flex-col gap-0.5 pl-4 text-[12px]">
          {run.steps.map((s, i) => <li key={i}>{s.ok ? '✓' : '✗'} {s.tool}{s.ok ? '' : ` — ${s.summary}`}</li>)}
        </ol>
      )}
      <div class="flex flex-wrap gap-1.5">

        {batch?.canRerun && !active && <button class="btn btn-primary wf-rerun-failed" onClick={async () => {
          const reply = await panelRequest('rerun_failed', { runId: run.runId });
          say(reply?.ok ? '' : reply?.error?.message ?? 'Could not run the failed sets again.', !reply?.ok);
        }}>Re-run failed</button>}
        {run.canContinueFrom !== null && !active && <button class="btn btn-primary wf-continue" data-name={run.workflow} data-start={run.canContinueFrom} onClick={async () => {
          const reply = await panelRequest('continue', { name: run.workflow, expectedVersion: run.version, params: params.current, startAt: Number(run.canContinueFrom) });
          say(reply?.ok ? '' : reply?.error?.message ?? 'Could not continue.', !reply?.ok);
        }}>Continue</button>}
        {!active && <button class="btn btn-ghost wf-dismiss" onClick={onDismiss}>Dismiss</button>}
      </div>
    </div>
  );
}
