/**
 * Page engine: roles and accessible names.
 */

import { byIdInRoot, clean, textOf } from './dom';
import { INTERACTIVE_ROLES, NAME_FROM_CONTENT } from './vocabulary';

// ─── Roles and names ─────────────────────────────────────────────────────────

export const INPUT_ROLES: Record<string, string> = {
  checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button',
  image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox', file: 'button',
  color: 'button',
};

export function roleOf(el: Element): string {
  const explicit = clean(el.getAttribute('role')).split(' ')[0];
  if (explicit) return explicit.toLowerCase();
  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case 'a':
    case 'area':
      return el.hasAttribute('href') ? 'link' : 'generic';
    case 'button':
    case 'summary':
      return 'button';
    case 'select': {
      const s = el as HTMLSelectElement;
      return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
    }
    case 'textarea':
      return 'textbox';
    case 'input': {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      return INPUT_ROLES[type] ?? 'textbox';
    }
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return 'heading';
    case 'img':
      return 'img';
    default:
      return (el as HTMLElement).isContentEditable ? 'textbox' : 'generic';
  }
}

export function isFormField(el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
}

export function labelsOf(el: Element): HTMLLabelElement[] {
  if (isFormField(el) && el.labels) return Array.from(el.labels);
  return [];
}

export function accessibleName(el: Element): { name: string; source: string } {
  const labelledBy = clean(el.getAttribute('aria-labelledby'));
  if (labelledBy) {
    const text = clean(
      labelledBy
        .split(' ')
        .map((id) => byIdInRoot(el, id))
        .filter((n): n is Element => Boolean(n))
        .map((n) => textOf(n))
        .join(' '),
    );
    if (text) return { name: text, source: 'aria-labelledby' };
  }

  const ariaLabel = clean(el.getAttribute('aria-label'));
  if (ariaLabel) return { name: ariaLabel, source: 'aria-label' };

  if (el instanceof HTMLInputElement) {
    const type = el.type.toLowerCase();
    if (type === 'submit' || type === 'button' || type === 'reset') {
      const fallback = type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '';
      return { name: clean(el.value) || fallback, source: 'value' };
    }
    if (type === 'image') return { name: clean(el.alt) || 'Submit', source: 'alt' };
  }

  if (isFormField(el)) {
    const fromLabels = clean(labelsOf(el).map((label) => textOf(label, true)).join(' '));
    if (fromLabels) return { name: fromLabels, source: 'label' };
  }

  if (el instanceof HTMLImageElement) {
    const alt = clean(el.alt);
    if (alt) return { name: alt, source: 'alt' };
  }

  const role = roleOf(el);
  if (NAME_FROM_CONTENT.has(role) || el.tagName === 'SUMMARY') {
    const text = textOf(el);
    if (text) return { name: text, source: 'content' };
  }

  const title = clean(el.getAttribute('title'));
  if (title) return { name: title, source: 'title' };

  const placeholder = clean(el.getAttribute('placeholder'));
  if (placeholder) return { name: placeholder, source: 'placeholder' };

  return { name: '', source: 'none' };
}

export function isInteractive(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'INPUT') return (el as HTMLInputElement).type.toLowerCase() !== 'hidden';
  if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
  if ((tag === 'A' || tag === 'AREA') && el.hasAttribute('href')) return true;
  const role = clean(el.getAttribute('role')).split(' ')[0].toLowerCase();
  if (role && INTERACTIVE_ROLES.has(role)) return true;
  return (el as HTMLElement).isContentEditable === true && el.getAttribute('contenteditable') !== null;
}
