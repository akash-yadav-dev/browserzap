/**
 * Page engine: visibility, interactability, sensitivity and control state.
 */

import { clean, clip } from './dom';
import { isFormField, labelsOf } from './names';
import { PAYMENT_FIELD_SOURCE } from '../types/sensitive';
import { CARD_FORM_FIELD_RE, MAX_NAME, SENSITIVE_RE } from './vocabulary';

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

/** Hosted cross-origin payment/card/auth iframe providers where typing must still require the person (SEC H-2). */
const SENSITIVE_IFRAME_HOST = /(^|\.)(js\.stripe\.com|checkout\.stripe\.com|hooks\.stripe\.com|braintreegateway\.com|paypal\.com|adyen\.com|squareup\.com|checkout\.com|recurly\.com|chargebee\.com|auth0\.com)$/i;

/** The hosts above that only ever serve card forms (not PayPal's or Auth0's sign-in). */
const CARD_FRAME_HOST = /(^|\.)(js\.stripe\.com|checkout\.stripe\.com|braintreegateway\.com|adyen\.com|squareup\.com|checkout\.com|recurly\.com|chargebee\.com)$/i;

const PAYMENT_FIELD_RE = new RegExp(PAYMENT_FIELD_SOURCE, 'i');
/** A field that makes its form a card form: the card's number or its security code. */
const CARD_FIELD_RE = /card[\s_-]?number|\bcv[cv]\b|card[\s_-]?cv[cv]|kartennummer|numéro de (la )?carte|número de (la )?tarjeta|numero (della )?carta|número do cartão|kaartnummer|numer karty|номер карты|kart numarası|卡号|卡號|カード番号|카드 ?번호|कार्ड नंबर/i;

export function sensitivity(el: Element, name: string): string | null {
  if (el instanceof HTMLIFrameElement) {
    const src = el.getAttribute('src') ?? '';
    try {
      if (src && SENSITIVE_IFRAME_HOST.test(new URL(src, location.href).hostname)) return 'hosted payment or login frame';
    } catch { /* ignore invalid src */ }
    const frameHint = [name, el.getAttribute('title'), el.getAttribute('name'), el.getAttribute('aria-label')].join(' ');
    const frameMatch = frameHint.match(SENSITIVE_RE);
    return frameMatch ? `hosted frame looks like "${frameMatch[0].toLowerCase()}"` : null;
  }
  if (!isFormField(el) && !(el as HTMLElement).isContentEditable) return null;
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  const haystack = [
    name,
    el.getAttribute('name'),
    el.id,
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
  ].join(' ');
  if (/\b(cc-[a-z-]+|current-password|new-password|one-time-code)\b/.test(autocomplete)) {
    return `autocomplete=${autocomplete}`;
  }
  const match = haystack.match(SENSITIVE_RE);
  if (type !== 'password' && !match) {
    const words = [name, el.getAttribute('aria-label'), el.getAttribute('placeholder')];
    return words.some((w) => w && CARD_FORM_FIELD_RE.test(w)) && takesCard(cardScope(el)) ? 'card details' : null;
  }
  // A card's security code or a "card PIN" is often a password box: it is named by its payment word, so it stays the
  // person's to type in every mode (bypassTypesInto).
  const payment = haystack.match(PAYMENT_FIELD_RE);
  if (payment) return `looks like "${payment[0].toLowerCase()}"`;
  return type === 'password' ? 'password field' : `looks like "${match![0].toLowerCase()}"`;
}

/** The form `el` belongs to; on a page that builds its checkout without one, the nearest box that stands for it. */
export function cardScope(el: Element): Element | null {
  return (el as HTMLInputElement).form ?? el.closest('form,[role=form],dialog,[role=dialog],fieldset,section');
}

/** A form that takes card details: sending it is a payment, whatever its button says and in whatever language. */
export function takesCard(form: Element | null): boolean {
  if (!form) return false;
  if (form.querySelector('[autocomplete^="cc-"],[autocomplete*=" cc-"]')) return true;
  const named = Array.from(form.querySelectorAll('input')).some((field) => CARD_FIELD_RE.test([
    field.name, field.id, field.placeholder, field.getAttribute('aria-label'), ...Array.from(field.labels ?? [], (label) => label.textContent),
  ].join(' ')));
  if (named) return true;
  return Array.from(form.querySelectorAll('iframe[src]')).some((frame) => {
    try {
      return CARD_FRAME_HOST.test(new URL(frame.getAttribute('src')!, location.href).hostname);
    } catch {
      return false;
    }
  });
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
