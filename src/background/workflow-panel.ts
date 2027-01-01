/**
 * Side-panel workflows (Phase 9): the library relay and teach-by-demonstration.
 *
 * Library: the side panel asks for workflows, runs and saves through the
 * service worker, which relays `panel_request`s to the bridge's panel runner
 * and keeps the latest `panel_event` run state for the panel to render.
 *
 * Recording: the page engine reports the person's own trusted actions in the
 * recorded tab; this module keeps the steps, follows navigations (a click
 * that navigated gets its destination as a postcondition; a typed URL becomes
 * a navigate step), re-arms the recorder on every new document, and turns the
 * result into a workflow definition. Typed values stay in memory here and are
 * only saved as parameter defaults when the person asks for that.
 */

import { runEngine } from '../actions/browser-actions';
import type {
  ExtensionMessage,
  PanelEventMessage,
  PanelResponseMessage,
  PanelRun,
  RecordedStep,
  RecordingState,
} from '../types/protocol';

const REQUEST_TIMEOUT_MS = 15_000;
const NAVIGATION_FOLLOWS_CLICK_MS = 4_000;
const PARAM_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const RUN_ENDED = new Set<PanelRun['status']>(['cancelled', 'failed', 'completed']);

interface Deps {
  send(message: ExtensionMessage): void;
  connected(): boolean;
  /** `urgent`: the run's status changed; the panel is told at once (R2-02). */
  changed(urgent?: boolean): void;
  /** The run reached an end state (cancelled, failed, completed). */
  runEnded?(): void;
  log(action: string, details?: string, status?: 'success' | 'error' | 'pending'): void;
}

type StoredStep = RecordedStep & { id?: string; at: number; navigated?: boolean };

export function createWorkflowPanel(deps: Deps) {
  let run: PanelRun | null = null;
  let recording: { draftId: string; tabId: number; startedAt: number; url: string; stopped: boolean; steps: StoredStep[] } | null = null;
  let starting = false;
  let saving = false;
  const typed = new Map<string, string>();
  const pending = new Map<string, { resolve: (r: PanelResponseMessage) => void; timer: ReturnType<typeof setTimeout> }>();
  let seq = 0;

  function request(op: string, args: Record<string, unknown> = {}): Promise<PanelResponseMessage> {
    const id = `pr-${Date.now().toString(36)}-${++seq}`;
    if (!deps.connected()) {
      return Promise.resolve({
        type: 'panel_response', id, ok: false,
        error: { code: 'BRIDGE_DISCONNECTED', message: 'The BrowserZap bridge is not running. Open your MCP client, or run "browserzap doctor" to see why.' },
      });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ type: 'panel_response', id, ok: false, error: { code: 'TIMEOUT', message: 'The bridge did not answer in time.' } });
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve, timer });
      deps.send({ type: 'panel_request', id, op: op as never, args });
    });
  }

  function onBridge(message: PanelResponseMessage | PanelEventMessage): void {
    if (message.type === 'panel_response') {
      const entry = pending.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(message.id);
      entry.resolve(message);
      return;
    }
    const before = run;
    run = message.data;
    const statusChanged = !before || !run || before.runId !== run.runId || before.status !== run.status;
    if (statusChanged && run && RUN_ENDED.has(run.status)) deps.runEnded?.();
    deps.changed(statusChanged);
  }

  // ─── Recording ─────────────────────────────────────────────────────────────

  async function startRecording(tabId: number): Promise<{ ok: boolean; error?: string }> {
    if (recording || starting) {
      return { ok: false, error: 'Save or discard the current recording first.' };
    }
    starting = true;
    try {
      return await beginRecording(tabId);
    } finally {
      starting = false;
    }
  }

  async function beginRecording(tabId: number): Promise<{ ok: boolean; error?: string }> {
    // Pressing Record while the page is still loading: wait for it (bounded).
    let tab = await chrome.tabs.get(tabId).catch(() => null);
    for (let i = 0; tab && tab.status !== 'complete' && i < 50; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      tab = await chrome.tabs.get(tabId).catch(() => null);
    }
    const url = tab?.url ?? '';
    if (!/^https?:/i.test(url)) return { ok: false, error: 'Open the web page you want to start from, then press Record.' };
    typed.clear();
    recording = {
      draftId: crypto.randomUUID(),
      tabId,
      startedAt: Date.now(),
      url,
      stopped: false,
      steps: [{ tool: 'browser_navigate', args: { url }, label: `Open ${new URL(url).host}${new URL(url).pathname}`, at: Date.now() }],
    };
    try {
      await runEngine(tabId, 'recordStart');
    } catch (err) {
      if (recording?.stopped) deps.changed();
      else {
        recording = null;
        typed.clear();
      }
      return { ok: false, error: `BrowserZap cannot record on this page: ${err instanceof Error ? err.message : String(err)}` };
    }
    deps.log('Recording started', new URL(url).host);
    deps.changed();
    return { ok: true };
  }

  async function stopRecording(): Promise<void> {
    if (!recording) return;
    const draft = recording;
    draft.stopped = true;
    await runEngine(draft.tabId, 'recordStop').catch(() => {});
    if (recording !== draft) return;
    deps.log('Recording stopped', `${recording.steps.length} step(s)`);
    deps.changed();
  }

  function discardRecording(): void {
    if (recording && !recording.stopped) runEngine(recording.tabId, 'recordStop').catch(() => {});
    recording = null;
    typed.clear();
    deps.changed();
  }

  function removeStep(index: number): void {
    if (!recording || index <= 0 || index >= recording.steps.length) return; // the opening navigate stays
    const [step] = recording.steps.splice(index, 1);
    if (step?.id) typed.delete(step.id);
    deps.changed();
  }

  /** From the page engine, in the recorded tab only. */
  function onRecorderMessage(message: { step?: StoredStep; value?: string; patch?: { id: string; expectChange: boolean } }, tabId: number | undefined): void {
    if (!recording || recording.stopped || tabId !== recording.tabId) return;
    if (message.patch) {
      const step = recording.steps.find((s) => s.id === message.patch!.id);
      if (step && !step.navigated) step.expectChange = message.patch.expectChange;
      deps.changed();
      return;
    }
    const step = message.step;
    if (!step || typeof step.tool !== 'string' || !step.args) return;
    // Retyping a field replaces its previous value instead of adding a step.
    const last = recording.steps.at(-1);
    if (step.tool === 'field_fill' && last?.tool === 'field_fill' && JSON.stringify(last.args.target) === JSON.stringify(step.args.target)) {
      recording.steps.pop();
      if (last.id) typed.delete(last.id);
    }
    const stored: StoredStep = { ...step, at: Date.now() };
    if (step.id && typeof message.value === 'string') typed.set(step.id, message.value);
    recording.steps.push(stored);
    deps.changed();
  }

  function onTabUpdated(tabId: number, info: { url?: string; status?: string }): void {
    if (!recording || recording.stopped || tabId !== recording.tabId) return;
    if (info.url && info.url !== recording.url && /^https?:/i.test(info.url)) {
      const last = recording.steps.at(-1);
      const followsAction = last && (last.tool === 'element_click' || last.tool === 'browser_press_key') &&
        !last.navigated && Date.now() - last.at < NAVIGATION_FOLLOWS_CLICK_MS;
      if (followsAction) {
        last.navigated = true;
        last.expectChange = true;
        const dest = new URL(info.url);
        if (last.tool === 'element_click' && dest.pathname !== '/' && dest.pathname !== new URL(recording.url).pathname) {
          last.args = { ...last.args, expect: { urlContains: dest.pathname } };
        }
      } else {
        recording.steps.push({ tool: 'browser_navigate', args: { url: info.url }, label: `Open ${new URL(info.url).host}${new URL(info.url).pathname}`, at: Date.now() });
      }
      recording.url = info.url;
      deps.changed();
    }
    if (info.status === 'complete') runEngine(tabId, 'recordStart').catch(() => {});
  }

  function onTabRemoved(tabId: number): void {
    if (recording && !recording.stopped && tabId === recording.tabId) {
      recording.stopped = true;
      typed.clear();
      deps.log('Recording stopped: the tab was closed', undefined, 'error');
      deps.changed();
    }
  }

  function slug(text: string, fallback: string): string {
    const s = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
    return PARAM_PATTERN.test(s) ? s : fallback;
  }

  /** The workflow definition for the recorded steps. */
  function definition(name: string, description: string, keepValues: boolean): Record<string, unknown> {
    const params: Record<string, { description: string; default?: string }> = {};
    const steps = (recording?.steps ?? []).map((s, i) => {
      const args: Record<string, unknown> = JSON.parse(JSON.stringify(s.args));
      const step: Record<string, unknown> = { tool: s.tool, args };
      if (s.tool === 'field_fill' && s.param !== undefined) {
        let key = slug(s.param, `value_${i + 1}`);
        for (let n = 2; Object.hasOwn(params, key); n++) key = `${slug(s.param, 'value')}_${n}`;
        args.value = `{{${key}}}`;
        if (s.sensitive) {
          // Never stored; the run stops here and the person types it.
          params[key] = { description: `"${s.param}" is sensitive: you type it yourself during the run`, default: '' };
          step.note = 'Sensitive field: typed by you on every run.';
        } else {
          params[key] = { description: `Value for "${s.param}"` };
          const value = s.id ? typed.get(s.id) : undefined;
          if (keepValues && value !== undefined) params[key].default = value;
        }
      }
      if (s.expectChange) step.expectChange = true;
      if (s.ambiguous && !step.note) step.note = 'Recorded target was not unique; replay may stop here.';
      return step;
    });
    return { name, description, params, steps };
  }

  async function saveRecording(name: string, description: string, keepValues: boolean, overwrite: boolean): Promise<PanelResponseMessage> {
    if (!recording) return { type: 'panel_response', id: '', ok: false, error: { code: 'INVALID_ARGUMENT', message: 'Nothing has been recorded.' } };
    if (saving) return { type: 'panel_response', id: '', ok: false, error: { code: 'TAB_BUSY', message: 'A recording is being saved.' } };
    const draft = recording;
    saving = true;
    try {
      if (!draft.stopped) await stopRecording();
      if (draft !== recording) return { type: 'panel_response', id: '', ok: false, error: { code: 'CANCELLED', message: 'Recording discarded.' } };
      const count = draft.steps.length;
      const reply = await request('save', { definition: definition(name, description, keepValues), overwrite });
      // A slow reply belongs only to the snapshot submitted. A stopped draft
      // can still lose steps through Remove while the bridge is saving.
      if (reply.ok && draft === recording && count === draft.steps.length) {
        deps.log('Workflow saved', name);
        recording = null;
        typed.clear();
        deps.changed();
      }
      return reply;
    } finally {
      saving = false;
    }
  }

  function state(): { workflowRun: PanelRun | null; recording: RecordingState | null } {
    return {
      workflowRun: run,
      recording: recording
        ? {
            draftId: recording.draftId,
            tabId: recording.tabId,
            startedAt: recording.startedAt,
            // No page step ids or typed values reach the panel.
            steps: recording.steps.map(({ id: _i, at: _a, navigated: _n, ...s }) => s),
            ...(recording.stopped ? { stopped: true } : {}),
          } as RecordingState
        : null,
    };
  }

  function ownsDraft(id: unknown): boolean {
    return recording !== null && recording.draftId === id;
  }

  return { ownsDraft, request, onBridge, startRecording, stopRecording, discardRecording, removeStep, onRecorderMessage, onTabUpdated, onTabRemoved, saveRecording, state };
}
