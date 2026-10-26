/**
 * Page engine: clicks, fills and selects.
 */

import type { Candidate } from '../types/engine';
import { clean, clip, composedContains, norm, pageHidden } from './dom';
import type { Entry } from './entries';
import { fail, match, notInteractable, quoted, resolveRef } from './match';
import { resolve } from './snapshot';
import { state } from './state';
import { clickProxy, controlState, firstRect } from './visibility';
import { MAX_CANDIDATES, MAX_NAME } from './vocabulary';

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
  const entry = resolveRef(String(args.ref));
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

/** Focus a text field and select its content so the next insertText replaces it. */
export function fillPrepare(args: Record<string, unknown>) {
  const resolved = resolve({ target: args.target, purpose: 'fill', scroll: true });
  if (!resolved.ok) return resolved;
  const el = resolveRef(resolved.ref) as Entry;
  if (resolved.sensitive) {
    // `sensitive` rides along so the service worker can ask the person in the
    // right words ("your password", "your one-time code"): a kind, never a value.
    return fail('USER_ACTION_REQUIRED',
      `"${resolved.name}" is a sensitive field (${resolved.sensitive}). BrowserZap never types into it; ask the user to fill it.`,
      { target: { ref: resolved.ref, role: resolved.role, name: resolved.name }, sensitive: resolved.sensitive });
  }
  if (el.el instanceof HTMLInputElement && (el.el.type === 'checkbox' || el.el.type === 'radio')) {
    return { ...resolved, kind: 'toggle', checked: el.el.checked };
  }
  if (el.el instanceof HTMLSelectElement) {
    return fail('UNSUPPORTED_CONTROL', `"${resolved.name}" is a <select>. Use select_option.`, { target: resolved });
  }
  const editable = editableOf(el.el);
  if (!editable) {
    return fail('UNSUPPORTED_CONTROL', `${resolved.role} "${resolved.name}" does not accept text.`, { target: resolved });
  }
  if ((editable as HTMLInputElement).readOnly) {
    return fail('TARGET_NOT_INTERACTABLE', `"${resolved.name}" is read-only.`, { target: resolved });
  }
  editable.focus({ preventScroll: true });
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    // select() is a no-op on email/number inputs (no selection API), so the
    // next insertText would append. Clear those first.
    const selectable = editable instanceof HTMLTextAreaElement ||
      ['text', 'search', 'url', 'tel', 'password', ''].includes(editable.type);
    if (selectable) editable.select();
    else if (editable.value) setNativeValue(editable, '');
  } else {
    const range = document.createRange();
    range.selectNodeContents(editable);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  const focused = composedContains(editable, deepActiveElement());
  // With no verification page to gate on, write in the same call and save the
  // service worker a round-trip. Otherwise it decides, then calls fillApply.
  if (typeof args.value === 'string' && !resolved.challenge) {
    return { ...resolved, kind: 'text', focused, applied: fillApply({ ref: resolved.ref, value: args.value }) };
  }
  return { ...resolved, kind: 'text', focused };
}

export function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

export function currentValue(el: Element): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return (el as HTMLElement).innerText ?? '';
}

export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}

/**
 * Write the value and compare it locally. Runs synchronously in the isolated
 * world, so the write and the check cannot be reordered (CDP insertText goes
 * over a different channel and could land after the check). The value is
 * never returned.
 */
export function fillApply(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const wanted = String(args.value ?? '');
  const el = entry.el;
  let method: string;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.focus({ preventScroll: true });
    setNativeValue(el, wanted);
    method = 'nativeSetter';
  } else {
    const html = el as HTMLElement;
    html.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(html);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    // execCommand fires beforeinput/input like typing; editors rely on that.
    const ok = wanted ? document.execCommand('insertText', false, wanted) : document.execCommand('delete');
    if (!ok) html.textContent = wanted;
    method = ok ? 'insertText' : 'textContent';
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
  const actual = currentValue(el);
  const verified = el instanceof HTMLInputElement && el.type === 'number'
    ? Number(actual) === Number(wanted)
    : clean(actual) === clean(wanted);
  return { ok: true, verified, method, length: actual.length, mutations: state.mutations };
}

export function selectOption(args: Record<string, unknown>) {
  const resolved = resolve({ target: args.target, purpose: 'select', scroll: true });
  if (!resolved.ok) return resolved;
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
