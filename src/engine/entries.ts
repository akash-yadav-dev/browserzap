/**
 * Page engine: element references, snapshot entries, risk and verification-page detection.
 */

import { widgetIsChallenge } from './challenge-rules';
import { isHelpDisclosure } from './disclosure';
import { isChipRemove } from './chip-rules';
import { consentChoice, looksLikeConsent } from './popup-rules';
import type { Candidate, ChallengeInfo, Risk } from '../types/engine';
import { nearestContainer } from './context';
import { clean, clip, elementsIn, norm, textOf, textStart } from './dom';
import { accessibleName, isFormField, isInteractive, roleOf } from './names';
import { isOverlayNode } from './overlay';
import { state } from './state';
import { cardScope, clickProxy, isVisible, takesCard } from './visibility';
import { CARD_FORM_COMMIT_RE, DESTRUCTIVE_RE, FINANCIAL_RE, HUMAN_RE, MAX_CONTEXT, MAX_NAME, MFA_RE, SIDE_EFFECT_RE, TEXT_ROLES } from './vocabulary';

// ─── References ──────────────────────────────────────────────────────────────

export function fingerprint(role: string, name: string): string {
  return `${role}|${norm(name)}`;
}

export function refFor(el: Element, role: string, name: string, context: string): string {
  let ref = state.ids.get(el);
  if (!ref) {
    ref = `e${state.nextRef++}`;
    state.ids.set(el, ref);
  }
  state.refs.set(ref, { el: new WeakRef(el), fingerprint: fingerprint(role, name), context });
  return ref;
}

/**
 * Drop refs whose element has been garbage-collected. They can only ever
 * answer "unknown ref", which a missing entry also does, and on a long-lived
 * single-page app the map otherwise grows with every snapshot.
 */
export function pruneRefs(): void {
  if (state.refs.size < 2000) return;
  for (const [ref, record] of state.refs) {
    if (!record.el.deref()) state.refs.delete(ref);
  }
}

// ─── Entries ─────────────────────────────────────────────────────────────────

export interface Entry {
  el: Element;
  role: string;
  name: string;
  source: string;
  /** Interactive controls count as visible through a label proxy. */
  proxy: boolean;
  /** Computed on first use: it forces layout, and a match usually needs it for one element. */
  visible?: boolean;
}

export function visibleOf(entry: Entry): boolean {
  entry.visible ??= entry.proxy ? clickProxy(entry.el) !== null : isVisible(entry.el);
  return entry.visible;
}

/**
 * The interactive index as of one value of the change counter (perf wave 1, A12 / audit F8): a target wait polls the
 * page every 50–250 ms, and on a large page each poll walked the whole DOM and named every control again although
 * nothing had changed. Reused only while the counter is unchanged and the page has no open shadow root (changes
 * inside one are not seen by the document's observer). Visibility is never cached: it follows layout, not the DOM.
 */
let indexCache: { docId: string; mutations: number; items: Array<Pick<Entry, 'el' | 'role' | 'name' | 'source'>> } | null = null;

/**
 * True when the index is cached for the current change count: the page has no shadow root, so every change to it
 * moves the counter (the change report's "nothing changed" shortcut relies on that).
 */
export function indexCached(): boolean {
  return indexCache !== null && indexCache.docId === state.docId && indexCache.mutations === state.mutations;
}

/**
 * How many controls the last full walk of this document found. Kept when the index cache is invalidated, so a caller
 * that only wants a cheap "is this page large?" answer need not walk again (R2-06). Null before the first walk.
 */
let lastIndexSize: { docId: string; size: number } | null = null;

/** The control count of this document's last walk, or null when it has not been walked yet. */
export function lastIndexSizeNow(): number | null {
  return lastIndexSize && lastIndexSize.docId === state.docId ? lastIndexSize.size : null;
}

/** Forget the index: the page was not watched for a while, so the change counter says nothing about it. */
export function invalidateIndex(): void {
  indexCache = null;
}

export function collectInteractive(): Entry[] {
  if (indexCache && indexCache.docId === state.docId && indexCache.mutations === state.mutations) {
    // A button-like input named by its `value` can be renamed by a script (`input.value = …`) without any DOM
    // mutation: that one name is read again; every other name source changes the DOM when it changes (R1-15).
    return indexCache.items.map((item) => item.source === 'value' ? { ...item, ...nameNow(item.el), proxy: true } : { ...item, proxy: true });
  }
  const mutations = state.mutations;
  const entries: Entry[] = [];
  let shadow = false;
  for (const el of elementsIn(document)) {
    if (el.shadowRoot) shadow = true;
    if (!isInteractive(el)) continue;
    const { name, source } = accessibleName(el);
    entries.push({ el, role: roleOf(el), name: clip(name, 200), source, proxy: true });
  }
  lastIndexSize = { docId: state.docId, size: entries.length };
  indexCache = shadow ? null : {
    docId: state.docId,
    mutations,
    items: entries.map(({ el, role, name, source }) => ({ el, role, name, source })),
  };
  return entries;
}

function nameNow(el: Element): { name: string; source: string } {
  const { name, source } = accessibleName(el);
  return { name: clip(name, 200), source };
}

/** Elements with a non-interactive role (heading, img, dialog, status…), for postconditions. */
export function collectByRole(role: string): Entry[] {
  const entries: Entry[] = [];
  for (const el of elementsIn(document)) {
    // Our own overlays announce themselves with a role (the hand-off prompt is an alertdialog, the note a status): they
    // are not part of the page an agent targets or waits on (BUG-H3).
    if (isOverlayNode(el)) continue;
    if (roleOf(el) !== role) continue;
    const { name, source } = accessibleName(el);
    entries.push({ el, role, name: clip(name, 200), source, proxy: false });
  }
  return entries;
}

export function describe(entry: Entry): Candidate {
  const context = nearestContainer(entry.el);
  return {
    ref: refFor(entry.el, entry.role, entry.name, context),
    role: entry.role,
    name: clip(entry.name, MAX_NAME),
    context: context ? clip(context, MAX_CONTEXT) : undefined,
    visible: visibleOf(entry),
  };
}

// ─── Risk ────────────────────────────────────────────────────────────────────

/** A field named "method" masks form.method. Use the browser's own getter. */
export function posts(form: HTMLFormElement): boolean {
  return Reflect.get(HTMLFormElement.prototype, 'method', form) === 'post';
}

export function riskOf(el: Element, role: string, name: string): Risk {
  if (isFormField(el) && TEXT_ROLES.has(role)) return 'reversible';
  // Text inside an editor: a click only puts the caret there. Its words ("I post
  // what I'm building", "Delete the old intro") are the person's own writing,
  // not an action (0.8.5, found writing a Medium story).
  if ((el as HTMLElement).isContentEditable) return 'reversible';
  // Choosing a tab, option or radio only selects it: its label's words ("Approve", "Delete") name a choice, not
  // an action. Buttons, links, checkboxes and switches keep the word rules (docs/DECISIONS.md D-0.8-3).
  if (isSelectionControl(el, role)) return 'reversible';
  // A cookie or consent banner: Accept gives the site the person's consent, in any language, so it asks; Reject
  // and "only necessary" share the least, so they go ahead (backlog E-9 follow-up).
  const consent = consentChoice(name);
  if (consent && insideConsentBanner(el)) return consent === 'accept' ? 'external_side_effect' : 'reversible';
  // The "×" on a chip in a form being filled ("Remove Tool"): editing the form, not deleting anything (E-8).
  const destructive = DESTRUCTIVE_RE.test(name);
  if (destructive && chipRemove(el, name)) return 'reversible';
  // Money first: a payment always asks, so words that also read as a delete never make it anything less.
  const financial = FINANCIAL_RE.test(name);
  const isSubmit =
    (el instanceof HTMLButtonElement && el.type === 'submit' && el.form !== null) ||
    (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'image') && el.form !== null);
  // A script-driven "Continue" beside the card fields sends the payment on as surely as the form's own submit button.
  const sideEffect = SIDE_EFFECT_RE.test(name);
  const commits = isSubmit || ((role === 'button' || role === 'link') && (sideEffect || CARD_FORM_COMMIT_RE.test(name)));
  const wordRisk = financial ? 'financial' : destructive ? 'destructive'
    : sideEffect ? 'external_side_effect' : null;
  const disclosure = wordRisk && !isSubmit && isHelpDisclosure(el, role, name);
  if (financial && !disclosure) return 'financial';
  if ((commits || disclosure) && takesCard(cardScope(el))) return 'financial';
  if (disclosure) return 'reversible';
  if (wordRisk) return wordRisk;

  if (isSubmit) {
    const button = el as HTMLButtonElement | HTMLInputElement;
    // A submitter can opt into POST even when its owner defaults to GET.
    return button.formMethod === 'post' || posts(button.form!) ? 'external_side_effect' : 'reversible';
  }
  return 'reversible';
}

const FIELD_SELECTOR = 'input:not([type=hidden]):not([type=button]):not([type=submit]),textarea,select,[contenteditable="true"],[role=combobox],[role=textbox]';

function chipRemove(el: Element, name: string): boolean {
  const submit = (el instanceof HTMLButtonElement && el.type === 'submit' && el.form !== null) ||
    (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'image'));
  return isChipRemove(name, submit, el, chipTextLength, nearField);
}

function chipTextLength(node: Element): number {
  return clean(textOf(node)).length;
}

function nearField(chip: Element): boolean {
  for (let node = chip.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
    if (node.querySelector(FIELD_SELECTOR)) return true;
  }
  return false;
}

/** True when a block within a few levels above `el` talks about cookies or consent. */
function insideConsentBanner(el: Element): boolean {
  let node: Element | null = el;
  for (let depth = 0; node && depth < 12; depth += 1, node = node.parentElement) {
    if (looksLikeConsent(textStart(node, 2000))) return true;
  }
  return false;
}

// Pure choices only. Checkboxes and switches keep the word rules: "I accept the terms", "Share my data" are consents.
const SELECTION_ROLES = new Set(['tab', 'radio', 'option', 'menuitemradio']);

/** A control whose click only selects one choice of several: its own role, or a <label> for a radio. */
function isSelectionControl(el: Element, role: string): boolean {
  if (SELECTION_ROLES.has(role)) return true;
  if (el instanceof HTMLLabelElement) {
    const control = el.control;
    return control instanceof HTMLInputElement && control.type === 'radio';
  }
  return false;
}

// ─── Verification pages ──────────────────────────────────────────────────────

export function detectChallenge(): ChallengeInfo | null {
  const widgets = Array.from(document.querySelectorAll(
    'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],' +
      'iframe[title*="captcha" i],.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-form,[data-sitekey]',
  ));
  // Only a widget the person can see and use: background (invisible) widgets are common on working pages (E-7).
  const widget = widgets.find((el) => {
    const rect = el.getBoundingClientRect();
    return widgetIsChallenge({
      visible: isVisible(el),
      width: rect.width,
      height: rect.height,
      src: el instanceof HTMLIFrameElement ? el.src : '',
      challengeForm: el.id === 'challenge-form',
    });
  });
  if (widget) return { kind: 'captcha', evidence: 'a CAPTCHA widget is present' };

  const headings = Array.from(document.querySelectorAll('h1,h2,h3,legend,[role=heading]'))
    .filter((h) => isVisible(h))
    .map((h) => textOf(h))
    .join(' | ');
  const human = `${document.title} | ${headings}`.match(HUMAN_RE);
  if (human) return { kind: 'captcha', evidence: `page asks: "${human[0]}"` };

  if (Array.from(document.querySelectorAll('input[autocomplete="one-time-code"]')).some((el) => isVisible(el))) {
    return { kind: 'mfa', evidence: 'a one-time-code field is present' };
  }
  const mfa = headings.match(MFA_RE);
  if (mfa) return { kind: 'mfa', evidence: `page asks: "${mfa[0]}"` };
  return null;
}
