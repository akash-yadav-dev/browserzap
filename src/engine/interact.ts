/**
 * Page engine: clicks, fills and selects.
 */

import type { Candidate } from '../types/engine';
import { bypassTypesInto } from '../types/sensitive';
import { clean, clip, composedContains, norm, pageHidden, textOf } from './dom';
import type { Entry } from './entries';
import { fail, notInteractable, quoted, resolveRef } from './match';
import { resolve } from './snapshot';
import { state } from './state';
import { clickProxy, controlState, firstRect } from './visibility';
import { MAX_CANDIDATES, MAX_NAME } from './vocabulary';
import { BLOCK_TAGS, blockChildrenOf, compactText, onlyReformatted, richFillMode, SPECIAL_INPUT_TYPES, type RichFillMode } from './fill-plan';

export function dispatchDomClick(el: Element): void {
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    detail: 1,
  };
  try {
    const pointer = { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', pointer));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', { ...pointer, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
  } catch {
    // PointerEvent construction failed; the click below is still delivered.
  }
  if (typeof (el as HTMLElement).click === 'function') (el as HTMLElement).click();
  else el.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
}

export function click(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref), args.expectedRisk);
  if ('ok' in entry) return entry;
  const proxy = clickProxy(entry.el);
  if (!proxy) return notInteractable(quoted(entry.name), 'is not visible.');
  const rect = firstRect(proxy);
  if (rect.width <= 0 || rect.height <= 0) {
    return notInteractable(quoted(entry.name), 'has no visible area.');
  }
  dispatchDomClick(proxy);
  return {
    ok: true,
    ref: args.ref,
    method: 'dom',
    hidden: pageHidden(),
    state: controlState(entry.el),
    mutations: state.mutations,
  };
}

export function editableOf(el: Element): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement) {
    const nonText = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'];
    return nonText.includes(el.type) ? null : el;
  }
  if ((el as HTMLElement).isContentEditable) return el as HTMLElement;
  return null;
}

/** A rich editor's editing host, the block the caret belongs in, and how to fill it. */
export interface RichTarget {
  host: HTMLElement;
  block: HTMLElement;
  mode: RichFillMode;
  /** Direct block-level children of the host: unchanged means the structure survived. */
  blockCount: number;
}

/**
 * Decide what a rich editor fill touches. Never the host when it is a
 * multi-block document: selecting that would replace the whole story (the
 * Medium bug, B-27). A single block may be replaced; an empty one is typed
 * into; a multi-block host appends at the end of its last block.
 */
export function richTarget(host: HTMLElement): RichTarget {
  const blocks = blockChildrenOf(host.children) as HTMLElement[];
  const mode = richFillMode({ blockChildren: blocks.length, empty: clean(textOf(host)) === '' });
  const block = mode === 'append' ? deepestLastBlock(blocks[blocks.length - 1] ?? host) : host;
  return { host, block, mode, blockCount: blocks.length };
}

/**
 * Medium nests its paragraphs inside a section, so the host's last block is a
 * wrapper. The end of the document is the end of the innermost last block.
 */
function deepestLastBlock(block: HTMLElement): HTMLElement {
  let current = block;
  for (let depth = 0; depth < 8; depth++) {
    const inner = blockChildrenOf(current.children) as HTMLElement[];
    if (!inner.length) break;
    current = inner[inner.length - 1];
  }
  return current;
}

/**
 * The block holding a collapsed caret the agent (or the page) put inside a
 * multi-block editor, e.g. after clicking its title. Typing there is what a
 * person does; moving the caret to the end would put a title into the body.
 */
function caretBlockIn(host: HTMLElement): HTMLElement | null {
  if (!composedContains(host, deepActiveElement())) return null;
  const selection = getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  let node: Node | null = selection.anchorNode;
  if (!node || !host.contains(node)) return null;
  while (node && node !== host) {
    if (node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName) && !blockChildrenOf(node.children).length) return node;
    node = node.parentNode;
  }
  return null;
}

/** The block a caret-mode fill typed into, read back by fillVerify for the same ref. */
let caretFill: { ref: string; block: HTMLElement; tag: string } | null = null;

/** Typed shortcuts an editor turns into structure: "1. " a list, "> " a quote, "# " a heading. */
const BLOCK_SHORTCUT = /^\s*(?:[-*+]|\d+[.)]|>|#{1,6}|`{3})\s*$/;

/** Viewport point in the block, after bringing it into view. */
function richPoint(block: HTMLElement): { point?: { x: number; y: number }; pageRect?: { x: number; y: number; width: number; height: number } } {
  block.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = firstRect(block);
  if (rect.width <= 0 || rect.height <= 0) return {};
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return {};
  // The caret goes on the first line; the outline the person sees covers the
  // whole block, so a paragraph that wraps is not cut off at its first line.
  const box = block.getBoundingClientRect();
  return {
    point: { x, y },
    pageRect: { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height },
  };
}

/**
 * Prepare a fill. Changes nothing except focus and (for a plain field) the
 * text selection; the text itself is typed by the service worker through
 * Chrome's trusted input channel (F-1). A toggle or a special input type is
 * reported so the caller uses the value path instead.
 */
export function fillPrepare(args: Record<string, unknown>) {
  const resolved = resolve({ target: args.target, purpose: 'fill', scroll: true });
  if (!resolved.ok) return resolved;
  const el = resolveRef(resolved.ref) as Entry;
  // Bypass mode types a password or a one-time code (`secrets`); a card or bank field stays the person's in every mode.
  if (resolved.sensitive && !(args.secrets === true && bypassTypesInto(resolved.sensitive))) {
    // `sensitive` rides along so the service worker can ask the person in the
    // right words ("your password", "your one-time code"): a kind, never a value.
    return fail('USER_ACTION_REQUIRED',
      `"${resolved.name}" is a sensitive field (${resolved.sensitive}), so it is for the user to fill. ${args.secrets === true ? 'Card and bank fields are never typed by an agent.' : 'BrowserZap types into it only in bypass mode.'}`,
      { target: { ref: resolved.ref, role: resolved.role, name: resolved.name }, sensitive: resolved.sensitive });
  }
  if (el.el instanceof HTMLInputElement && (el.el.type === 'checkbox' || el.el.type === 'radio')) {
    return { ...resolved, kind: 'toggle', checked: el.el.checked };
  }
  if (el.el instanceof HTMLSelectElement) {
    return fail('UNSUPPORTED_CONTROL', `"${resolved.name}" is a <select>. Use select_option.`, { target: resolved });
  }
  // Date, time, color and range controls have no caret to type at: the value
  // setter is the only path that works for every one of them. editableOf
  // deliberately treats range and color as non-text, so check them here first.
  if (el.el instanceof HTMLInputElement && SPECIAL_INPUT_TYPES.has(el.el.type)) {
    return { ...resolved, kind: 'value', fieldKind: 'special', focused: false };
  }
  const editable = editableOf(el.el);
  if (!editable) {
    return fail('UNSUPPORTED_CONTROL', `${resolved.role} "${resolved.name}" does not accept text.`, { target: resolved });
  }
  if ((editable as HTMLInputElement).readOnly) {
    return fail('TARGET_NOT_INTERACTABLE', `"${resolved.name}" is read-only.`, { target: resolved });
  }

  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    editable.focus({ preventScroll: true });
    // select() is a no-op on email/number inputs (no selection API). Setting
    // the value and dispatching `input` would be the old in-page write, so use
    // the selection the field does support; trusted typing then replaces it.
    const selectable = editable instanceof HTMLTextAreaElement ||
      ['text', 'search', 'url', 'tel', 'password', ''].includes(editable.type);
    if (selectable) editable.select();
    return {
      ...resolved,
      kind: 'text',
      fieldKind: editable instanceof HTMLTextAreaElement ? 'textarea' : 'input',
      mode: 'replace',
      selectable,
      focused: composedContains(editable, deepActiveElement()),
    };
  }

  const host = editable as HTMLElement;
  const target = richTarget(host);
  caretFill = null;
  if (target.mode === 'append') {
    const caretBlock = caretBlockIn(host);
    if (caretBlock) {
      target.mode = 'caret';
      target.block = caretBlock;
      caretFill = { ref: resolved.ref, block: caretBlock, tag: caretBlock.tagName };
    }
  }
  const geometry = richPoint(target.block);
  return {
    ...resolved,
    ...(geometry.point ? { point: geometry.point } : {}),
    ...(geometry.pageRect ? { pageRect: geometry.pageRect } : {}),
    kind: 'text',
    fieldKind: 'rich',
    mode: target.mode,
    blockCount: target.blockCount,
    preTextLength: clean(textOf(target.block)).length,
    focused: false,
    // The service worker places the caret with a trusted click, then fillSelect
    // selects exactly what the mode says. Never the whole editing host.
  };
}

export function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}

/**
 * The value-setter path, kept only for controls that have no caret to type at:
 * date, time, datetime-local, month, week, color and range inputs. Every other
 * text field is typed through Chrome's trusted input channel, and a rich
 * editor is never touched this way (that is what broke Medium, B-27).
 */
export function fillApply(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const wanted = String(args.value ?? '');
  const el = entry.el;
  if (!(el instanceof HTMLInputElement) || !SPECIAL_INPUT_TYPES.has(el.type)) {
    return fail('INTERNAL', 'fillApply is only for date, time, color and range inputs; text fields use trusted typing.');
  }
  el.focus({ preventScroll: true });
  setNativeValue(el, wanted);
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const actual = el.value;
  const verified = el.type === 'range' ? Number(actual) === Number(wanted) : clean(actual) === clean(wanted);
  return { ok: true, verified, method: 'nativeSetter', length: actual.length, mutations: state.mutations };
}

/**
 * Point the caret at exactly the block the fill plan chose. Runs after the
 * trusted click; setting a selection is not an input event and changes no
 * editor state by itself.
 */
export function fillSelect(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const el = entry.el as HTMLElement;
  if (!el.isContentEditable) {
    return fail('UNSUPPORTED_CONTROL', 'fillSelect applies only to a contenteditable target.');
  }
  const target = richTarget(el);
  target.host.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(target.block);
  if (target.mode !== 'replace') range.collapse(target.mode === 'insert');
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return { ok: true, mode: target.mode, blockCount: target.blockCount, mutations: state.mutations };
}

/**
 * Read a filled field back and say whether the page kept the text, without
 * ever returning the text. For a rich editor the target block must still be
 * connected and the host must still have its blocks.
 */
/** The text field that has focus, if any: an input or textarea, or a contenteditable. */
function focusedField(): Element | null {
  const active = deepActiveElement();
  if (active instanceof HTMLTextAreaElement) return active;
  if (active instanceof HTMLInputElement) return editableOf(active) !== null ? active : null;
  return (active as HTMLElement | null)?.isContentEditable ? active : null;
}

const CODE_EDITOR = '.cm-editor, .monaco-editor, .CodeMirror, .ace_editor';
const CODE_LINES = '.cm-line, .view-line, .CodeMirror-line, .ace_line';

export function fillVerify(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  // Some sites swap the field for a new element when it takes focus (Wikipedia's
  // search, many comboboxes). The typing went to the caret, so read back the
  // field that has focus now instead of reporting the swap as a failure.
  const swapped = 'ok' in entry ? focusedField() : null;
  if ('ok' in entry && !swapped) {
    return { ok: true, verified: false, reformatted: false, reason: 'detached', length: 0, mode: 'replace', blockExists: false, blockCount: 0 };
  }
  const wanted = String(args.value ?? '');
  const el = swapped ?? (entry as Entry).el;

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const actual = el.value;
    const exact = el instanceof HTMLInputElement && el.type === 'number'
      ? Number(actual) === Number(wanted)
      : clean(actual) === clean(wanted);
    const reformatted = !exact && (norm(actual) === norm(wanted) || onlyReformatted(actual, wanted));
    return {
      ok: true,
      verified: exact || reformatted,
      reformatted: reformatted && !exact,
      length: actual.length,
      mode: 'replace',
      blockExists: true,
      blockCount: 0,
    };
  }
  if (!(el as HTMLElement).isContentEditable) {
    return { ok: true, verified: false, reformatted: false, reason: 'not-editable', length: 0, mode: 'replace', blockExists: false, blockCount: 0 };
  }

  // A code editor (CodeMirror, Monaco, Ace): one block per line, brackets and quotes closed as you type, indentation
  // added. The whole text is read across its lines, letters and digits only (backlog E-14).
  const code = (el as Element).closest(CODE_EDITOR);
  if (code) {
    const lines = Array.from(code.querySelectorAll(CODE_LINES));
    const have = compactText(lines.length ? lines.map((l) => l.textContent ?? '').join(' ') : (code.textContent ?? ''));
    const wantLines = wanted.split(/\r?\n/).map(compactText).filter(Boolean);
    const found = wantLines.filter((line) => have.includes(line)).length;
    const whole = compactText(wanted) !== '' && have.includes(compactText(wanted));
    const base = { ok: true, length: have.length, mode: 'caret', blockExists: true, blockCount: lines.length };
    if (whole || (wantLines.length > 0 && found === wantLines.length)) return { ...base, verified: true, reformatted: !whole, reason: 'code-editor' };
    // A long text: the editor draws only the lines on screen, so part of it cannot be read back.
    return { ...base, verified: false, reformatted: false, reason: found > 0 ? 'code-editor-partial' : 'code-editor' };
  }

  const target = richTarget(el as HTMLElement);
  if (args.mode === 'caret' && caretFill && caretFill.ref === String(args.ref)) {
    target.mode = 'caret';
    // Medium replaces a paragraph with a new element on its first keystroke:
    // read back the block that holds the caret now, not the detached one.
    target.block = caretFill.block.isConnected ? caretFill.block : (caretBlockIn(target.host) ?? caretFill.block);
  }
  const block = target.block;
  if (!block.isConnected) {
    return { ok: true, verified: false, reformatted: false, reason: 'block-gone', length: 0, mode: target.mode, blockExists: false, blockCount: target.blockCount };
  }
  const actual = clean(textOf(block));
  const wantedText = clean(wanted);
  let exact = false;
  let reformatted = false;
  if (target.mode === 'caret') {
    // Typed at a caret that may sit anywhere in the block, and the page may
    // drop the block's placeholder text as it starts: the text must be in it.
    // Medium curls quotes and apostrophes as they are typed: compare letters and digits too.
    exact = actual.includes(wantedText);
    reformatted = !exact && (norm(actual).includes(norm(wantedText)) ||
      (compactText(wantedText) !== '' && compactText(actual).includes(compactText(wantedText))));
    // "1. " typed at the start of a paragraph became a list item (the text is
    // the list's marker now): the editor kept it, as structure.
    const now = caretBlockIn(target.host);
    if (!exact && !reformatted && BLOCK_SHORTCUT.test(wanted) && caretFill && now && now.tagName !== caretFill.tag) {
      return { ok: true, verified: true, reformatted: true, reason: 'converted', length: actual.length, mode: target.mode, blockExists: true, blockCount: target.blockCount };
    }
  } else if (target.mode === 'append') {
    const preLength = Number(args.preTextLength) || 0;
    const compactWanted = compactText(wantedText);
    exact = target.blockCount > 0 && (actual === wantedText || actual.endsWith(wantedText)) &&
      actual.length >= preLength + wantedText.length;
    reformatted = !exact && (norm(actual).includes(norm(wantedText)) ||
      (compactWanted !== '' && compactText(actual).endsWith(compactWanted)));
  } else {
    exact = actual === wantedText;
    reformatted = !exact && (norm(actual) === norm(wantedText) || onlyReformatted(actual, wantedText) || actual.includes(wantedText));
  }
  return {
    ok: true,
    verified: exact || reformatted,
    reformatted: reformatted && !exact,
    length: actual.length,
    mode: target.mode,
    blockExists: true,
    blockCount: target.blockCount,
  };
}

export function selectOption(args: Record<string, unknown>) {
  const resolved = resolve({ target: args.target, purpose: 'select', scroll: true });
  if (!resolved.ok) return resolved;
  if (resolved.challenge && args.challengeCleared !== true) {
    return {
      ok: true,
      ref: resolved.ref,
      name: resolved.name,
      docId: resolved.docId,
      challenge: resolved.challenge,
      selected: { label: '', value: '' },
      changed: false,
      verified: false,
    };
  }
  const entry = resolveRef(resolved.ref) as Entry;
  const el = entry.el;
  if (!(el instanceof HTMLSelectElement)) {
    return fail('UNSUPPORTED_CONTROL',
      `${resolved.role} "${resolved.name}" is not a native <select>. Open it with element_click, then click the option.`,
      { target: resolved });
  }
  const option = (args.option ?? {}) as { label?: string; value?: string };
  const options = Array.from(el.options);
  let hits: HTMLOptionElement[] = [];
  if (option.value !== undefined) hits = options.filter((o) => o.value === option.value);
  else if (option.label !== undefined) {
    const wanted = norm(option.label);
    hits = options.filter((o) => norm(o.label || o.text) === wanted);
  } else {
    return fail('INVALID_ARGUMENT', 'option needs a label or a value.');
  }
  if (!hits.length) {
    return fail('TARGET_NOT_FOUND', `No option matches in "${resolved.name}".`, {
      candidates: options.slice(0, 20).map((o) => ({ ref: '', role: 'option', name: clip(clean(o.label || o.text), MAX_NAME), value: o.value })) as Candidate[],
    });
  }
  if (hits.length > 1) {
    return fail('TARGET_AMBIGUOUS', `${hits.length} options match in "${resolved.name}". Select by value instead.`, {
      candidates: hits.slice(0, MAX_CANDIDATES).map((o) => ({ ref: '', role: 'option', name: clean(o.label || o.text), value: o.value })) as Candidate[],
    });
  }
  const chosen = hits[0];
  if (chosen.disabled) return fail('TARGET_NOT_INTERACTABLE', `Option "${clean(chosen.label)}" is disabled.`);
  const before = el.value;
  el.focus({ preventScroll: true });
  el.value = chosen.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const verified = el.value === chosen.value && el.selectedOptions[0] === chosen;
  return {
    ok: true,
    ref: resolved.ref,
    name: resolved.name,
    selected: { label: clip(clean(chosen.label || chosen.text), MAX_NAME), value: chosen.value },
    changed: before !== el.value,
    verified,
    // For the person-facing cursor: where the control is, and whether its
    // name may be shown at all.
    sensitive: resolved.sensitive,
    point: resolved.point,
    pageRect: resolved.pageRect,
  };
}
