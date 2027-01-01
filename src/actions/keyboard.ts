/**
 * Keys and typed text at the caret: `browser_press_key` (one key or chord, or `text`), with the refusal to type into
 * a sensitive field and the approval for a key that submits.
 */

import type { ActionResult } from '../types/protocol';
import { CONFIRMATION_RISKS, type ResolvedTarget, type Risk } from '../types/engine';
import { bypassTypesInto } from '../types/sensitive';
import { type ActionContext, pageState, type Params, timed } from './context';
import { ActionFailure, completed, failed } from './results';
import { BOOKKEEPING_TIMEOUT_MS, engine, Navigating } from './engine-client';
import { poll } from './polling';
import { sendInput, typeTrusted } from './input';
import { ensureDebuggerAttached } from './debugger';
import { describeKey, isSubmitKey, KEY_GRAMMAR, MODIFIER_BITS, parseKey, putsText } from '../input/key-spec';
import { type Observation, observeAfter } from './verify';
import { describeFormat, readFormat } from '../selection/actions';
import { concludeReads, describeSiteError, SITE_ERROR_NEXT, siteErrorOn } from './site';
import { checkPage, gateChallenge, requireApproval } from './policy';
import { canvasCaveat, settleUnlessCanvas } from './canvas';

interface KeyContext {
  risk: Risk;
  docId: string;
  url: string;
  hidden?: boolean;
  focused?: boolean;
  challenge?: ResolvedTarget['challenge'];
  point?: { x: number; y: number };
  ref?: string;
  submits?: { role: string; name: string; fingerprint: string; action?: 'submits' | 'presses' };
  sensitive?: string;
  field?: { ref: string; role: string; name: string } | null;
}

/** A password or a code is typed in bypass mode; a card or bank field never is (D-0.10-5). */
function refuseSensitive(ctx: ActionContext, context: KeyContext): void {
  const bypass = ctx.bypass?.active === true;
  if (!context.sensitive || (bypass && bypassTypesInto(context.sensitive))) return;
  throw new ActionFailure(
    'USER_ACTION_REQUIRED',
    `The focused field is sensitive (${context.sensitive}), so it is for the user to type. ${bypass ? 'Card and bank fields are never typed by an agent.' : 'BrowserZap types into it only in bypass mode.'}`,
    {
      evidence: { sensitive: context.sensitive },
      // The same hand-off as a refused field_fill starts from this (service worker, handOffSensitive).
      payload: { target: context.field ?? undefined, sensitive: context.sensitive },
      nextAction: 'Call task_pause with a message asking the user to type it, then task_resume.',
    },
  );
}

const ENTER_KEY = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 0 };
const SPREADSHEET_ENTER_SETTLE_MS = 60;

/**
 * Why typing must stop here, or null to go on. Each line is judged where it lands, not only where the text began: an
 * Enter can move the focus to the next field (a password box), submit a form or replace the page, and the lines after
 * it would then go to a place nobody looked at. `next` is the key about to be sent: Enter, or Space for a line that
 * holds one (it presses a focused button).
 */
async function stopTyping(
  ctx: ActionContext, docId: string, next: 'Enter' | 'Space' | '', canvas: boolean, submits: string | null,
): Promise<string | null> {
  let now: KeyContext;
  try {
    now = await engine<KeyContext>(ctx.tabId, 'keyContext', { key: next });
  } catch (err) {
    if (err instanceof Navigating) return 'the page moved on';
    throw err;
  }
  if (now.docId !== docId) return 'the page moved on';
  if (now.sensitive) return `the focus moved to a sensitive field (${now.sensitive}), which this text was not meant for`;
  if (now.focused === false && !canvas) return 'nothing has the keyboard focus any more';
  if (next === 'Enter' && (now.submits?.fingerprint ?? null) !== submits) {
    return now.submits ? `Enter would now ${now.submits.action === 'presses' ? 'press' : 'submit'} ${now.submits.role} "${now.submits.name}"` : 'Enter would no longer do what was approved';
  }
  if (next === 'Space' && now.submits && CONFIRMATION_RISKS.has(now.risk)) return `a space would now press ${now.submits.role} "${now.submits.name}"`;
  return null;
}

/**
 * browser_press_key with `text`: type a whole text at the caret through Chrome's trusted input, in one call
 * (backlog E-11). For editors with no field to target (Google Docs draws its page on a canvas and takes keys in a
 * hidden frame). A line break is pressed as Enter, refused when Enter would submit a form. The text is never logged
 * or echoed: results carry its length only.
 */
async function doTypeText(id: string, ctx: ActionContext, text: string): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const { settledMs, canvas, spreadsheet, watchMs } = await settleUnlessCanvas(ctx);
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // A line break is the Enter key and a space is the Space key: on a focused button, checkbox or switch each one
  // presses it, so the same context (and risk) that browser_press_key reads is read for both.
  const spaced = text.includes(' ');
  const context = await engine<KeyContext>(ctx.tabId, 'keyContext', { key: lines.length > 1 ? 'Enter' : spaced ? 'Space' : '' });
  const spaceContext = lines.length > 1 && spaced ? await engine<KeyContext>(ctx.tabId, 'keyContext', { key: 'Space' }) : context;
  if (context.challenge) gateChallenge(ctx, { challenge: context.challenge, docId: context.docId });
  refuseSensitive(ctx, context);
  if (context.focused === false && !canvas) {
    throw new ActionFailure('TARGET_NOT_FOUND', 'Nothing on the page has the keyboard focus, so there is nowhere to type.', {
      nextAction: 'Click the field or editor first (or use field_fill for a form field), then type.',
    });
  }
  let approvedRisk: Risk | null = null;
  if (lines.length > 1 && context.submits) {
    // Enter submits here. Only as the very last character: whatever comes after it would be typed into the next page.
    const submitsLast = lines.length === 2 && lines[1] === '';
    const decision = submitsLast && ctx.bypass?.active && context.risk !== 'financial'
      ? await ctx.approve({
        fingerprint: context.submits.fingerprint,
        origin: page.origin,
        summary: `Type line break (Enter), which ${context.submits.action ?? 'submits'} ${context.submits.role} "${context.submits.name}"`,
        risk: context.risk,
      })
      : null;
    if (decision?.status === 'blocked') {
      throw new ActionFailure('POLICY_BLOCKED',
        `Type line break (Enter), which ${context.submits.action ?? 'submits'} ${context.submits.role} "${context.submits.name}" is blocked by the user's settings (BrowserZap Settings → Permissions).`, {
          nextAction: 'Do not retry. Tell the user this kind of action is blocked in their BrowserZap permissions; they can change it there.',
        });
    }
    if (decision?.status !== 'approved') {
      throw new ActionFailure('INVALID_ARGUMENT',
        `A line break presses Enter, which would submit ${context.submits.role} "${context.submits.name}" here.`, {
          nextAction: 'Type the text without line breaks, then press Enter with browser_press_key key "Enter" (it asks for approval when needed).',
        });
    }
    approvedRisk = context.risk;
  }
  // A space presses the focused control (a "Delete account" button, a "Send" checkbox): only a control that a click
  // would ask about is refused. Spaces in a text field, an editor or a canvas app are typing and never come here.
  // Bypass mode changes nothing here: words typed at a button are a mistake, and every space in them would press it.
  if (spaced && spaceContext.submits && CONFIRMATION_RISKS.has(spaceContext.risk)) {
    throw new ActionFailure('INVALID_ARGUMENT',
      `A space in this text presses ${spaceContext.submits.role} "${spaceContext.submits.name}", which needs the user's approval.`, {
        nextAction: 'Click a text field or editor first, then type. To press that control, use browser_press_key key "Space" (it asks for approval).',
      });
  }
  try {
    await ensureDebuggerAttached(ctx.tabId);
  } catch (err) {
    if (err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED') {
      throw new ActionFailure('PERMISSION_REQUIRED', 'Typing text needs Chrome\'s trusted input, and the debugger could not attach to this tab.', {
        nextAction: 'Allow BrowserZap to control the tab and retry, or use field_fill on a form field.',
      });
    }
    throw err;
  }
  const before = await engine<Observation>(ctx.tabId, 'observe', {});
  if (context.point) {
    const moved = await engine<{ mutations?: number }>(ctx.tabId, 'cursor', { phase: 'move', point: context.point }, 1500).catch(() => null);
    if (moved && typeof moved.mutations === 'number') before.mutations = moved.mutations;
  }
  const submits = context.submits?.fingerprint ?? null;
  let stopped: string | null = null;
  /** What has gone to the page so far. */
  let typed = '';
  for (let i = 0; i < lines.length; i += 1) {
    if (ctx.signal?.aborted) throw new ActionFailure('CANCELLED', `The call was cancelled after ${Array.from(typed).length} character(s) were typed.`);
    if (i > 0) {
      stopped = await stopTyping(ctx, before.docId, 'Enter', Boolean(canvas), submits);
      if (stopped) break;
      const beforeEnter = spreadsheet ? await engine<{ mutations?: number }>(ctx.tabId, 'observe', {}, BOOKKEEPING_TIMEOUT_MS).catch(() => null) : null;
      await Promise.all([
        sendInput(ctx.tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', ...ENTER_KEY, text: '\r', unmodifiedText: '\r' }),
        sendInput(ctx.tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...ENTER_KEY }),
      ]);
      // Spreadsheets commit the cell and move selection to the next row asynchronously after Enter.
      // Bounded, cancellable poll exits early on DOM change (same-origin Sheets) or after SPREADSHEET_ENTER_SETTLE_MS
      // for cross-origin iframes (Excel Online) (D-0.10-2).
      if (spreadsheet) {
        await poll<true>({ budgetMs: SPREADSHEET_ENTER_SETTLE_MS, intervalMs: 20, sleepFirst: true, signal: ctx.signal }, async () => {
          if (typeof beforeEnter?.mutations !== 'number') return { done: false };
          const now = await engine<{ mutations?: number }>(ctx.tabId, 'observe', {}, BOOKKEEPING_TIMEOUT_MS).catch(() => null);
          return { done: typeof now?.mutations === 'number' && now.mutations !== beforeEnter.mutations, value: true };
        });
      }
      typed += '\n';
      stopped = lines[i] ? await stopTyping(ctx, before.docId, lines[i].includes(' ') ? 'Space' : '', Boolean(canvas), submits) : null;
      if (stopped) break;
    }
    // Spreadsheets (Excel Online, Google Sheets) require a real initial keydown to transition from Ready mode to Edit
    // mode and brief pacing so early characters are not dropped while the cell editor activates.
    if (spreadsheet) await typeTrusted(ctx.tabId, lines[i], { paceFirst: true, signal: ctx.signal });
    // A non-spreadsheet canvas editor's hidden input (Google Docs) takes a whole line through Chrome's text input at
    // once; per-character key events cost about 0.1 s each there (102 characters took 13 s in Google Docs, E-16).
    else if (canvas && !context.point && lines[i]) await sendInput(ctx.tabId, 'Input.insertText', { text: lines[i] });
    else await typeTrusted(ctx.tabId, lines[i]);
    typed += lines[i];
  }
  const evidence = await observeAfter(ctx, { docId: before.docId, mutations: before.mutations, at: before.at, url: before.url }, undefined, watchMs);
  evidence.input = 'trusted';
  evidence.typedChars = Array.from(typed).length;
  if (lines.length > 1) evidence.lineBreaks = typed.split('\n').length - 1;
  if (approvedRisk) evidence.risk = approvedRisk;
  if (context.sensitive) evidence.sensitive = context.sensitive;
  if (settledMs > 0) evidence.waitedForSettleMs = settledMs;
  if (stopped) {
    evidence.typingStopped = true;
    return failed(id, 'POSTCONDITION_NOT_MET', `Typed the first ${evidence.typedChars} character(s) and stopped: ${stopped}. The rest was not typed.`, {
      evidence,
      nextAction: 'Look at the page with page_inspect, put the focus where the rest of the text belongs, and type only the rest. Do not type the whole text again.',
    }, await pageState(ctx.tabId));
  }
  const breaks = lines.length > 1 ? ` and ${lines.length - 1} line break(s)` : '';
  if (canvas) {
    evidence.canvasEditor = canvas;
    evidence.verified = false;
    return completed(id, `Typed ${evidence.typedChars} character(s)${breaks} in ${canvas}.${canvasCaveat(canvas)}`, { evidence }, await pageState(ctx.tabId));
  }
  const site = await siteErrorOn(ctx.tabId);
  if (site) {
    return failed(id, 'SITE_ERROR', `Typed the text, but ${describeSiteError(site)}.`, {
      evidence: { ...evidence, siteError: site },
      nextAction: SITE_ERROR_NEXT,
    }, await pageState(ctx.tabId));
  }
  const summary = evidence.noObservableChange
    ? `Typed ${evidence.typedChars} character(s)${breaks} at the caret, but no page change was observed.`
    : `Typed ${evidence.typedChars} character(s)${breaks} at the caret; the page changed.`;
  return completed(id, summary, {
    evidence,
    ...(evidence.noObservableChange ? { nextAction: 'Check that the right field had the focus (page_inspect or screenshot_capture); click it first if not.' } : {}),
  }, await pageState(ctx.tabId));
}

export async function doPressKey(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const rawKey = typeof params.key === 'string' ? params.key : '';
  const text = typeof params.text === 'string' ? params.text : '';
  if (rawKey && text) throw new ActionFailure('INVALID_ARGUMENT', 'Pass either key (one key or chord) or text (text to type), not both.');
  if (!rawKey && !text) throw new ActionFailure('INVALID_ARGUMENT', 'Pass key (one key or chord, e.g. "Enter" or "ctrl+b") or text (text to type at the caret).');
  if (text) return doTypeText(id, ctx, text);
  const explicit = Array.isArray(params.modifiers) ? (params.modifiers as string[]) : [];
  // The grammar is checked before anything touches the page (F-4): a bad key
  // is INVALID_ARGUMENT, never a half-sent chord.
  const parsed = parseKey(rawKey, explicit);
  if ('error' in parsed) {
    throw new ActionFailure('INVALID_ARGUMENT', `Unsupported key "${rawKey}": ${parsed.error}. Allowed: ${KEY_GRAMMAR}.`);
  }

  const page = await checkPage(ctx);
  const { settledMs, canvas, watchMs } = await settleUnlessCanvas(ctx);
  const submit = isSubmitKey(parsed);

  // Enter inside a form submits it, so it gets the same policy as clicking
  // that form's submit button. Ctrl+Enter often sends: same rule.
  const context = await engine<KeyContext>(ctx.tabId, 'keyContext', { key: submit ? 'Enter' : parsed.base, remember: !canvas });
  if (context.challenge) gateChallenge(ctx, { challenge: context.challenge, docId: context.docId });
  // Same rule as field_fill: a key that would put text into a password, one-time-code or card field (a character, Space,
  // or a paste shortcut) is the person's to press, but for the ones bypass mode types.
  if (putsText(parsed)) refuseSensitive(ctx, context);
  if (context.submits && CONFIRMATION_RISKS.has(context.risk)) {
    await requireApproval(ctx, {
      fingerprint: context.submits.fingerprint,
      origin: page.origin,
      summary: `Press ${describeKey(parsed)}, which ${context.submits.action ?? 'submits'} ${context.submits.role} "${context.submits.name}"`,
      risk: context.risk,
      docId: context.docId,
      url: page.url,
    }, params.approvalId as string | undefined, context.ref);
    // The approval may have been held for a while, and focus can move meanwhile (the page, or the person's own Tab).
    // The key goes only to the control that was approved: anything else is looked at again from the start.
    const now = await engine<KeyContext>(ctx.tabId, 'keyContext', { key: submit ? 'Enter' : parsed.base, remember: !canvas });
    if (now.submits?.fingerprint !== context.submits.fingerprint || now.ref !== context.ref) {
      throw new ActionFailure('STALE_SNAPSHOT',
        `The focus moved while waiting for approval, so ${describeKey(parsed)} was not pressed (it was approved for ${context.submits.role} "${context.submits.name}").`, {
          nextAction: 'Look at the page again with page_inspect, put the focus where you want the key, and press it again.',
        });
    }
  }

  const before = await engine<Observation>(ctx.tabId, 'observe', {});
  const pressed = describeKey(parsed);
  let input: 'trusted' | 'dom' = 'trusted';
  let keyResult: { prevented?: boolean; defaultAction?: string } = {};
  // The requests this key starts (an SPA search on Enter) are the key's own: the watch holds for them like a click's (B3).
  const pressStartedAt = Date.now();

  try {
    await ensureDebuggerAttached(ctx.tabId);
  } catch (err) {
    if (!(err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED')) throw err;
    input = 'dom';
    try {
      keyResult = await engine<{ ok: true; prevented: boolean; defaultAction: string }>(ctx.tabId, 'pressKey', {
        key: parsed.base,
        code: parsed.code,
        keyCode: parsed.keyCode,
        modifiers: parsed.modifiers,
      });
    } catch (error) {
      // Enter on a link or form can tear the document down before the reply.
      if (!(error instanceof Navigating)) throw error;
    }
  }

  if (input === 'trusted') {
    // Draw the arrow at the focused control before the key is delivered, so the
    // person sees what is about to be pressed. Same baseline rule as a click:
    // the glide is visual, so the change baseline moves with it.
    // `aim` answers within ~80 ms and plays the press where the glide ends (A6).
    if (context.point) {
      const moved = await engine<{ mutations?: number }>(ctx.tabId, 'cursor', {
        phase: 'aim', point: context.point, label: `press ${pressed}`,
      }, BOOKKEEPING_TIMEOUT_MS).catch(() => null);
      if (moved && typeof moved.mutations === 'number') before.mutations = moved.mutations;
    }
    if (parsed.printable && parsed.modifiers.length === 0) {
      // A printable key is typing: same trusted path as field_fill.
      await typeTrusted(ctx.tabId, parsed.base);
    } else {
      const base = {
        key: parsed.key,
        code: parsed.code,
        windowsVirtualKeyCode: parsed.keyCode,
        nativeVirtualKeyCode: parsed.keyCode,
        modifiers: parsed.bits,
      };
      const enterLineBreak = parsed.base === 'Enter' && (parsed.bits === MODIFIER_BITS.alt || parsed.bits === MODIFIER_BITS.shift);
      const text = parsed.text && (!parsed.bits || enterLineBreak) ? parsed.text : undefined;
      await Promise.all([
        sendInput(ctx.tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) }),
        sendInput(ctx.tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base }),
      ]);
    }
  }

  const acted = Boolean(keyResult.defaultAction && keyResult.defaultAction !== 'none');
  // Like a click, a submitting key (Enter, Ctrl+Enter) in a web app is not reported settled while the requests it started
  // are loading: the result (the search's rows) is drawn when they end. Bounded by the same budget as a click's hold
  // (LIMITS.NAVIGATION_FOLLOW_MS). Ordinary keys do not hold: typing into an autosuggest box must stay quick.
  const evidence = await observeAfter(ctx, {
    docId: before.docId,
    mutations: before.mutations,
    at: before.at,
    url: before.url,
    acted,
    ...(submit ? { networkSinceMs: pressStartedAt } : { ordinaryKey: true }),
  }, undefined, watchMs);
  evidence.input = input;
  evidence.key = pressed;
  if (context.submits && CONFIRMATION_RISKS.has(context.risk)) evidence.risk = context.risk;
  if (keyResult.defaultAction) evidence.defaultAction = keyResult.defaultAction;
  if (keyResult.prevented) evidence.pagePreventedDefault = true;
  if (settledMs > 0) evidence.waitedForSettleMs = settledMs;
  const { site, report } = await timed(ctx, 'conclude', concludeReads(ctx.tabId, !(evidence.navigated || canvas)));
  if (report) evidence.changes = report;
  if (site) {
    return failed(id, 'SITE_ERROR', `Pressed ${pressed}, but ${describeSiteError(site)}.`, {
      evidence: { ...evidence, siteError: site },
      nextAction: SITE_ERROR_NEXT,
    }, await pageState(ctx.tabId));
  }
  if (evidence.noObservableChange && input === 'dom') {
    evidence.inputNote = 'The debugger could not attach, so the key was dispatched inside the page. ' +
      'If this site ignores untrusted key events, allow BrowserZap to control the tab and retry.';
  }
  if (canvas) {
    evidence.canvasEditor = canvas;
    return completed(id, `Pressed ${pressed} in ${canvas}.${canvasCaveat(canvas)}`, { evidence }, await pageState(ctx.tabId));
  }
  // Ctrl+B / Ctrl+I / Ctrl+U toggle formatting that the next typed text inherits: say what is on now (E-3).
  if ((parsed.modifiers.includes('ctrl') || parsed.modifiers.includes('meta')) && /^[biu]$/i.test(parsed.base)) {
    const format = await readFormat(ctx.tabId);
    if (format) {
      evidence.format = format;
      const words = describeFormat(format);
      return completed(id, `Pressed ${pressed}; at the caret now: ${words || 'plain text (no bold, italic or underline)'}.`, { evidence }, await pageState(ctx.tabId));
    }
  }
  const summary = evidence.noObservableChange
    ? `Pressed ${pressed}, but no page change was observed.`
    : `Pressed ${pressed}; ${evidence.navigated ? 'the page navigated'
      : !evidence.domChanged && acted ? `default action: ${keyResult.defaultAction}` : 'the page changed'}.`;
  return completed(id, summary, { evidence }, await pageState(ctx.tabId));
}
