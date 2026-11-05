/**
 * Page engine: file inputs for `file_upload` (ROADMAP 0.5.4).
 *
 * The service worker attaches the file with the debugger's
 * DOM.setFileInputFiles, which needs to find the exact element the target
 * resolved to. `fileInput` checks that the ref is an <input type="file"> and
 * marks it with a one-off attribute the debugger can query; the mark is removed
 * right after. It also reports how many files the input holds, so the result
 * can say the attachment took. Never reads a file's content.
 */

import { resolveRef } from './match';

export const UPLOAD_MARK_ATTR = 'data-browserzap-upload';

function isFileInput(el: Element | null | undefined): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.type === 'file';
}

/** The one file input in `root`, or null when there is none or more than one. */
function onlyFileInput(root: ParentNode): HTMLInputElement | null {
  const inputs = root.querySelectorAll('input[type=file]');
  return inputs.length === 1 ? (inputs[0] as HTMLInputElement) : null;
}

/**
 * Most editors hide their file input and open it from a button ("Add an
 * image" on Medium, an attach icon in Gmail). Clicking that button would open
 * the system file dialog, which no agent can use. Given the button, use the
 * input it opens: one inside it, its label's control, the only one in the
 * nearest few enclosing elements, or the only one on the page. Never a guess
 * among several.
 */
function fileInputFor(el: Element): Element {
  if (isFileInput(el)) return el;
  // A text field, select or editor is never a stand-in for a file input.
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
    (el as HTMLElement).isContentEditable) return el;
  const inside = onlyFileInput(el);
  if (inside) return inside;
  const control = el.closest('label')?.control;
  if (isFileInput(control)) return control;
  let scope: Element | null = el.parentElement;
  for (let depth = 0; scope && depth < 4; depth++, scope = scope.parentElement) {
    const near = onlyFileInput(scope);
    if (near) return near;
    if (scope.querySelectorAll('input[type=file]').length > 1) return el;
  }
  return onlyFileInput(document) ?? el;
}

export function fileInput(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'mark');
  const mark = String(args.mark ?? '');
  if (phase === 'unmark') {
    document.querySelectorAll(`[${UPLOAD_MARK_ATTR}]`).forEach((el) => el.removeAttribute(UPLOAD_MARK_ATTR));
    return { ok: true };
  }
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const el = fileInputFor(entry.el);
  if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
    // A button may still open a file chooser the page creates on click; the
    // service worker can intercept that. A text field never can.
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ||
      (el as HTMLElement).isContentEditable;
    return {
      ok: false,
      code: 'TARGET_NOT_INTERACTABLE',
      message: `"${entry.name || el.tagName.toLowerCase()}" is not a file input. Target the page's "Choose file" input itself.`,
      canOpenChooser: !field,
    };
  }
  if (el.disabled) return { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: 'The file input is disabled.' };
  if (phase === 'check') {
    return { ok: true, files: el.files?.length ?? 0, names: Array.from(el.files ?? []).map((f) => f.name).slice(0, 10) };
  }
  if (mark) el.setAttribute(UPLOAD_MARK_ATTR, mark);
  return { ok: true, multiple: el.multiple, accept: el.accept || null, files: el.files?.length ?? 0 };
}
