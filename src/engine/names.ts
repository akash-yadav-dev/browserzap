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
  if ((isFormField(el) || el instanceof HTMLButtonElement) && el.labels) return Array.from(el.labels);
  return [];
}

const labelText = (el: Element): string => clean(labelsOf(el).map((label) => textOf(label, true)).join(' '));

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
    const fromLabels = labelText(el);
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

  // A dropdown, switch or checkbox built from a <button> has no name in its own words (a dropdown's are its value, and
  // they change), so its <label for> names it. A button that says what it does keeps its own words.
  if (el instanceof HTMLButtonElement) {
    const fromLabels = labelText(el);
    if (fromLabels) return { name: fromLabels, source: 'label' };
  }

  const title = clean(el.getAttribute('title'));
  if (title) return { name: title, source: 'title' };

  const placeholder = clean(el.getAttribute('placeholder'));
  if (placeholder) return { name: placeholder, source: 'placeholder' };

  // An icon-only control with no label (an editor's Bold / Link toolbar): its
  // icon's own <title>, then the hint attributes sites put on such buttons,
  // turned into words. Marked as a hint so the agent knows it is weaker than a label.
  const iconTitle = clean(el.querySelector('svg title')?.textContent);
  if (iconTitle) return { name: iconTitle, source: 'hint' };
  for (const attr of HINT_ATTRS) {
    const hint = words(el.getAttribute(attr));
    if (hint) return { name: hint, source: 'hint' };
  }

  return { name: '', source: 'none' };
}

const HINT_ATTRS = ['data-tooltip', 'data-tip', 'data-action', 'data-testid'];

/** "createLink" / "create-link" / "create_link" → "create link". Codes and ids that are not words are dropped. */
function words(value: string | null): string {
  const text = clean(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.:]+/g, ' ').trim().toLowerCase();
  if (!text || text.length > 40 || !/^[a-z][a-z ]*$/.test(text)) return '';
  return text;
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
