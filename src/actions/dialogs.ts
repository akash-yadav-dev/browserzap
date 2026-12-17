/**
 * The two dialogs that can stop an agent's session, and the module that answers
 * them (0.9.1).
 *
 * 1. File pickers (2026-10-29, owner's real-Chrome test). A click on a page's
 *    "Choose file" control opens the operating system's file picker, which
 *    nothing can answer, and the session stalls. While an agent's click or key
 *    press runs, file-chooser requests are intercepted
 *    (Page.setInterceptFileChooserDialog): no dialog opens, and the result says
 *    to use file_upload. Interception is switched off right after, so the
 *    person's own clicks open the picker as usual.
 *
 * 2. JavaScript dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) pause the
 *    renderer until someone answers: `page_dialog` does, and `pendingDialog` is
 *    how the rest of the action layer learns one is waiting (§ below).
 *
 * Downloads cannot be routed the same way: Page/Browser.setDownloadBehavior is
 * a browser-level command an extension may not send. When Chrome is set to ask
 * where to save each file, the MCP server says so instead (downloads.js).
 *
 * Best effort: if Chrome refuses interception, the action runs as before.
 */

import { onCdpEvent } from './cdp-events';
import type { ActionResult } from '../types/protocol';
import { cdp, ensureDebuggerAttached, holdDebugger, onTabReleased, releaseDebugger, setupBound, trustedClickPoint } from './input';
import { originAllowed, originOf, pageState, type ActionContext, type Params } from './context';
import { dialogAcceptRisk } from './dialog-risk';
import { DESTRUCTIVE_RE, FINANCIAL_RE, SIDE_EFFECT_RE } from '../engine/vocabulary';
import { poll, withTimeout } from './polling';

/** How long releasing the file-chooser interception may wait for Chrome (see releaseDialogs). */
const RELEASE_WAIT_MS = 1000;
import { completed, failed } from './results';

interface Chooser {
  multiple: boolean;
  /** The <input type="file"> the page asked to open, possibly created on the click and never in the DOM. */
  backendNodeId?: number;
}

/**
 * Per tab: the chooser the page asked for while an agent click ran (null until it
 * does). Cleared by `releaseDialogs` after the action, and — because a call that
 * never reaches its `finally` (a worker restart, a closed tab) must not leave
 * interception on — by `chrome.debugger.onDetach` and `chrome.tabs.onRemoved`.
 */
const choosers = new Map<number, Chooser | null>();

/** Tabs whose Page domain this worker switched on. Cleared with the session. */
const pageOn = new Set<number>();

/**
 * One owner for `Page.enable` per tab. Chrome reports a dialog, a file chooser and
 * the load events navigate waits on only to a session that enabled the domain, and
 * three paths send it (browser_navigate, guardDialogs, page_dialog); it is
 * idempotent in Chrome, but with one guard there is exactly one place that claims
 * the domain. Bounded (ADR-007): a renderer that holds the command must not hold
 * the action; Chrome still applies it, in order, before the commands sent after it.
 */
export async function enablePage(tabId: number, waitMs?: number): Promise<void> {
  if (pageOn.has(tabId)) return;
  await setupBound(cdp(tabId, 'Page.enable'), waitMs);
  pageOn.add(tabId);
}

onCdpEvent(['Page.fileChooserOpened'], (source, method, params) => {
  if (method !== 'Page.fileChooserOpened' || source.tabId === undefined || !choosers.has(source.tabId)) return;
  const p = params as { mode?: string; backendNodeId?: number } | undefined;
  choosers.set(source.tabId, { multiple: p?.mode === 'selectMultiple', backendNodeId: p?.backendNodeId });
});

/** Before an agent click or key press: intercept the file picker. */
export async function guardDialogs(tabId: number): Promise<void> {
  try {
    await ensureDebuggerAttached(tabId);
    await enablePage(tabId);
    choosers.set(tabId, null);
    await setupBound(cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true }));
  } catch {
    // An interception that answers after its bound must not outlive this action: switch it off again (ordered after it).
    if (choosers.has(tabId)) cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    choosers.delete(tabId);
  }
}

/** After the action: stop intercepting, and say whether a file chooser was asked for. */
export async function releaseDialogs(tabId: number, options: { wait?: boolean } = {}): Promise<{ multiple: boolean } | null> {
  if (!choosers.has(tabId)) return null;
  const opened = choosers.get(tabId) ?? null;
  choosers.delete(tabId);
  // Bounded: while a JavaScript dialog is open Chrome holds Page commands until it is answered, and an unbounded
  // wait here kept the click that opened the dialog — and the tab lock page_dialog needs — for 45 s. The command
  // stays queued in Chrome, so interception still ends as soon as the dialog closes.
  const off = cdp(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false });
  off.catch(() => {});
  // An action's own result does not wait for it (B2): on a busy page the renderer answers only between long tasks, and
  // Chrome runs the commands of one session in order, so the next call's commands still follow this one.
  if (options.wait === false) return opened ? { multiple: opened.multiple } : null;
  await withTimeout(off, RELEASE_WAIT_MS, () => new Error('held by an open dialog')).catch(() => {});
  return opened ? { multiple: opened.multiple } : null;
}

/**
 * file_upload through a button ("Add an image" on Medium): many sites keep no
 * file input in the page and create one when the button is clicked. With the
 * picker intercepted, click the button and give the file the person approved
 * to the input Chrome reports, so no dialog ever opens. Interception ends right
 * after. Returns false when no chooser was asked for within `waitMs`.
 */
export async function attachThroughChooser(
  tabId: number,
  point: { x: number; y: number },
  files: string[],
  waitMs = 5000,
): Promise<boolean> {
  await guardDialogs(tabId);
  if (!choosers.has(tabId)) return false;
  try {
    await trustedClickPoint(tabId, point);
    const outcome = await poll<Chooser>({ budgetMs: waitMs, intervalMs: 50 }, async () => {
      const chooser = choosers.get(tabId);
      return chooser?.backendNodeId ? { done: true, value: chooser } : { done: false };
    });
    if (!outcome.done || !outcome.value?.backendNodeId) return false;
    await cdp(tabId, 'DOM.setFileInputFiles', { files, backendNodeId: outcome.value.backendNodeId });
    return true;
  } finally {
    await releaseDialogs(tabId);
  }
}

// ─── JavaScript dialogs the page opens (0.9.1, page_dialog) ─────────────────
//
// alert / confirm / prompt / beforeunload: Chrome pauses the renderer until one
// is answered. Nothing the agent sends to the page runs meanwhile — the page
// engine cannot even answer — so the next action TIMEOUTs, and a snapshot looks
// like an empty page. The dialog is therefore recorded when Chrome reports it,
// travels as `evidence.pendingDialog` on any result that finds one waiting, and
// is answered by page_dialog, never by retrying the action that timed out.
//
// The record needs the Page domain on: Chrome only reports the dialog to a
// session that enabled it. Page.enable has no page-visible effect (it is the
// same domain the file-chooser interception above already uses), so it is turned
// on with the debugger and left on — through `enablePage`, the one place that
// claims the domain, cleared with the session. The record is per tab and dropped
// when the dialog closes, when the debugger detaches and when the tab goes away;
// while it is there the debugger is held open (`dialogHolds`) so an idle detach
// cannot take away the session that has to answer it.

export type DialogKind = 'alert' | 'confirm' | 'prompt' | 'beforeunload';

export interface PendingDialog {
  type: DialogKind;
  /** The page's own words, clipped: it is what the person is being asked. */
  message: string;
  /**
   * Whether a prompt arrived with a pre-filled answer. The text itself is page data
   * — a site may pre-fill a token or a name — so it is measured and dropped here and
   * never stored, returned or echoed (`page_dialog`: "the prompt's text is never
   * echoed back").
   */
  hasDefaultPrompt: boolean;
}

/** Longest dialog message kept; Chrome allows far more, nobody reads more. */
const MESSAGE_MAX = 300;
/** Longest prompt text an agent may answer a prompt with (bridge schema: 1000). */
const PROMPT_MAX = 1000;

/** Longest message text the risk check reads: a long preamble must not push "Delete everything?" out of it. */
const RISK_TEXT_MAX = 8000;

/** What is stored per tab: the public record plus the text the risk check reads (never returned). */
interface OpenDialog extends PendingDialog { riskText: string }

const openDialogs = new Map<number, OpenDialog>();
/** Callers waiting for a dialog to open on a tab (`whenDialogOpens`), told the moment Chrome reports one. */
const dialogWaiters = new Map<number, Set<(dialog: PendingDialog) => void>>();

/**
 * Resolves when the page opens a JavaScript dialog on this tab. An action races
 * its own work against this: the dialog pauses the renderer, so every page call
 * the action still had to make would wait out its timeout (a click that opened an
 * alert used to hold the tab for 45 s, and page_dialog queued behind it).
 * `cancel` must be called when the race is over.
 */
export function whenDialogOpens(tabId: number): { promise: Promise<PendingDialog>; cancel: () => void } {
  let listener!: (dialog: PendingDialog) => void;
  const promise = new Promise<PendingDialog>((resolve) => { listener = resolve; });
  const set = dialogWaiters.get(tabId) ?? new Set();
  set.add(listener);
  dialogWaiters.set(tabId, set);
  return {
    promise,
    cancel: () => {
      set.delete(listener);
      if (set.size === 0 && dialogWaiters.get(tabId) === set) dialogWaiters.delete(tabId);
    },
  };
}

/** Whether a dialog is waiting on this tab right now (sync; for the worker's own page reads). */
export function dialogIsOpen(tabId: number): boolean {
  return openDialogs.has(tabId);
}
/**
 * Tabs where this module holds the debugger open because a dialog is waiting.
 *
 * Chrome clears its overrides and drops its Page session with the debugger, and a
 * dialog nobody can answer freezes the tab: the idle countdown (D-35) must not land
 * between the click that opened it and the page_dialog that answers it. The hold is
 * taken once per dialog and given back when it closes, is answered, the session
 * detaches or the tab goes away.
 */
const dialogHolds = new Set<number>();

function holdForDialog(tabId: number): void {
  if (dialogHolds.has(tabId)) return;
  dialogHolds.add(tabId);
  holdDebugger(tabId);
}

function releaseDialogHold(tabId: number): void {
  if (!dialogHolds.delete(tabId)) return;
  releaseDebugger(tabId);
}

function dialogKind(value: unknown): DialogKind {
  // An unknown type fails closed: treated as a confirm, so accepting it can still ask.
  return value === 'alert' || value === 'prompt' || value === 'beforeunload' ? value : 'confirm';
}

function clipMessage(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > MESSAGE_MAX ? `${clean.slice(0, MESSAGE_MAX - 1)}…` : clean;
}

onCdpEvent(['Page.javascriptDialogOpening', 'Page.javascriptDialogClosed'], (source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  if (method === 'Page.javascriptDialogOpening') {
    const p = params as { type?: string; message?: string; defaultPrompt?: string } | undefined;
    const raw = String(p?.message ?? '');
    openDialogs.set(tabId, {
      type: dialogKind(p?.type),
      message: clipMessage(raw),
      riskText: raw.replace(/\s+/g, ' ').slice(0, RISK_TEXT_MAX),
      hasDefaultPrompt: typeof p?.defaultPrompt === 'string' && p.defaultPrompt !== '',
    });
    // Kept open until it is answered: see `dialogHolds`.
    holdForDialog(tabId);
    const pending = pendingDialog(tabId);
    if (pending) for (const notify of dialogWaiters.get(tabId) ?? []) notify(pending);
    return;
  }
  // Answered — by this action, by the person in the page, or by Chrome itself
  // when the tab navigated away. Either way nothing is waiting any more.
  if (method === 'Page.javascriptDialogClosed') {
    openDialogs.delete(tabId);
    releaseDialogHold(tabId);
  }
});

/*
 * The Page domain is what reports an opening dialog. Chrome's debugger API has no
 * attach event, so it is enabled by the actions that can open one before their
 * input or navigation is sent: browser_navigate (an alert while the page loads),
 * a click or key press (guardDialogs), and page_dialog itself.
 */

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === undefined) return;
  // Chrome dropped its Page session with the debugger: the record, the domain claim
  // and any interception are no longer true, and the hold is given back.
  openDialogs.delete(source.tabId);
  choosers.delete(source.tabId);
  pageOn.delete(source.tabId);
  releaseDialogHold(source.tabId);
});

/**
 * BrowserZap let go of this tab itself (session end, Stop): Chrome sends no onDetach for a detach the extension
 * asked for, so the record and the hold are dropped here. Left behind, every later action would answer DIALOG_OPEN
 * for a dialog the person already answered, and the hold would cut another action's debugger count short.
 */
export function forgetDialogs(tabId: number): void {
  openDialogs.delete(tabId);
  choosers.delete(tabId);
  pageOn.delete(tabId);
  releaseDialogHold(tabId);
}

// BrowserZap let the tab go (session end, Stop, hand-back): the debugger session, and with it the hold, is gone.
onTabReleased((tabId) => {
  openDialogs.delete(tabId);
  choosers.delete(tabId);
  pageOn.delete(tabId);
  dialogHolds.delete(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  openDialogs.delete(tabId);
  choosers.delete(tabId);
  pageOn.delete(tabId);
  releaseDialogHold(tabId);
});

/**
 * The dialog waiting on this tab, for `evidence.pendingDialog` — or null. A
 * copy: a caller can hold it without keeping the record alive.
 */
export function pendingDialog(tabId: number): PendingDialog | null {
  const record = openDialogs.get(tabId);
  if (!record) return null;
  return { type: record.type, message: record.message, hasDefaultPrompt: record.hasDefaultPrompt };
}

/**
 * `page_dialog`: accept or dismiss the dialog the page is waiting on.
 *
 * Deliberately not settled and not verified: the renderer is paused, so nothing
 * on the page can be asked anything (no engine call, no settle path) — only the
 * browser can answer, and the tab's URL and title come from chrome.tabs, which
 * needs no renderer. With nothing pending the call completes and says so, rather
 * than failing: "no dialog is open" is an answer, not an error.
 */
export async function doDialogs(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const action = params.action === 'accept' ? 'accept' : params.action === 'dismiss' ? 'dismiss' : null;
  if (!action) {
    return failed(id, 'INVALID_ARGUMENT', 'page_dialog needs action "accept" or "dismiss".', {
      nextAction: 'Call page_dialog with action "accept" (presses OK) or "dismiss" (presses Cancel).',
    }, await pageState(ctx.tabId));
  }
  const promptText = typeof params.promptText === 'string' ? params.promptText.slice(0, PROMPT_MAX) : undefined;

  // A dialog that opened before the debugger was attached is not ours to see,
  // but the attach also has to happen before the answer can be sent.
  try {
    await ensureDebuggerAttached(ctx.tabId);
  } catch (err) {
    return failed(id, 'PERMISSION_REQUIRED',
      `Chrome refused BrowserZap's debugger, so the dialog could not be answered (${err instanceof Error ? err.message : String(err)}).`, {
        nextAction: 'Answer the dialog in the page, or hand control back in the BrowserZap side panel.',
      }, await pageState(ctx.tabId));
  }
  // Usually on already (navigate, click and key press enable it). A dialog that was open before Page was enabled may
  // not be reported by Chrome; then this call answers "no dialog is open".
  await enablePage(ctx.tabId).catch(() => {});

  const record = openDialogs.get(ctx.tabId) ?? null;
  if (!record) {
    // Repeat-safe: asking twice, or asking with no dialog on the page, is an answer
    // ("nothing was answered"), never an error — and nothing was held for it.
    return completed(id, 'No dialog is open in this tab; nothing was answered.', {
      payload: { dialog: { open: false } },
    }, await pageState(ctx.tabId));
  }

  // Pressing OK on "Delete all your drafts?" is the commit, whatever button opened it: it asks like that button
  // would (dialog-risk.ts). The card cannot be drawn on a paused page, so the side panel and the notification ask.
  if (action === 'accept') {
    const here = await pageState(ctx.tabId);
    const origin = originOf(here?.url ?? '');
    if (!originAllowed(ctx, origin)) {
      return failed(id, 'POLICY_BLOCKED', `${origin || 'This page'} is outside the allowed origins for this session, so its dialog is not accepted.`, {
        nextAction: 'Call page_dialog with action "dismiss", or ask the user to answer it.',
      }, here);
    }
  }
  const risk = action === 'accept' ? dialogAcceptRisk(record.type, record.riskText, { destructive: DESTRUCTIVE_RE, financial: FINANCIAL_RE, sideEffect: SIDE_EFFECT_RE }) : null;
  if (risk) {
    const state = await pageState(ctx.tabId);
    const summary = `Accept the ${record.type} "${record.message.slice(0, 80)}"`;
    const approvalId = typeof params.approvalId === 'string' ? params.approvalId : undefined;
    const decision = await ctx.approve({
      fingerprint: `dialog|${record.type}|${record.riskText}`,
      origin: originOf(state?.url ?? ''),
      summary,
      risk,
    }, approvalId);
    if (ctx.signal?.aborted) {
      return failed(id, 'CANCELLED', 'The call was cancelled while it waited for approval; the dialog was not answered.', {}, state);
    }
    if (decision.status === 'blocked') {
      return failed(id, 'POLICY_BLOCKED', `${summary} is blocked by the user's settings (BrowserZap Settings → Permissions).`, {
        nextAction: 'Do not retry. Dismiss the dialog with page_dialog action "dismiss" and tell the user it is blocked in their permissions.',
      }, state);
    }
    if (decision.status === 'denied') {
      return failed(id, 'POLICY_BLOCKED', `The user declined: ${summary}.`, {
        payload: { approvalId: decision.approvalId },
        nextAction: 'Call page_dialog with action "dismiss" to close the dialog.',
      }, state);
    }
    if (decision.status === 'pending') {
      return failed(id, 'USER_CONFIRMATION_REQUIRED',
        `${summary} is a ${risk.replace(/_/g, ' ')} step and needs the user's approval in the BrowserZap side panel ` +
        '(the page is paused, so no card can be shown on it).', {
          payload: { approvalId: decision.approvalId, risk },
          nextAction: 'Tell the user to press Approve once in the BrowserZap side panel (or answer the dialog themselves), then repeat this exact call with approvalId.',
        }, state);
    }
    // The approval may have waited: it covers this dialog only, never one the page opened after this one closed.
    if (openDialogs.get(ctx.tabId) !== record) {
      return failed(id, 'STALE_SNAPSHOT', 'The dialog that was approved has closed; nothing was accepted.', {
        nextAction: 'Call page_inspect. If another dialog is open, call page_dialog for it (it asks again).',
      }, await pageState(ctx.tabId));
    }
  }

  try {
    await cdp(ctx.tabId, 'Page.handleJavaScriptDialog', {
      accept: action === 'accept',
      // Only a prompt takes text, and only when it is accepted.
      ...(action === 'accept' && promptText !== undefined ? { promptText } : {}),
    });
  } catch (err) {
    // The dialog may already be gone (Chrome closes it on a navigation): the record
    // and the hold are only correct while Chrome still has it, so they are dropped.
    openDialogs.delete(ctx.tabId);
    releaseDialogHold(ctx.tabId);
    return failed(id, 'INTERNAL',
      `Chrome did not accept the dialog answer: ${err instanceof Error ? err.message : String(err)}.`, {
        nextAction: 'The dialog may have closed on its own. Repeat the action that timed out; if it was not the dialog, the page is stuck for another reason.',
      }, await pageState(ctx.tabId));
  }
  openDialogs.delete(ctx.tabId);
  // `Page.javascriptDialogClosed` gives the hold back too; this covers a build that
  // does not report it, and the set makes the second release a no-op.
  releaseDialogHold(ctx.tabId);
  const what = record.type === 'beforeunload' ? 'the "leave this page?" dialog' : `the ${record.type}`;
  return completed(id,
    `Answered ${what}: ${action === 'accept' ? 'accepted' : 'dismissed'}. Nothing is waiting on the page any more.`, {
      payload: { dialog: { open: false, handled: { type: record.type, action } } },
      evidence: { dialogType: record.type },
      nextAction: 'The page is running again: carry on, and repeat a call that failed with DIALOG_OPEN or timed out.',
    }, await pageState(ctx.tabId));
}

