/**
 * Page engine: teach by demonstration: record the person's own trusted input as workflow steps.
 */

import type { Target } from '../types/engine';
import { containerChain, nearestContainer } from './context';
import { clean, parentOf } from './dom';
import { match } from './match';
import { accessibleName, isFormField, isInteractive, roleOf } from './names';
import { resetMemos, state } from './state';
import { sensitivity } from './visibility';

// ─── Teach by demonstration (Phase 9) ────────────────────────────────────────

/**
 * While recording, the person's own clicks, typing, choices and Enter presses
 * become workflow steps. Only trusted events count (`isTrusted`): a page
 * script cannot add steps by dispatching synthetic events. Each step's target
 * is checked to resolve back to the same element (adding `within` if needed);
 * when no unique target exists the step is marked `ambiguous`. Values typed
 * into sensitive fields are never captured.
 */
export let recording: { off: () => void } | null = null;
export let recordSeq = 0;
export const recordedValues = new WeakMap<Element, string>();
/** Sensitive fields already recorded once. Their value is never kept, not even for comparing (SEC-H8). */
const recordedSensitive = new WeakSet<Element>();

/**
 * Whether this field's current value still has to be recorded as a step, remembering what is needed to say "already
 * recorded". An ordinary field remembers its value, so the same value is not recorded twice (change, then Enter). A
 * sensitive field (password, card number, one-time code) remembers only that it was recorded: its step carries no value
 * anyway, and a copy of the secret in a map would outlive the step. Exported for tests/recorder.test.mjs.
 */
export function noteRecorded(el: Element, value: string, sensitive: boolean): boolean {
  if (sensitive) {
    if (recordedSensitive.has(el)) return false;
    recordedSensitive.add(el);
    return true;
  }
  if (recordedValues.get(el) === value) return false;
  recordedValues.set(el, value);
  return true;
}

export function controlFor(node: EventTarget | null): Element | null {
  let current = node instanceof Element ? node : null;
  while (current && !isInteractive(current)) current = parentOf(current);
  return current;
}

export function recordTarget(el: Element): { target: Target; ambiguous: boolean; name: string } {
  // Listeners run outside run(), so start from fresh label caches each time.
  resetMemos();
  const { name, source } = accessibleName(el);
  const role = roleOf(el);
  const base: Target = isFormField(el) && name && source !== 'placeholder'
    ? { label: name }
    : name && source === 'placeholder' ? { text: name } : { role, name };
  const scopes = [nearestContainer(el), ...containerChain(el)].filter((s, i, all) => s && all.indexOf(s) === i);
  for (const target of [base, ...scopes.map((within) => ({ ...base, within }))]) {
    if (!name) break;
    const hit = match(target);
    if ('el' in hit && hit.el === el) return { target, ambiguous: false, name };
  }
  return { target: scopes[0] ? { ...base, within: scopes[0] } : base, ambiguous: true, name };
}

export function emit(step: Record<string, unknown>, value?: string): void {
  try {
    chrome.runtime.sendMessage({ source: 'engine-recorder', step: { ...step, id: `${state.docId}-${++recordSeq}` }, value });
  } catch { /* extension reloaded: recording ends with it */ }
}

export function isTextField(el: Element): boolean {
  return (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden', 'range', 'color'].includes(el.type)) ||
    el instanceof HTMLTextAreaElement;
}

/** Record a text field's current value once (on change, or just before Enter submits it). */
export function recordFill(el: Element): void {
  const { target, ambiguous, name } = recordTarget(el);
  const sensitive = Boolean(sensitivity(el, name));
  // A sensitive field's value is not even read here: nothing below uses it.
  const value = sensitive ? '' : (el as HTMLInputElement | HTMLTextAreaElement).value;
  if (!noteRecorded(el, value, sensitive)) return;
  emit({ tool: 'field_fill', args: { target }, label: `Type into "${name || 'field'}"`, param: name || 'value', sensitive, ambiguous },
    sensitive ? undefined : value);
}

export function recordStart(): { ok: true; recording: true } {
  if (recording) return { ok: true, recording: true };
  const onClick = (event: Event) => {
    if (!event.isTrusted) return;
    const el = controlFor(event.composedPath()[0] ?? null);
    if (!el || isTextField(el) || el instanceof HTMLSelectElement) return;
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return; // see onChange
    const before = state.mutations;
    const url = location.href;
    const { target, ambiguous, name } = recordTarget(el);
    const step = { tool: 'element_click', args: { target }, label: `Click ${roleOf(el)} "${name || '(unnamed)'}"`, ambiguous, expectChange: true };
    emit(step);
    const id = `${state.docId}-${recordSeq}`;
    // A click that changed nothing must not demand a change on replay.
    setTimeout(() => {
      if (state.mutations === before && location.href === url) {
        try { chrome.runtime.sendMessage({ source: 'engine-recorder', patch: { id, expectChange: false } }); } catch { /* gone */ }
      }
    }, 800);
  };
  const onChange = (event: Event) => {
    if (!event.isTrusted) return;
    const el = event.composedPath()[0];
    if (!(el instanceof Element)) return;
    if (isTextField(el)) {
      recordFill(el);
    } else if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.type === 'radio' && !el.checked) return;
      const { target, ambiguous, name } = recordTarget(el);
      emit({ tool: 'field_fill', args: { target, value: String(el.checked) }, label: `${el.checked ? 'Check' : 'Uncheck'} "${name}"`, ambiguous });
    } else if (el instanceof HTMLSelectElement) {
      const option = el.selectedOptions[0];
      if (!option) return;
      const { target, ambiguous, name } = recordTarget(el);
      const label = clean(option.label || option.text);
      emit({ tool: 'select_option', args: { target, option: { label } }, label: `Choose "${label}" in "${name}"`, ambiguous });
    }
  };
  const onKey = (event: Event) => {
    const key = event as KeyboardEvent;
    if (!key.isTrusted || key.key !== 'Enter' || key.isComposing) return;
    const el = key.composedPath()[0];
    if (!(el instanceof HTMLInputElement) || !isTextField(el)) return;
    recordFill(el); // the value is committed by Enter: record it before the key
    emit({ tool: 'browser_press_key', args: { key: 'Enter' }, label: 'Press Enter', expectChange: true });
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('keydown', onKey, true);
  recording = {
    off: () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('change', onChange, true);
      document.removeEventListener('keydown', onKey, true);
    },
  };
  return { ok: true, recording: true };
}

export function recordStop(): { ok: true; recording: false } {
  recording?.off();
  recording = null;
  return { ok: true, recording: false };
}
