/**
 * Selection feature, page side (backlog E-2, E-3). `selectTextPrepare` finds the phrase and returns the points a mouse
 * drag selects it with; `selectTextCheck` reads what is selected now (its length and whether it is the phrase, never
 * the page's text) and, when the drag missed, sets the selection directly. `formatAtCaret` says which formatting
 * applies where the agent would type next. Registered in the page engine.
 */

import { fail, resolveRef } from '../engine/match';
import { findOccurrence, sameText } from './rules';

interface Located {
  range: Range;
}

/** The phrase's range inside `el`'s text, crossing element boundaries (bold runs, links). */
function locate(el: Element, text: string, occurrence: number): Located | null {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  let all = '';
  const starts: number[] = [];
  for (const node of nodes) {
    starts.push(all.length);
    all += node.data;
  }
  const found = findOccurrence(all, text, occurrence);
  if (!found) return null;
  // The start lies in the node whose text contains that offset; the end in the node whose text ends at or after it.
  const at = (offset: number, end: boolean): [Text, number] | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const s = starts[i];
      const e = s + nodes[i].length;
      if (end ? offset > s && offset <= e : offset >= s && offset < e) return [nodes[i], offset - s];
    }
    return null;
  };
  const a = at(found.start, false);
  const b = at(found.start + found.length, true);
  if (!a || !b) return null;
  const range = document.createRange();
  range.setStart(a[0], Math.min(a[1], a[0].length));
  range.setEnd(b[0], Math.min(b[1], b[0].length));
  return { range };
}

let pending: { ref: string; range: Range } | null = null;

export function selectTextPrepare(args: Record<string, unknown>) {
  const found = resolveRef(String(args.ref ?? ''));
  if ('ok' in found) return found;
  const el = found.el;
  const text = String(args.text ?? '');
  const occurrence = Math.max(1, Number(args.occurrence) || 1);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const match = findOccurrence(el.value, text, occurrence);
    if (!match) return fail('TARGET_NOT_FOUND', `That text is not in the field${occurrence > 1 ? ` ${occurrence} times` : ''}.`);
    el.focus();
    el.setSelectionRange(match.start, match.start + match.length);
    return { ok: true, mode: 'field', selectedChars: match.length };
  }
  const located = locate(el, text, occurrence);
  if (!located) return fail('TARGET_NOT_FOUND', `That text is not in ${el.getAttribute('aria-label') ? `"${el.getAttribute('aria-label')}"` : 'the element'}${occurrence > 1 ? ` ${occurrence} times` : ''}.`);
  const startEl = located.range.startContainer.parentElement;
  startEl?.scrollIntoView({ block: 'center', behavior: 'instant' });
  const rects = Array.from(located.range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  if (rects.length === 0) return fail('TARGET_NOT_INTERACTABLE', 'That text is not visible on screen.');
  const first = rects[0];
  const last = rects[rects.length - 1];
  pending = { ref: String(args.ref), range: located.range };
  return {
    ok: true,
    mode: 'range',
    // Just inside the first and last characters, at mid-height: where a person presses and lets go.
    start: { x: Math.round(first.left + 1), y: Math.round(first.top + first.height / 2) },
    end: { x: Math.round(last.right - 1), y: Math.round(last.top + last.height / 2) },
  };
}

/** After the drag: is exactly the phrase selected? If not, select it directly (`fixed: true`). */
export function selectTextCheck(args: Record<string, unknown>) {
  const text = String(args.text ?? '');
  const selection = getSelection();
  const now = selection?.toString() ?? '';
  if (sameText(now, text)) return { ok: true, selected: true, fixed: false, selectedChars: now.length };
  if (!pending || pending.ref !== String(args.ref) || !selection) return { ok: true, selected: false, fixed: false, selectedChars: now.length };
  selection.removeAllRanges();
  selection.addRange(pending.range);
  // Editors listen for the selection change to show their toolbar.
  document.dispatchEvent(new Event('selectionchange'));
  const after = selection.toString();
  pending = null;
  return { ok: true, selected: sameText(after, text), fixed: true, selectedChars: after.length };
}

/** Which formatting applies at the caret or selection: what the next typed text will look like (E-3). */
export function formatAtCaret() {
  const selection = getSelection();
  const node = selection?.focusNode ?? null;
  const el = node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null;
  if (!el) return { ok: true, format: null };
  const editable = (el as HTMLElement).isContentEditable;
  const state = (command: string) => {
    try {
      return editable && document.queryCommandState(command);
    } catch {
      return false;
    }
  };
  return {
    ok: true,
    format: {
      bold: state('bold') || el.closest('b,strong') !== null,
      italic: state('italic') || el.closest('i,em') !== null,
      underline: state('underline') || el.closest('u') !== null,
      link: el.closest('a[href]') !== null,
    },
  };
}
