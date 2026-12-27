/**
 * Selection feature, service-worker side (0.9, backlog E-1, E-2, E-3): `text_select` selects a phrase in an editor or
 * field the way a person does, with a trusted mouse drag from its first to its last character, so the editor shows
 * its own toolbar (Medium's link and bold buttons). When the drag selects more or less than the phrase (word snapping),
 * the selection is set directly and the result says so. The result reports the formatting there (bold, italic, link)
 * and never echoes the page's text. Borrows target rules through the kit; imports no other feature.
 */

import type { ActionResult } from '../types/protocol';
import { CONFIRMATION_RISKS, type PressedControl, type ResolvedTarget, type Target } from '../types/engine';
import type { ActionContext } from '../actions/context';
import { pageState } from '../actions/context';
import { engine } from '../actions/engine-client';
import { ensureDebuggerAttached } from '../actions/debugger';
import { sendInput, yieldAt } from '../actions/input';
import { ActionFailure, completed, fromEngine } from '../actions/results';

type Params = Record<string, unknown>;
type Point = { x: number; y: number };
type Format = { bold: boolean; italic: boolean; underline: boolean; link: boolean } | null;

export interface SelectionKit {
  checkPage(ctx: ActionContext): Promise<{ origin: string }>;
  settle(ctx: ActionContext): Promise<{ settledMs: number }>;
  resolve(ctx: ActionContext, target: Target, waitMs: number): Promise<ResolvedTarget>;
  targetWait(params: Params): number;
  gate(ctx: ActionContext, resolved: ResolvedTarget): void;
  describe(r: { role: string; name: string; context?: string }): string;
}

/** The formatting at the caret or selection, in words for a summary ("bold, link"), or ''. */
export function describeFormat(format: Format): string {
  if (!format) return '';
  return (['bold', 'italic', 'underline', 'link'] as const).filter((k) => format[k]).join(', ');
}

export async function readFormat(tabId: number): Promise<Format> {
  const result = await engine<{ ok: true; format: Format }>(tabId, 'formatAtCaret', {}).catch(() => null);
  return result?.format ?? null;
}

export async function doSelectText(id: string, ctx: ActionContext, params: Params, kit: SelectionKit): Promise<ActionResult> {
  await kit.checkPage(ctx);
  const { settledMs } = await kit.settle(ctx);
  const target = await kit.resolve(ctx, params.target as Target, Math.max(0, kit.targetWait(params) - settledMs));
  kit.gate(ctx, target);
  const text = String(params.text ?? '');
  if (!text.trim()) throw new ActionFailure('INVALID_ARGUMENT', 'text must name the words to select.');
  const occurrence = Number.isInteger(params.occurrence) ? Number(params.occurrence) : 1;

  const prep = await engine<
    | { ok: true; mode: 'field'; selectedChars: number }
    | { ok: true; mode: 'range'; start: Point; end: Point }
    | { ok: false; code: string; message: string }
  >(ctx.tabId, 'selectTextPrepare', { ref: target.ref, text, occurrence });
  if (!prep.ok) throw fromEngine(prep as never);

  let method: 'field' | 'mouse' | 'set' = 'field';
  let selectedChars = 0;
  let onControl = false;
  if (prep.mode === 'field') {
    selectedChars = prep.selectedChars;
  } else {
    // A press and a release on one control is a click on it. Words on a button that submits, deletes or pays are
    // selected directly instead, so selecting text never presses anything that needs an approval.
    const under = await engine<{ ok: true; start: PressedControl | null; end: PressedControl | null }>(ctx.tabId, 'pressTarget', { start: prep.start, end: prep.end });
    onControl = [under.start, under.end].some((control) => control !== null && CONFIRMATION_RISKS.has(control.risk));
    method = 'mouse';
    if (!onControl) try {
      await ensureDebuggerAttached(ctx.tabId);
      // Press on the first character, move across, let go on the last: the editor sees a person selecting.
      if (!target.hidden) await engine(ctx.tabId, 'cursor', { phase: 'move', point: prep.start, marker: 'arrow' }, 1500).catch(() => null);
      // Stop, the approval card and Done step aside where the button goes down, as for a click.
      await yieldAt(ctx.tabId, [prep.start]);
      await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: prep.start.x, y: prep.start.y });
      await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: prep.start.x, y: prep.start.y, button: 'left', buttons: 1, clickCount: 1 });
      const mid = { x: Math.round((prep.start.x + prep.end.x) / 2), y: Math.round((prep.start.y + prep.end.y) / 2) };
      for (const p of [mid, prep.end]) await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 });
      await sendInput(ctx.tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: prep.end.x, y: prep.end.y, button: 'left', buttons: 0, clickCount: 1 });
      if (!target.hidden) engine(ctx.tabId, 'cursor', { phase: 'click', point: prep.end, label: 'select', marker: 'arrow' }, 1500).catch(() => {});
    } catch (err) {
      if (!(err instanceof ActionFailure && err.code === 'PERMISSION_REQUIRED')) throw err;
    }
    const check = await engine<{ ok: true; selected: boolean; fixed: boolean; selectedChars: number }>(ctx.tabId, 'selectTextCheck', { ref: target.ref, text });
    if (check.fixed) method = 'set';
    selectedChars = check.selectedChars;
    if (!check.selected) {
      throw new ActionFailure('POSTCONDITION_NOT_MET', `Could not select that text in ${kit.describe(target)}: ${check.selectedChars} character(s) are selected instead.`, {
        nextAction: 'Check the text with page_inspect (it must match exactly, including punctuation), or select with browser_press_key shift+arrows.',
      });
    }
  }

  const format = await readFormat(ctx.tabId);
  const formatWords = describeFormat(format);
  const how = method === 'mouse' ? 'with the mouse' : method === 'set' ? `directly (${onControl ? 'a mouse press there would press a control' : 'the mouse selected a different span'})` : 'in the field';
  return completed(id, `Selected ${selectedChars} character(s) in ${kit.describe(target)} ${how}.` +
    `${formatWords ? ` It is ${formatWords}.` : ''} Shortcuts (ctrl+b, ctrl+i, ctrl+k) and the editor's toolbar now act on it; typing replaces it.`, {
    evidence: { method, selectedChars, ...(format ? { format } : {}), ...(occurrence > 1 ? { occurrence } : {}) },
    payload: { ref: target.ref, element: { role: target.role, name: target.name } },
  }, await pageState(ctx.tabId));
}
