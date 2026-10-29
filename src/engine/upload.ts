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

export function fileInput(args: Record<string, unknown>): unknown {
  const phase = String(args.phase ?? 'mark');
  const mark = String(args.mark ?? '');
  if (phase === 'unmark') {
    document.querySelectorAll(`[${UPLOAD_MARK_ATTR}]`).forEach((el) => el.removeAttribute(UPLOAD_MARK_ATTR));
    return { ok: true };
  }
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const el = entry.el;
  if (!(el instanceof HTMLInputElement) || el.type !== 'file') {
    return { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: `"${entry.name || el.tagName.toLowerCase()}" is not a file input. Target the page's "Choose file" input itself.` };
  }
  if (el.disabled) return { ok: false, code: 'TARGET_NOT_INTERACTABLE', message: 'The file input is disabled.' };
  if (phase === 'check') {
    return { ok: true, files: el.files?.length ?? 0, names: Array.from(el.files ?? []).map((f) => f.name).slice(0, 10) };
  }
  if (mark) el.setAttribute(UPLOAD_MARK_ATTR, mark);
  return { ok: true, multiple: el.multiple, accept: el.accept || null, files: el.files?.length ?? 0 };
}
