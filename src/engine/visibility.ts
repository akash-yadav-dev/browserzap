/**
 * Page engine: visibility, interactability, sensitivity and control state.
 */

import { clean, clip } from './dom';
import { isFormField, labelsOf } from './names';
import { MAX_NAME, SENSITIVE_RE } from './vocabulary';

// ─── Visibility and state ────────────────────────────────────────────────────

export function isVisible(el: Element): boolean {
  const html = el as HTMLElement;
  if (typeof html.checkVisibility === 'function' &&
      !html.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return !el.closest('[inert],[aria-hidden="true"]');
}

/** The box to aim at: the first line box of an inline element (a wrapped link), or its bounding box. */
export function firstRect(el: Element): DOMRect {
  return el.getClientRects()[0] ?? el.getBoundingClientRect();
}

/** A visually hidden checkbox/radio styled through its label is still usable via the label. */
export function clickProxy(el: Element): Element | null {
  if (isVisible(el)) return el;
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    return labelsOf(el).find((label) => isVisible(label)) ?? null;
  }
  return null;
}

export function isDisabled(el: Element): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return true;
  try {
    return el.matches(':disabled');
  } catch {
    return false;
  }
}

export function sensitivity(el: Element, name: string): string | null {
  if (!isFormField(el) && !(el as HTMLElement).isContentEditable) return null;
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  if (type === 'password') return 'password field';
  const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (/\b(cc-[a-z-]+|current-password|new-password|one-time-code)\b/.test(autocomplete)) {
    return `autocomplete=${autocomplete}`;
  }
  const haystack = [
    name,
    el.getAttribute('name'),
    el.id,
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
  ].join(' ');
  const match = haystack.match(SENSITIVE_RE);
  return match ? `looks like "${match[0].toLowerCase()}"` : null;
}

export function controlState(el: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (isDisabled(el)) out.disabled = true;
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    out.checked = el.checked;
  } else if (el.hasAttribute('aria-checked')) {
    out.checked = el.getAttribute('aria-checked') === 'true';
  }
  if (el.hasAttribute('aria-expanded')) out.expanded = el.getAttribute('aria-expanded') === 'true';
  if (el.hasAttribute('aria-selected')) out.selected = el.getAttribute('aria-selected') === 'true';
  if (el instanceof HTMLSelectElement) {
    const option = el.selectedOptions[0];
    if (option) out.value = clip(clean(option.label || option.text), MAX_NAME);
    out.options = el.options.length;
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.required) out.required = true;
    if (!(el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio'))) {
      // Whether the field has content — never the content itself.
      out.filled = el.value.length > 0;
    }
    if (el.readOnly) out.readonly = true;
  }
  return out;
}
