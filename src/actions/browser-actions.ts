/**
 * BrowserZap action layer — the service-worker half of the tool contract
 * (docs/TOOL_CONTRACT.md).
 *
 * Each action follows the router in docs/archive/IMPLEMENTATION_PLAN.html §3:
 *   validate → check page/policy → resolve target deterministically (page
 *   engine) → gate on verification pages, risk and sensitivity → execute one
 *   action → observe/verify the postcondition → return evidence.
 *
 * Replaces upstream's coordinate/selector/first-text-match actions, which
 * clicked whatever matched first and reported success on dispatch alone.
 * Clicks and key presses still go through chrome.debugger so the page sees
 * trusted input; target resolution and verification run in the isolated-world
 * page engine (src/engine/page-engine.ts).
 */

import type { ActionResult, AgentAction } from '../types/protocol';
import { type ActionContext, pageState, type Params } from './context';
import { ActionFailure, completed, failed } from './results';
import { engineCallCount, Navigating } from './engine-client';
import { doEmulate } from './emulation';
import { doNavigate } from './navigation';
import { withDiagnosis } from './diagnosis';
import { doDrag, type PointerKit } from '../pointer/actions';
import { doSelectText, type SelectionKit } from '../selection/actions';
import { finishDisclosure, forgetDisclosure } from './verify';
import { onTabReleased } from './debugger';
import { dialogIsOpen, doDialogs, guardDialogs, pendingDialog, releaseDialogs, whenDialogOpens } from './dialogs';
import { doHar, doRequestDetail, doStreams } from './network-detail';
import { doStyles } from './css-styles';
import { doStorage } from './storage-view';
import { checkPage, gateChallenge, requireApproval } from './policy';
import { doCheck, doConsole, doInspect, doMeasure, doNetwork } from './inspect';
import { describeResolved, resolveTarget, targetWait } from './targeting';
import { doClick, doHover, doScroll } from './interact';
import { canvasCaveat, settleUnlessCanvas } from './canvas';
import { doFill, doSelect } from './forms';
import { doPressKey } from './keyboard';
import { doWaitFor } from './waiting';
import { doScreenshot } from './capture';
import { doViewport } from './viewport';
import { doUpload } from './upload';
import { doStyleApply, doStyleList, doStyleRemove } from './style-fixes';

export type { ActionContext, ApprovalDecision, ApprovalRequest } from './context';
export { completed, failed } from './results';
export { clearUserDetached, detachDebugger, holdDebugger, markDetached, releaseDebugger } from './debugger';
export { BOOKKEEPING_TIMEOUT_MS, runEngine } from './engine-client';
export { newTabRefusal, validateNavigationUrl } from './navigation';

/** What the pointer feature (src/pointer/) borrows from the dispatcher: the same rules a click follows. */
const POINTER_KIT: PointerKit = {
  checkPage,
  settle: settleUnlessCanvas,
  resolve: async (ctx, target, waitMs) => (await resolveTarget(ctx, target, 'click', waitMs)).resolved,
  targetWait,
  gate: gateChallenge,
  approve: requireApproval,
  describe: describeResolved,
  caveat: (app) => canvasCaveat(app),
};

/** What the selection feature (src/selection/) borrows from the dispatcher. */
const SELECTION_KIT: SelectionKit = {
  checkPage,
  settle: settleUnlessCanvas,
  resolve: async (ctx, target, waitMs) => (await resolveTarget(ctx, target, 'probe', waitMs)).resolved,
  targetWait,
  gate: gateChallenge,
  describe: describeResolved,
};

// ─── Dispatcher ──────────────────────────────────────────────────────────────

onTabReleased(forgetDisclosure);

const HANDLERS: Record<string, (id: string, ctx: ActionContext, params: Params) => Promise<ActionResult>> = {
  inspect: doInspect,
  click: doClick,
  hover: doHover,
  fill: doFill,
  select_option: doSelect,
  wait_for: doWaitFor,
  navigate: doNavigate,
  screenshot: doScreenshot,
  upload: doUpload,
  console: doConsole,
  network: doNetwork,
  press_key: doPressKey,
  drag: (id: string, ctx: ActionContext, params: Params) => doDrag(id, ctx, params, POINTER_KIT),
  select_text: (id: string, ctx: ActionContext, params: Params) => doSelectText(id, ctx, params, SELECTION_KIT),
  scroll: doScroll,
  style_apply: doStyleApply,
  style_list: doStyleList,
  style_remove: doStyleRemove,
  viewport: doViewport,
  measure: doMeasure,
  check: doCheck,
  // 0.9.1: wired to the module that owns the behaviour; nothing is implemented here.
  request_detail: doRequestDetail,
  streams: doStreams,
  har: doHar,
  dialogs: doDialogs,
  // SEC-H5: setting a condition acts on the session tab, so the origin allowlist applies exactly as it does for
  // page_viewport. `reset: true` is the one exception: it only gives back what BrowserZap set, and a tab that has since
  // moved off the allowed origins (or to a page we cannot read) must still be clearable.
  emulate: async (id: string, ctx: ActionContext, params: Params) => {
    if (params.reset !== true) await checkPage(ctx);
    return doEmulate(id, ctx, params);
  },
  styles: doStyles,
  storage: doStorage,
};

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

/** Actions that work while a dialog pauses the page: they answer it, or never ask the renderer anything. */
const DIALOG_SAFE_ACTIONS = new Set(['dialogs', 'network', 'request_detail', 'streams', 'har']);

/**
 * Run an action, but stop waiting on it the moment the page opens a JavaScript dialog: the action did its part
 * (the click or key that opened it landed), and everything left — verification, settle, a snapshot — would only
 * wait on a paused renderer. The handler keeps running in the background and its late result is dropped; it can do
 * nothing on the page until the dialog is answered, and nothing it does after that is consequential (the input was
 * already sent).
 */
/** Work an action left running when a dialog cut its wait short; the tab's next action waits for it. */
const lingering = new Map<number, Promise<void>>();

async function raceDialog(action: AgentAction, ctx: ActionContext, run: (ctx: ActionContext) => Promise<ActionResult>): Promise<ActionResult> {
  if (DIALOG_SAFE_ACTIONS.has(action.action)) return run(ctx);
  // Two calls never act on one tab at once: a repeated "Pay" with the same approvalId must find the first one done
  // (and its approval spent), not wake beside it and click a second time.
  const earlier = lingering.get(ctx.tabId);
  if (earlier) await earlier;
  // A dialog that opens while the action still waits for the person's approval did not come from its input: the
  // input has not been sent, so the action is waited for rather than reported done.
  let approving = 0;
  const watched: ActionContext = {
    ...ctx,
    approve: async (request, approvalId) => {
      approving++;
      try { return await ctx.approve(request, approvalId); } finally { approving--; }
    },
  };
  const waiter = whenDialogOpens(ctx.tabId);
  const work = run(watched);
  try {
    const first = await Promise.race([work.then((result) => ({ result })), waiter.promise.then((dialog) => ({ dialog }))]);
    if ('result' in first) return first.result;
    if (approving > 0) return await work;
    const settled: Promise<void> = work.then(() => {}, () => {}).finally(() => {
      if (lingering.get(ctx.tabId) === settled) lingering.delete(ctx.tabId);
    });
    lingering.set(ctx.tabId, settled);
    const { dialog } = first;
    const quoted = dialog.message ? ` ("${dialog.message.length > 80 ? `${dialog.message.slice(0, 79)}…` : dialog.message}")` : '';
    return completed(action.id,
      `The page opened ${dialog.type === 'beforeunload' ? 'a "leave this page?" dialog' : `${article(dialog.type)} ${dialog.type} dialog`}${quoted} and is paused until it is answered.`, {
        evidence: { pendingDialog: dialog },
        nextAction: dialog.type === 'alert'
          ? 'Call page_dialog with action "accept".'
          : 'Call page_dialog: "accept" or "dismiss" (ask the person first if it asks to confirm something consequential).',
      }, await pageState(ctx.tabId));
  } finally {
    waiter.cancel();
  }
}

/** Acting calls whose results carry `evidence.timings` (A1). */
const TIMED_ACTIONS = new Set(['click', 'fill', 'select_option', 'press_key', 'navigate', 'hover', 'scroll', 'drag', 'select_text', 'upload']);

export function isPageAction(action: string): boolean {
  return Object.prototype.hasOwnProperty.call(HANDLERS, action);
}

export async function executeAction(action: AgentAction, ctx: ActionContext): Promise<ActionResult> {
  const handler = HANDLERS[action.action];
  if (!handler) return failed(action.id, 'INVALID_ARGUMENT', `Unknown action: ${action.action}`);
  // A click or key press must never leave the session stuck behind a native
  // dialog (file picker, "Save as"): dialogs.ts.
  const guarded = action.action === 'click' || action.action === 'press_key';
  // A JavaScript dialog pauses the page: nothing but page_dialog (and actions that never touch the renderer) can
  // run until it is answered. Say so at once instead of letting every page call wait out its timeout.
  if (dialogIsOpen(ctx.tabId) && !DIALOG_SAFE_ACTIONS.has(action.action)) {
    const pending = pendingDialog(ctx.tabId);
    return failed(action.id, 'DIALOG_OPEN',
      `The page is showing ${pending ? `${article(pending.type)} ${pending.type} dialog` : 'a dialog'} and is paused until it is answered; nothing was done.`, {
        evidence: pending ? { pendingDialog: pending } : {},
        nextAction: 'Call page_dialog with action "accept" or "dismiss" (ask the person first if the dialog asks to confirm something consequential), then repeat this call.',
      }, await pageState(ctx.tabId));
  }
  // Per-phase timings for acting calls (A1): a collector on the context, the total and the engine round trips here.
  const startedAt = Date.now();
  const callsBefore = engineCallCount(ctx.tabId);
  if (TIMED_ACTIONS.has(action.action)) ctx = { ...ctx, timings: {} };
  if (guarded) await guardDialogs(ctx.tabId);
  let result = await raceDialog(action, ctx, (watched) => runHandler(handler, action, watched));
  if (ctx.timings && result.data) {
    const timings = { ...ctx.timings, total: Date.now() - startedAt, engineCalls: engineCallCount(ctx.tabId) - callsBefore };
    result = { ...result, data: { ...result.data, evidence: { ...((result.data.evidence as Record<string, unknown> | undefined) ?? {}), timings } } };
  }
  if (guarded) {
    const chooser = await releaseDialogs(ctx.tabId, { wait: false });
    if (chooser && result.success && result.data) {
      result = {
        ...result,
        data: {
          ...result.data,
          // A click that asked for a file did have an effect: drop the "no change" doubt.
          summary: `${String(result.data.summary ?? '').replace(/, but no page change was observed\. The click may have had no effect\./, '.')} It asked for a file; no file dialog was opened.`.trim(),
          evidence: { ...(result.data.evidence as Record<string, unknown> | undefined ?? {}), fileChooser: chooser },
          nextAction: result.data.nextAction ?? 'To attach a file, call file_upload with that file input as the target and the file path.',
        },
      };
    }
  }
  // A JavaScript dialog the page opened (alert / confirm / prompt) outlives the
  // action that asked for it: only the person can answer it, and an unanswered
  // one freezes the renderer, so a dialog is the most likely cause of a call that
  // timed out. Every result that could be showing one therefore carries
  // evidence.pendingDialog (page_dialog's contract) — the click or key press that
  // opened it, and any action that failed, including the timeout it caused.
  // The dialogs module reports a dialog only while it is still open: the record
  // goes when Chrome says it closed, when the debugger detaches and when the tab
  // goes away, so a closed dialog can never appear on a later result. It is added
  // once — a value the action's own module already put there is left exactly as
  // it is, and unknown evidence fields are never stripped or rewritten here.
  if (result.data && (guarded || !result.success)) {
    const evidence = (result.data.evidence as Record<string, unknown> | undefined) ?? {};
    if (evidence.pendingDialog === undefined) {
      const pending = pendingDialog(ctx.tabId);
      if (pending) result = { ...result, data: { ...result.data, evidence: { ...evidence, pendingDialog: pending } } };
    }
  }
  // A failed wait says what the page was doing (likelyCause, audit AU-12).
  return withDiagnosis(action.action, ctx, result);
}

async function runHandler(handler: (id: string, ctx: ActionContext, params: Params) => Promise<ActionResult>, action: AgentAction, ctx: ActionContext): Promise<ActionResult> {
  try {
    if (!DIALOG_SAFE_ACTIONS.has(action.action)) await finishDisclosure(ctx, action.action);
    return await handler(action.id, ctx, (action.params ?? {}) as Params);
  } catch (err) {
    const state = await pageState(ctx.tabId);
    // A call that was cancelled reports CANCELLED whatever ended it (C2): closing the tab it ran in surfaces as
    // "No tab with id" or a timeout, and the agent that stopped it needs the real reason.
    if (ctx.signal?.aborted && !(err instanceof ActionFailure && err.code === 'CANCELLED')) {
      return failed(action.id, 'CANCELLED', 'The call was cancelled before it finished.', {}, state);
    }
    if (err instanceof ActionFailure) return failed(action.id, err.code, err.message, err.extra, state);
    if (err instanceof Navigating) {
      return failed(action.id, 'TIMEOUT', 'The page was navigating and did not settle in time.', {
        nextAction: 'Call page_inspect once the page has loaded.',
      }, state);
    }
    return failed(action.id, 'INTERNAL', err instanceof Error ? err.message : String(err), {}, state);
  }
}
