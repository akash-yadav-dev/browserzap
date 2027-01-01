/**
 * Filling a field and choosing an option: `field_fill` (toggles, special inputs, trusted typing with read-back) and
 * `select_option`.
 */

import type { ActionResult } from '../types/protocol';
import { CONFIRMATION_RISKS, type EngineFailure, type ResolvedTarget } from '../types/engine';
import { LIMITS } from '../types/limits';
import { type ActionContext, mark, normName, pageState, type Params, timed } from './context';
import { ActionFailure, completed, failed, fromEngine } from './results';
import { poll } from './polling';
import { engine, TARGET_POLL_START_MS, untilTargetReady } from './engine-client';
import { clickResolved, cursorLabel, deleteSelectionTrusted, drawCursor, selectAllTrusted, sendInput, trustedClickPoint, typeTrusted } from './input';
import { ensureDebuggerAttached } from './debugger';
import type { FillApplied, Observation } from './verify';
import { networkState } from './network';
import { settleUnlessCanvas } from './canvas';
import { describeFormat, readFormat } from '../selection/actions';
import { checkPage, gateChallenge, requireApproval } from './policy';
import { describeResolved, elementOf, mayFailFast, targetWait, waitEvidence } from './targeting';

const MAX_FILL_CHARS = 10000;

const TRUE_WORDS = new Set(['true', 'yes', 'on', 'checked', '1']);
const FALSE_WORDS = new Set(['false', 'no', 'off', 'unchecked', '0']);

interface FillPrep extends ResolvedTarget {
  kind: 'text' | 'toggle' | 'value';
  fieldKind?: 'input' | 'textarea' | 'rich' | 'special';
  mode?: 'insert' | 'replace' | 'append' | 'caret';
  checked?: boolean;
  focused?: boolean;
  selectable?: boolean;
  blockCount?: number;
  preTextLength?: number;
}

interface FillReadback {
  ok: true;
  verified: boolean;
  reformatted: boolean;
  length: number;
  mode?: string;
  blockExists: boolean;
  blockCount: number;
  reason?: string;
}

/**
 * Read the field back until the page has kept (or visibly changed) the text.
 * Polled, never slept on (ADR-007): it returns after the value has stayed
 * accepted for a moment, so an editor that reverts or reformats is caught
 * (F-2). Values are compared inside the page and never returned.
 */
/** Values longer than this (characters) for a plain input or textarea go in as one Input.insertText (A15). */
const BULK_INSERT_MIN = 64;

/** The A15 rule: plain input or textarea, replacing its value (not appending at a caret), value over BULK_INSERT_MIN. */
function bulkInsertFits(prep: FillPrep, value: string): boolean {
  return (prep.fieldKind === 'input' || prep.fieldKind === 'textarea')
    && prep.mode !== 'append' && prep.mode !== 'caret'
    && Array.from(value).length > BULK_INSERT_MIN;
}

async function verifyTypedFill(ctx: ActionContext, prep: FillPrep, value: string): Promise<FillReadback> {
  const budgetMs = Math.min(1500, LIMITS.DEFAULT_SETTLE_MS);
  const stableMs = 150;
  let latest: FillReadback = {
    ok: true, verified: false, reformatted: false, length: 0, mode: prep.mode,
    blockExists: true, blockCount: prep.blockCount ?? 0,
  };
  let acceptedAt: number | null = null;
  await poll<true>({ budgetMs, intervalMs: 40, maxIntervalMs: 120, signal: ctx.signal }, async () => {
    latest = await engine<FillReadback>(ctx.tabId, 'fillVerify', {
      ref: prep.ref,
      value,
      preTextLength: prep.preTextLength,
      mode: prep.mode,
    });
    const accepted = latest.verified || latest.reformatted;
    if (!accepted) {
      acceptedAt = null;
      return { done: false };
    }
    if (acceptedAt === null) acceptedAt = Date.now();
    if (Date.now() - acceptedAt >= stableMs) return { done: true, value: true };
    return { done: false, retryInMs: 40 };
  });
  return latest;
}

export async function doFill(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const value = String(params.value ?? '');
  if (value.length > MAX_FILL_CHARS) {
    throw new ActionFailure('INVALID_ARGUMENT', `value is longer than ${MAX_FILL_CHARS} characters.`);
  }

  const { settledMs } = await settleUnlessCanvas(ctx);
  // The prepare changes nothing except focus and selection (or reports a
  // toggle / special input); the text is typed by this layer through Chrome.
  // A failed prepare writes nothing, so polling for a late field is safe.
  const secrets = ctx.bypass?.active === true;
  const waited = await untilTargetReady<FillPrep | EngineFailure>(
    ctx, 'fillPrepare', { target: params.target, secrets }, Math.max(0, targetWait(params) - settledMs), { failFast: mayFailFast(params) },
  );
  let prep = waited.result;
  const waitedForTargetMs = waited.waitedMs >= TARGET_POLL_START_MS ? waited.waitedMs : undefined;
  const slow = waitEvidence(waited.waitedMs, waited.busyMs, waited.slowestSeen);
  let reResolved = false;
  if (!prep.ok && prep.code === 'STALE_SNAPSHOT' && prep.staleFingerprint) {
    const [role, ...rest] = prep.staleFingerprint.split('|');
    const retry = await engine<FillPrep | EngineFailure>(ctx.tabId, 'fillPrepare', {
      target: { role, name: rest.join('|'), within: prep.staleContext || undefined }, secrets,
    });
    // As resolveTarget: a stale ref is refreshed on its own only when the control is not consequential. A checkbox
    // named "Delete my account" that was replaced is a new control the person has not approved.
    const consequentialToggle = retry.ok && retry.kind === 'toggle' && CONFIRMATION_RISKS.has(retry.risk);
    if (retry.ok && !consequentialToggle) {
      prep = retry;
      reResolved = true;
    }
  }
  if (!prep.ok) throw fromEngine(prep);
  gateChallenge(ctx, prep);
  const what = describeResolved(prep);

  if (prep.kind === 'toggle') {
    let control: FillPrep = prep;
    const word = value.trim().toLowerCase();
    if (!TRUE_WORDS.has(word) && !FALSE_WORDS.has(word)) {
      throw new ActionFailure('INVALID_ARGUMENT', `${what} is a ${control.role}; value must be "true" or "false".`);
    }
    const want = TRUE_WORDS.has(word);
    const alreadyDone = async (current: FillPrep): Promise<ActionResult> => completed(id, `${what} was already ${want ? 'checked' : 'unchecked'}.`, {
      evidence: { fieldKind: 'toggle', changed: false, verified: true, waitedForTargetMs, waitedForSettleMs: settledMs || undefined, ...slow },
      payload: { ref: current.ref, element: elementOf(current) },
    }, await pageState(ctx.tabId));
    // Already as asked: nothing is clicked, so nothing asks.
    if (control.checked === want) return alreadyDone(control);
    // Setting a checkbox is a click on it: the same risk, the same approval, as element_click on the same control
    // (riskOf does not depend on the purpose), asked only now that the state really would change.
    if (CONFIRMATION_RISKS.has(control.risk)) {
      await requireApproval(ctx, {
        fingerprint: `${control.role}|${normName(control.name)}`,
        origin: page.origin,
        summary: `${want ? 'Check' : 'Uncheck'} ${describeResolved(control)}`,
        risk: control.risk,
        docId: control.docId,
        url: control.url,
      }, params.approvalId as string | undefined, control.ref);
      // The approval may have taken a while: the approved control is looked up again by its ref, as element_click does.
      // A page that changed it in the meantime is a different control (STALE_SNAPSHOT), and one that now is as asked
      // needs no click.
      const again = await engine<FillPrep | EngineFailure>(ctx.tabId, 'fillPrepare', { target: { ref: control.ref } });
      if (!again.ok) throw fromEngine(again);
      if (again.kind !== 'toggle') {
        throw new ActionFailure('STALE_SNAPSHOT', `${what} is no longer the control that was approved.`, {
          nextAction: 'Look at the page again with page_inspect before filling.',
        });
      }
      control = again;
      if (control.checked === want) return alreadyDone(control);
    }
    const { via: clickVia, state: after } = await clickResolved(ctx, control, cursorLabel('click', control.name, control.sensitive));
    // The in-page path is synchronous, so its reported state is final when it
    // matches; the trusted path delivers asynchronously (acks are bounded).
    // Otherwise poll briefly so both are verified the same way.
    const verified = after?.checked === want || (await poll<true>({ budgetMs: 1500, intervalMs: 50, signal: ctx.signal }, async () => {
      const obs = await engine<Observation>(ctx.tabId, 'observe', { ref: control.ref });
      return { done: obs.target?.checked === want };
    })).done;
    if (!verified) {
      return failed(id, 'POSTCONDITION_NOT_MET', `Clicked ${what}, but it is not ${want ? 'checked' : 'unchecked'}.`, {
        evidence: { risk: control.risk, clickDispatched: true },
      }, await pageState(ctx.tabId));
    }
    return completed(id, `${want ? 'Checked' : 'Unchecked'} ${what} and verified it.`, {
      evidence: {
        fieldKind: 'toggle', changed: true, verified: true, input: clickVia, risk: control.risk, reResolvedStaleRef: reResolved || undefined,
        waitedForTargetMs, waitedForSettleMs: settledMs || undefined, ...slow,
      },
      payload: { ref: control.ref, element: elementOf(control) },
    }, await pageState(ctx.tabId));
  }

  // The person sees where the agent typed and that it happened: the field's
  // own box and its name, never the value.
  if (prep.point) {
    drawCursor(ctx, {
      phase: 'type',
      point: prep.point,
      rect: prep.pageRect,
      label: cursorLabel('type', prep.name, prep.sensitive),
    });
  }

  if (prep.kind === 'value') {
    // Date, time, color and range controls: the value setter is the only path
    // that works everywhere. Never a rich editor (that is B-27).
    const verify = await engine<FillApplied | EngineFailure>(ctx.tabId, 'fillApply', { ref: prep.ref, value });
    if (!verify.ok) throw fromEngine(verify);
    const evidence = {
      verified: verify.verified, method: verify.method, length: verify.length, fieldKind: 'special', sensitive: prep.sensitive || undefined,
      reResolvedStaleRef: reResolved || undefined, waitedForTargetMs, waitedForSettleMs: settledMs || undefined, ...slow,
    };
    if (!verify.verified) {
      return failed(id, 'POSTCONDITION_NOT_MET', `${what} did not accept the value (it may restrict input).`, { evidence }, await pageState(ctx.tabId));
    }
    return completed(id, `Filled ${what} (${verify.length} characters) and verified it.`, {
      evidence,
      payload: { ref: prep.ref, element: elementOf(prep) },
    }, await pageState(ctx.tabId));
  }

  // ── Trusted typing (F-1) ──────────────────────────────────────────────────
  const networkStarted = networkState(ctx.tabId).started;
  // A15: a long value for a plain <input>/<textarea> goes in as one Input.insertText (beforeinput + input, like a
  // paste or an IME commit) and is verified by read-back; a field that did not keep it is typed again per key.
  // Rich editors, short values and appends keep per-key typing (B-30: editors that act on keypress).
  let typing: 'perKey' | 'bulk' | 'bulkThenPerKey' = bulkInsertFits(prep, value) ? 'bulk' : 'perKey';
  const bulk = typing === 'bulk';

  if (prep.fieldKind === 'rich') {
    // Put the caret in the block with a trusted click, then select exactly that
    // block's text (or collapse it at the end for a multi-block editor). The
    // editing host is never selected: that replaced Medium's whole story.
    try {
      await ensureDebuggerAttached(ctx.tabId);
    } catch (err) {
      throw new ActionFailure('PERMISSION_REQUIRED',
        `Chrome refused BrowserZap's debugger, so the text could not be typed into ${what}. ` +
        'Trusted input is required for a rich-text editor; BrowserZap never rewrites an editor\'s DOM.',
        { nextAction: 'Ask the user to allow BrowserZap to control this tab, or to update the extension.' });
    }
    // Caret mode: the caret is already in a block of this editor (the agent
    // clicked the title, or pressed Enter). Clicking or selecting would move it.
    if (prep.mode !== 'caret') {
      if (!prep.point) {
        throw new ActionFailure('TARGET_NOT_INTERACTABLE', `${what} has no visible position to place the caret.`);
      }
      await trustedClickPoint(ctx.tabId, prep.point);
      const selected = await engine<{ ok: boolean; mode?: string; message?: string }>(ctx.tabId, 'fillSelect', { ref: prep.ref });
      if (!selected.ok) throw fromEngine(selected as unknown as EngineFailure);
    }
  }

  try {
    await ensureDebuggerAttached(ctx.tabId);
    // A non-selectable input (email, number) has no selection API: Ctrl+A in the
    // focused field selects its text so typing replaces rather than appends.
    if (prep.fieldKind === 'input' && prep.selectable === false) await selectAllTrusted(ctx.tabId);
    const typingStarted = Date.now();
    if (value === '' && prep.mode !== 'append') await deleteSelectionTrusted(ctx.tabId);
    else if (bulk) await sendInput(ctx.tabId, 'Input.insertText', { text: value });
    else await typeTrusted(ctx.tabId, value);
    mark(ctx, 'act', Date.now() - typingStarted);
  } catch (err) {
    if (err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED') {
      throw new ActionFailure('PERMISSION_REQUIRED',
        `Chrome refused BrowserZap's debugger, so the text could not be typed into ${what}.`,
        { nextAction: 'Ask the user to allow BrowserZap to control this tab, or to update the extension.' });
    }
    throw err;
  }

  let readback = await timed(ctx, 'observe', verifyTypedFill(ctx, prep, value));
  if (bulk && !readback.verified && !readback.reformatted) {
    const retypeStarted = Date.now();
    await selectAllTrusted(ctx.tabId);
    await typeTrusted(ctx.tabId, value);
    mark(ctx, 'act', Date.now() - retypeStarted);
    readback = await timed(ctx, 'observe', verifyTypedFill(ctx, prep, value));
    typing = 'bulkThenPerKey';
  }
  const requestsStarted = Math.max(0, networkState(ctx.tabId).started - networkStarted);
  const evidence: Record<string, unknown> = {
    verified: readback.verified || readback.reformatted,
    method: 'trustedTyping',
    input: 'trusted',
    typing,
    // A password or a code typed in bypass mode: a recording must never keep it (bridge-server/workflow-recorder.js).
    sensitive: prep.sensitive || undefined,
    fieldKind: prep.fieldKind,
    mode: prep.mode,
    length: readback.length,
    reResolvedStaleRef: reResolved || undefined,
    waitedForTargetMs,
    waitedForSettleMs: settledMs || undefined,
    ...slow,
  };
  if (readback.reformatted) {
    evidence.note = readback.reason === 'converted' ? 'converted by the page (a list, quote or heading)'
      : readback.reason === 'code-editor' ? 'a code editor: brackets, quotes or indentation added as it was typed' : 'reformatted by the page';
  }
  if (prep.fieldKind === 'rich') {
    evidence.blockExists = readback.blockExists;
    evidence.blockCount = readback.blockCount;
  }
  if (requestsStarted) evidence.requestsStarted = requestsStarted;
  if (readback.reason && readback.reason !== 'converted') evidence.reason = readback.reason;

  // A code editor draws only the lines on screen: part of a long text was found, the rest is off screen (E-14).
  if (readback.reason === 'code-editor-partial') {
    evidence.verified = false;
    return completed(id, `Typed into ${what}, a code editor that shows only the lines on screen, so not all of the text could be read back. Check with screenshot_capture.`, {
      evidence,
      payload: { ref: prep.ref, element: elementOf(prep), mode: prep.mode },
    }, await pageState(ctx.tabId));
  }
  if (!readback.verified && !readback.reformatted) {
    const pageDid = requestsStarted
      ? ' The page started a request after the text was typed.'
      : ' No request followed.';
    return failed(id, 'POSTCONDITION_NOT_MET', `The page did not keep the text in ${what}.${pageDid}`, {
      evidence,
      nextAction: 'Call page_inspect to see the editor\'s state; the text may have been rejected or replaced. Do not retry blindly.',
    }, await pageState(ctx.tabId));
  }

  const appendNote = prep.mode === 'append'
    ? ' The editor holds several blocks, so the text was appended at the end of the last block instead of replacing the document.' +
      ' To type into another block (a title), click it first, then fill.'
    : prep.mode === 'caret'
      ? ' The text was typed at the caret, in the block it was already in.'
      : '';
  const reformattedNote = readback.reformatted ? ' The page reformatted it.' : '';
  // Bold or italic left on by an earlier shortcut carries into the typed text (E-3): say so, so it can be undone.
  const format = prep.fieldKind === 'rich' ? await readFormat(ctx.tabId) : null;
  const formatWords = describeFormat(format ? { ...format, link: false } : null);
  if (format && formatWords) evidence.format = format;
  const formatNote = formatWords ? ` It was typed ${formatWords}: press the same shortcut to turn that off before typing on.` : '';
  return completed(id, `Filled ${what} (${readback.length} characters) and verified it.${appendNote}${reformattedNote}${formatNote}`, {
    evidence,
    payload: { ref: prep.ref, element: elementOf(prep), mode: prep.mode },
  }, await pageState(ctx.tabId));
}

type SelectResult = {
  ok: true;
  ref: string;
  name: string;
  docId?: string;
  challenge?: ResolvedTarget['challenge'];
  selected: { label: string; value: string };
  changed: boolean;
  verified: boolean;
  sensitive?: string | null;
  point?: { x: number; y: number };
  pageRect?: { x: number; y: number; width: number; height: number };
};

export async function doSelect(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  await checkPage(ctx);
  const { settledMs } = await settleUnlessCanvas(ctx);
  // Also covers options that arrive late (a list filled by a network request).
  const { result: first, waitedMs: firstWaitMs, busyMs: firstBusyMs, slowestSeen: firstSlowest } = await untilTargetReady<SelectResult>(
    ctx, 'selectOption', { target: params.target, option: params.option }, Math.max(0, targetWait(params) - settledMs),
  );
  if (!first.ok) throw fromEngine(first);
  let result: SelectResult = first;
  let waitedMs = firstWaitMs;
  let busyMs = firstBusyMs;
  let slowestSeen = firstSlowest;
  if (result.challenge && result.docId) {
    gateChallenge(ctx, { challenge: result.challenge, docId: result.docId });
    // The person already cleared this challenge: re-run selectOption with challengeCleared so the option is actually selected.
    const cleared = await untilTargetReady<SelectResult>(
      ctx, 'selectOption', { target: params.target, option: params.option, challengeCleared: true },
      Math.max(0, targetWait(params) - settledMs - waitedMs),
    );
    if (!cleared.result.ok) throw fromEngine(cleared.result);
    result = cleared.result;
    waitedMs += cleared.waitedMs;
    busyMs += cleared.busyMs;
    if (cleared.slowestSeen && (!slowestSeen || cleared.slowestSeen.ageMs > slowestSeen.ageMs)) {
      slowestSeen = cleared.slowestSeen;
    }
  }
  if (result.point) {
    drawCursor(ctx, {
      phase: 'type',
      point: result.point,
      rect: result.pageRect,
      label: cursorLabel('select', result.name, result.sensitive),
      // A <select> is not a text field: the person sees the arrow.
      marker: 'arrow',
    });
  }
  const evidence = {
    verified: result.verified, changed: result.changed, selected: result.selected,
    waitedForTargetMs: waitedMs >= TARGET_POLL_START_MS ? waitedMs : undefined,
    waitedForSettleMs: settledMs || undefined,
    ...waitEvidence(waitedMs, busyMs, slowestSeen),
  };
  if (!result.verified) {
    return failed(id, 'POSTCONDITION_NOT_MET', `"${result.name}" did not keep the selected option.`, { evidence }, await pageState(ctx.tabId));
  }
  return completed(id, `Selected "${result.selected.label}" in "${result.name}" and verified it.`, {
    evidence,
    // No role: a native <select> is a combobox or a listbox depending on `multiple`.
    payload: { ref: result.ref, element: { name: result.name } },
  }, await pageState(ctx.tabId));
}
