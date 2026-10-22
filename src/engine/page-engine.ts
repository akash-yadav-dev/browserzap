/**
 * BrowserZap page engine.
 *
 * Injected on demand into the top frame's *isolated world* with
 * chrome.scripting.executeScript. Page scripts cannot see it, call it or
 * tamper with its state, and it never evaluates strings: every operation is a
 * fixed function over JSON arguments. This replaces upstream's string-built
 * Runtime.evaluate selectors and its always-on content script.
 *
 * What lives here (docs/ADR/ADR-003-element-references-and-target-matching.md):
 *   - the bounded semantic snapshot (role, accessible name, state, context)
 *   - element references that survive attribute churn but go stale when the
 *     element is replaced or its role/name changes
 *   - deterministic target matching that refuses to guess: zero matches is
 *     TARGET_NOT_FOUND, more than one is TARGET_AMBIGUOUS, never "the first"
 *   - risk classification, sensitive-field detection and verification-page
 *     detection, which the service worker turns into policy
 *
 * Nothing in this file returns the value of a text field. Fill verification
 * compares locally and reports a boolean.
 */

import type {
  Candidate,
  ChallengeInfo,
  EngineFailure,
  ErrorCode,
  ResolvedTarget,
  Risk,
  SnapshotElement,
  Target,
} from '../types/engine';

type Root = Document | ShadowRoot;

interface EngineState {
  docId: string;
  snapshotId: number;
  nextRef: number;
  refs: Map<string, { el: WeakRef<Element>; fingerprint: string; context: string }>;
  ids: WeakMap<Element, string>;
  mutations: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __browserzapEngine: { version: number; run: (op: string, args: Record<string, unknown>) => unknown } | undefined;
}

const ENGINE_VERSION = 5;

// ─── Limits ──────────────────────────────────────────────────────────────────

const MAX_NAME = 100;
const MAX_CONTEXT = 60;
const DEFAULT_MAX_ELEMENTS = 150;
const HARD_MAX_ELEMENTS = 400;
const DEFAULT_TEXT_CHARS = 4000;
const HARD_TEXT_CHARS = 20000;
const MAX_HEADINGS = 40;
const MAX_CANDIDATES = 8;
/** On ambiguity the agent must be able to pick: 41 identical cards need more than 8. */
const MAX_AMBIGUOUS_CANDIDATES = 50;
const SNAPSHOT_BUDGET_BYTES = 96 * 1024;

// ─── Vocabulary ──────────────────────────────────────────────────────────────

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider',
  'spinbutton', 'treeitem', 'gridcell',
]);

const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'treeitem', 'heading', 'gridcell', 'cell',
]);

const TEXT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);

const CONTAINER_SELECTOR =
  'section,article,aside,nav,main,form,fieldset,dialog,header,footer,li,table,tr,' +
  '[role=region],[role=group],[role=dialog],[role=alertdialog],[role=form],[role=tabpanel],' +
  '[role=navigation],[role=complementary],[role=listitem],[role=row]';

const DESTRUCTIVE_RE =
  /\b(delete|remove|erase|destroy|discard|deactivate|terminate|revoke|unsubscribe|close (my )?account|cancel (my |the )?(subscription|order|plan|membership))\b/i;
const FINANCIAL_RE =
  /\b(pay|payment|purchase|buy|checkout|check out|place (the |my )?order|submit order|order now|complete (the )?order|donate|transfer|send money|subscribe|upgrade)\b/i;
const SIDE_EFFECT_RE =
  /\b(submit|send|post|publish|share|tweet|reply|comment|confirm|apply|book|reserve|sign up|invite|save changes|approve|accept|merge|deploy)\b/i;

const SENSITIVE_RE =
  /pass(word|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one[-\s]?time|security code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|card ?number|credit ?card|social security|\bssn\b|\biban\b|routing number|account number|tax id|passport/i;

const HUMAN_RE =
  /\b(verify (that )?you('re| are) (a )?human|are you a robot|i'?m not a robot|human verification|security check|captcha|checking your browser)\b/i;
const MFA_RE =
  /\b(two[- ]factor|2fa|multi[- ]factor|verification code|one[- ]time (pass)?code|authenticator app|enter the code)\b/i;

// ─── Engine state ────────────────────────────────────────────────────────────

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const state: EngineState = {
  docId: randomId(),
  snapshotId: 0,
  nextRef: 1,
  refs: new Map(),
  ids: new WeakMap(),
  mutations: 0,
};

// Counts DOM changes so the service worker can tell "the click did something"
// from "nothing happened" without screenshots. `state.mutations` counts every
// change. `changesSince(n)` counts only nodes that are not changing on their
// own: a ticker, a carousel, a clock or an animated spinner changes in burst
// after burst, and once a node has had three bursts within three seconds its
// changes are not "the page reacted" (docs/AUDIT.md AU-10). Nor are changes to
// a node that was already changing in the moments before the action. Both are
// checked when asked, so a node that has only just started ticking counts too.
// Limit: this needs the page watched for about ALREADY_ACTIVE_MS before the
// action; right after the engine is injected, a ticker's first change cannot
// be told from an effect.
const BURST_GAP_MS = 50;
const CHURN_BURSTS = 3;
const CHURN_WINDOW_MS = 3000;
const CHANGE_LOG_MAX = 2000;
/** A node that changed this soon before the action was already busy on its own. */
const ALREADY_ACTIVE_MS = 1500;
interface NodeActivity { last: number; bursts: number[] }
const activity = new WeakMap<Node, NodeActivity>();
const changeLog: Array<{ seq: number; at: number; node: WeakRef<Node> }> = [];

function churning(node: Node, now: number): boolean {
  const a = activity.get(node);
  return Boolean(a && a.bursts.length >= CHURN_BURSTS && now - a.bursts[0] < CHURN_WINDOW_MS && now - a.last < CHURN_WINDOW_MS);
}

new MutationObserver((records) => {
  const now = performance.now();
  for (const record of records) {
    state.mutations += 1;
    let a = activity.get(record.target);
    if (!a) {
      a = { last: -Infinity, bursts: [] };
      activity.set(record.target, a);
    }
    if (now - a.last > BURST_GAP_MS) {
      a.bursts.push(now);
      if (a.bursts.length > CHURN_BURSTS) a.bursts.shift();
    }
    a.last = now;
    changeLog.push({ seq: state.mutations, at: now, node: new WeakRef(record.target) });
    if (changeLog.length > CHANGE_LOG_MAX) changeLog.shift();
  }
}).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

/**
 * Changes after change number `since`, not counting nodes that keep changing
 * on their own: how many distinct nodes changed, and how long ago the latest
 * of those changes was (ms; null when there was none).
 */
function changesSince(since: number): { count: number; quietMs: number | null } {
  if (since >= state.mutations) return { count: 0, quietMs: null };
  const now = performance.now();
  // The log no longer reaches back that far: far too much happened to call it "no change".
  if (changeLog.length && changeLog[0].seq > since + 1) return { count: CHANGE_LOG_MAX, quietMs: 0 };
  // When the action happened: the time of change number `since` (or now, if
  // nothing had changed since the engine started watching).
  let actionAt = now;
  const before = new Set<Node>();
  for (let i = changeLog.length - 1; i >= 0; i--) {
    const entry = changeLog[i];
    if (entry.seq > since) continue;
    if (actionAt === now) actionAt = entry.at;
    if (entry.at < actionAt - ALREADY_ACTIVE_MS) break;
    const node = entry.node.deref();
    if (node) before.add(node);
  }
  const seen = new Set<Node>();
  let latest: number | null = null;
  let count = 0;
  for (let i = changeLog.length - 1; i >= 0 && changeLog[i].seq > since; i--) {
    const node = changeLog[i].node.deref();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (before.has(node) || churning(node, now)) continue;
    count++;
    const last = activity.get(node)?.last ?? now;
    if (latest === null || last > latest) latest = last;
  }
  return { count, quietMs: latest === null ? null : Math.round(now - latest) };
}

// ─── Text helpers ────────────────────────────────────────────────────────────

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function norm(text: string | null | undefined): string {
  return clean(text).toLowerCase();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Text of a subtree, including image alt text, skipping script/style. */
function textOf(node: Node, skipControls = false): string {
  const parts: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      parts.push(n.textContent ?? '');
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') return;
    if (skipControls && (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON')) return;
    if (tag === 'IMG') {
      parts.push(` ${el.getAttribute('alt') ?? ''} `);
      return;
    }
    for (const child of Array.from(el.childNodes)) walk(child);
  };
  walk(node);
  return clean(parts.join(''));
}

// ─── DOM traversal (open shadow roots included) ──────────────────────────────

function* elementsIn(root: Root): Generator<Element> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    const el = node as Element;
    yield el;
    if (el.shadowRoot) yield* elementsIn(el.shadowRoot);
    node = walker.nextNode();
  }
}

function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function composedContains(ancestor: Element, node: Element | null): boolean {
  let current: Element | null = node;
  while (current) {
    if (current === ancestor) return true;
    current = parentOf(current);
  }
  return false;
}

function byIdInRoot(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Root;
  try {
    return root.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id);
  } catch {
    return null;
  }
}

// ─── Roles and names ─────────────────────────────────────────────────────────

const INPUT_ROLES: Record<string, string> = {
  checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button',
  image: 'button', range: 'slider', number: 'spinbutton', search: 'searchbox', file: 'button',
  color: 'button',
};

function roleOf(el: Element): string {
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

function isFormField(el: Element): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
}

function labelsOf(el: Element): HTMLLabelElement[] {
  if (isFormField(el) && el.labels) return Array.from(el.labels);
  return [];
}

function accessibleName(el: Element): { name: string; source: string } {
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

function isInteractive(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'INPUT') return (el as HTMLInputElement).type.toLowerCase() !== 'hidden';
  if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
  if ((tag === 'A' || tag === 'AREA') && el.hasAttribute('href')) return true;
  const role = clean(el.getAttribute('role')).split(' ')[0].toLowerCase();
  if (role && INTERACTIVE_ROLES.has(role)) return true;
  return (el as HTMLElement).isContentEditable === true && el.getAttribute('contenteditable') !== null;
}

// ─── Visibility and state ────────────────────────────────────────────────────

function isVisible(el: Element): boolean {
  const html = el as HTMLElement;
  if (typeof html.checkVisibility === 'function' &&
      !html.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return !el.closest('[inert],[aria-hidden="true"]');
}

/** A visually hidden checkbox/radio styled through its label is still usable via the label. */
function clickProxy(el: Element): Element | null {
  if (isVisible(el)) return el;
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    return labelsOf(el).find((label) => isVisible(label)) ?? null;
  }
  return null;
}

function isDisabled(el: Element): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return true;
  try {
    return el.matches(':disabled');
  } catch {
    return false;
  }
}

function sensitivity(el: Element, name: string): string | null {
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

/**
 * Container labels memoised for one engine call. Siblings share ancestors, so
 * without this a `within` match or a snapshot recomputed the same labels once
 * per control: a scoped click on a 3 000-control page took ~6.7 s.
 */
let labelMemo = new Map<Element, string>();

function containerLabel(el: Element): string {
  const cached = labelMemo.get(el);
  if (cached !== undefined) return cached;
  const label = computeContainerLabel(el);
  labelMemo.set(el, label);
  return label;
}

function computeContainerLabel(el: Element): string {
  const labelledBy = clean(el.getAttribute('aria-labelledby'));
  if (labelledBy) {
    const text = clean(labelledBy.split(' ').map((id) => byIdInRoot(el, id)).filter(Boolean).map((n) => textOf(n!)).join(' '));
    if (text) return text;
  }
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;
  if (!el.matches(CONTAINER_SELECTOR)) {
    // Div-only cards: one of several same-tag, same-class siblings that holds
    // a control. Named by its first text, like a person reads the card.
    return isRepeatedItem(el) ? itemLabel(el) : '';
  }
  const heading = el.querySelector(
    ':scope > :is(h1,h2,h3,h4,h5,h6,legend,caption), :scope > header :is(h1,h2,h3,h4,h5,h6)',
  );
  if (heading) return textOf(heading);
  // Table rows and list items rarely have headings; without a label every
  // "Edit" in a 300-row table shares one context and none can be named.
  if (el.matches(ROW_SELECTOR)) return rowLabel(el);
  if (el.matches(ITEM_SELECTOR)) return itemLabel(el);
  return '';
}

const ROW_SELECTOR = 'tr,[role=row]';
const ITEM_SELECTOR = 'li,[role=listitem],article';
const INTERACTIVE_DESCENDANT =
  'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],' +
  '[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true]';
const MAX_ITEM_SCAN = 60;

/** A row is named by its row header, else its first cell with text and no controls. */
function rowLabel(row: Element): string {
  const cells = Array.from(row.children).filter((c) => c.matches('th,td,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]'));
  const usable = cells.filter((c) => !c.querySelector(INTERACTIVE_DESCENDANT) && textOf(c));
  const header = usable.find((c) => c.matches('th,[role=rowheader]'));
  return header ? textOf(header) : usable[0] ? textOf(usable[0]) : '';
}

/**
 * An item is named by its first visible text that is not, and does not hold,
 * a control — e.g. a card's title. <label> text is skipped: it already names
 * its field.
 */
function itemLabel(item: Element): string {
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_ELEMENT);
  let scanned = 0;
  for (let node = walker.nextNode(); node && scanned < MAX_ITEM_SCAN; node = walker.nextNode(), scanned++) {
    const el = node as Element;
    if (el.matches('label,script,style,template') || isInteractive(el) || el.querySelector(INTERACTIVE_DESCENDANT)) continue;
    const own = Array.from(el.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && clean(c.textContent));
    if (own && isVisible(el)) return clip(textOf(el), MAX_CONTEXT);
  }
  return '';
}

/** Sibling signatures per parent, memoised with the labels for one engine call. */
let siblingMemo = new Map<Element, Map<string, number>>();

function isRepeatedItem(el: Element): boolean {
  const parent = el.parentElement;
  if (!parent || !el.className || typeof el.className !== 'string') return false;
  let counts = siblingMemo.get(parent);
  if (!counts) {
    counts = new Map();
    for (const child of Array.from(parent.children)) {
      if (typeof child.className !== 'string' || !child.className) continue;
      const sig = `${child.tagName}.${child.className}`;
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
    }
    siblingMemo.set(parent, counts);
  }
  return (counts.get(`${el.tagName}.${el.className}`) ?? 0) >= 2 && el.querySelector(INTERACTIVE_DESCENDANT) !== null;
}

/** Labelled ancestors, nearest first. Used for `within` scoping. */
function containerChain(el: Element): string[] {
  const chain: string[] = [];
  let current = parentOf(el);
  while (current && current !== document.documentElement) {
    const label = containerLabel(current);
    if (label) chain.push(label);
    current = parentOf(current);
  }
  return chain;
}

/** The nearest labelled ancestor only — all that snapshots and refs record. */
function nearestContainer(el: Element): string {
  let current = parentOf(el);
  while (current && current !== document.documentElement) {
    const label = containerLabel(current);
    if (label) return label;
    current = parentOf(current);
  }
  return '';
}

function controlState(el: Element): Record<string, unknown> {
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

// ─── References ──────────────────────────────────────────────────────────────

function fingerprint(role: string, name: string): string {
  return `${role}|${norm(name)}`;
}

function refFor(el: Element, role: string, name: string, context: string): string {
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
function pruneRefs(): void {
  if (state.refs.size < 2000) return;
  for (const [ref, record] of state.refs) {
    if (!record.el.deref()) state.refs.delete(ref);
  }
}

// ─── Entries ─────────────────────────────────────────────────────────────────

interface Entry {
  el: Element;
  role: string;
  name: string;
  source: string;
  /** Interactive controls count as visible through a label proxy. */
  proxy: boolean;
  /** Computed on first use: it forces layout, and a match usually needs it for one element. */
  visible?: boolean;
}

function visibleOf(entry: Entry): boolean {
  entry.visible ??= entry.proxy ? clickProxy(entry.el) !== null : isVisible(entry.el);
  return entry.visible;
}

function collectInteractive(): Entry[] {
  const entries: Entry[] = [];
  for (const el of elementsIn(document)) {
    if (!isInteractive(el)) continue;
    const { name, source } = accessibleName(el);
    entries.push({ el, role: roleOf(el), name: clip(name, 200), source, proxy: true });
  }
  return entries;
}

/** Elements with a non-interactive role (heading, img, dialog, status…), for postconditions. */
function collectByRole(role: string): Entry[] {
  const entries: Entry[] = [];
  for (const el of elementsIn(document)) {
    if (roleOf(el) !== role) continue;
    const { name, source } = accessibleName(el);
    entries.push({ el, role, name: clip(name, 200), source, proxy: false });
  }
  return entries;
}

function describe(entry: Entry): Candidate {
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

function riskOf(el: Element, role: string, name: string): Risk {
  if (isFormField(el) && TEXT_ROLES.has(role)) return 'reversible';
  if (DESTRUCTIVE_RE.test(name)) return 'destructive';
  if (FINANCIAL_RE.test(name)) return 'financial';
  if (SIDE_EFFECT_RE.test(name)) return 'external_side_effect';

  const isSubmit =
    (el instanceof HTMLButtonElement && el.type === 'submit' && el.form !== null) ||
    (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'image') && el.form !== null);
  if (isSubmit) {
    const form = (el as HTMLButtonElement | HTMLInputElement).form!;
    return form.method.toLowerCase() === 'post' ? 'external_side_effect' : 'reversible';
  }
  return 'reversible';
}

// ─── Verification pages ──────────────────────────────────────────────────────

function detectChallenge(): ChallengeInfo | null {
  const widget = document.querySelector(
    'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],' +
      'iframe[title*="captcha" i],.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-form,[data-sitekey]',
  );
  if (widget) return { kind: 'captcha', evidence: 'a CAPTCHA widget is present' };

  const headings = Array.from(document.querySelectorAll('h1,h2,h3,legend,[role=heading]'))
    .filter((h) => isVisible(h))
    .map((h) => textOf(h))
    .join(' | ');
  const human = `${document.title} | ${headings}`.match(HUMAN_RE);
  if (human) return { kind: 'captcha', evidence: `page asks: "${human[0]}"` };

  if (document.querySelector('input[autocomplete="one-time-code"]')) {
    return { kind: 'mfa', evidence: 'a one-time-code field is present' };
  }
  const mfa = headings.match(MFA_RE);
  if (mfa) return { kind: 'mfa', evidence: `page asks: "${mfa[0]}"` };
  return null;
}

// ─── Matching ────────────────────────────────────────────────────────────────

function fail(code: ErrorCode, message: string, extra: Partial<EngineFailure> = {}): EngineFailure {
  return { ok: false, code, message, ...extra };
}

/** The topmost open modal dialog (native `<dialog>` shown modally, or visible `aria-modal`), if any. */
function openModal(): Element | null {
  const native = Array.from(document.querySelectorAll('dialog[open]')).filter((d) => d.matches(':modal'));
  if (native.length) return native[native.length - 1];
  const aria = Array.from(document.querySelectorAll('[aria-modal="true"]'))
    .filter((d) => d.matches('dialog,[role=dialog],[role=alertdialog]') && isVisible(d));
  return aria.length ? aria[aria.length - 1] : null;
}

function insideModal(entries: Entry[]): Entry[] {
  const modal = openModal();
  return modal ? entries.filter((e) => composedContains(modal, e.el)) : entries;
}

function withinMatches(entries: Entry[], within: string): Entry[] {
  const wanted = norm(within);
  // Nearest labelled container first: "Save within Avatar settings" must not
  // also match the Save buttons nested inside Avatar settings' children.
  const nearest = entries.filter((e) => norm(nearestContainer(e.el)) === wanted);
  if (nearest.length) return nearest;
  return entries.filter((e) => containerChain(e.el).some((label) => norm(label) === wanted));
}

function resolveRef(ref: string): Entry | EngineFailure {
  const record = state.refs.get(ref);
  const el = record?.el.deref();
  if (!record || !el) {
    return fail('STALE_SNAPSHOT', `Reference ${ref} is unknown on this page. Run page_inspect again.`);
  }
  if (!el.isConnected) {
    return fail('STALE_SNAPSHOT', `The element behind ${ref} was removed from the page. Run page_inspect again.`, {
      staleFingerprint: record.fingerprint,
      staleContext: record.context,
    });
  }
  const { name, source } = accessibleName(el);
  const role = roleOf(el);
  if (fingerprint(role, name) !== record.fingerprint) {
    return fail('STALE_SNAPSHOT', `The element behind ${ref} changed (now ${role} "${clip(name, 40)}"). Run page_inspect again.`, {
      staleFingerprint: record.fingerprint,
      staleContext: record.context,
    });
  }
  return { el, role, name, source, proxy: true };
}

/**
 * Deterministic matching. Order (ADR-003): explicit ref → role + exact name →
 * associated label → exact link URL → exact visible text → placeholder.
 * Each tier stops the search: a tier with 2+ matches is ambiguous, it does not
 * fall through to a weaker tier that happens to be unique.
 */
function match(target: Target): Entry | EngineFailure {
  if (target.ref) return resolveRef(target.ref);

  const role = target.role?.toLowerCase();
  const interactivePool = !(role && !INTERACTIVE_ROLES.has(role) && role !== 'generic');
  let pool = interactivePool ? collectInteractive() : collectByRole(role!);
  if (role) pool = pool.filter((e) => e.role === role);
  // While a modal dialog is open, a person can only reach what is inside it.
  // A background "Confirm" is not a candidate for "Confirm".
  if (interactivePool) pool = insideModal(pool);
  if (target.within) pool = withinMatches(pool, target.within);

  const tiers: Array<{ label: string; pick: (e: Entry) => boolean }> = [];
  const wantedName = target.name ?? target.label ?? target.text;
  if (target.label) {
    const label = norm(target.label);
    tiers.push({ label: 'label', pick: (e) => isFormField(e.el) && e.source !== 'placeholder' && norm(e.name) === label });
  }
  if (target.href) {
    const href = target.href;
    tiers.push({
      label: 'href',
      pick: (e) => {
        if (!(e.el instanceof HTMLAnchorElement)) return false;
        const raw = e.el.getAttribute('href') ?? '';
        return raw === href || e.el.href === href || e.el.pathname === href;
      },
    });
  }
  if (target.name || target.text) {
    const name = norm(target.name ?? target.text);
    tiers.push({ label: 'name', pick: (e) => e.source !== 'placeholder' && norm(e.name) === name });
  }
  if (target.text) {
    const text = norm(target.text);
    tiers.push({ label: 'text', pick: (e) => norm(textOf(e.el)) === text });
    tiers.push({ label: 'placeholder', pick: (e) => norm(e.el.getAttribute('placeholder')) === text });
  }
  if (!tiers.length && target.role) tiers.push({ label: 'role', pick: () => true });
  if (!tiers.length) {
    return fail('INVALID_ARGUMENT', 'A target needs one of: ref, name, label, text, href (optionally with role and within).');
  }

  for (const tier of tiers) {
    const hits = pool.filter(tier.pick);
    if (!hits.length) continue;
    const visible = hits.filter(visibleOf);
    const chosen = visible.length ? visible : hits;
    if (chosen.length === 1) return chosen[0];
    return fail(
      'TARGET_AMBIGUOUS',
      `${chosen.length} elements match ${describeTarget(target)} by ${tier.label}. Nothing was done. ` +
        (chosen.length > MAX_AMBIGUOUS_CANDIDATES ? `The first ${MAX_AMBIGUOUS_CANDIDATES} are listed. ` : '') +
        'Use a ref from the candidates, or add role/within (a candidate\'s context) to narrow it.',
      { candidates: chosen.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(describe) },
    );
  }

  // Not found: offer near misses as evidence, never act on them.
  const needle = norm(wantedName ?? target.href ?? '');
  const near = needle
    ? pool.filter((e) => norm(e.name).includes(needle) && visibleOf(e)).slice(0, MAX_CANDIDATES).map(describe)
    : [];
  return fail('TARGET_NOT_FOUND', `No element matches ${describeTarget(target)}.`, near.length ? { candidates: near } : {});
}

function describeTarget(target: Target): string {
  const parts: string[] = [];
  if (target.role) parts.push(`role=${target.role}`);
  if (target.name) parts.push(`name="${target.name}"`);
  if (target.label) parts.push(`label="${target.label}"`);
  if (target.text) parts.push(`text="${target.text}"`);
  if (target.href) parts.push(`href="${target.href}"`);
  if (target.within) parts.push(`within="${target.within}"`);
  return parts.join(' ') || '(empty target)';
}

// ─── Operations ──────────────────────────────────────────────────────────────

function snapshot(args: Record<string, unknown>) {
  const maxElements = Math.min(Number(args.maxElements) || DEFAULT_MAX_ELEMENTS, HARD_MAX_ELEMENTS);
  const includeText = args.includeText !== false;
  const maxText = Math.min(Number(args.maxTextChars) || DEFAULT_TEXT_CHARS, HARD_TEXT_CHARS);

  state.snapshotId += 1;
  const all = collectInteractive();
  const pageVisible = all.filter(visibleOf);
  // Only what the user can reach: inside an open modal, and inside `within`.
  // On a page with hundreds of look-alike controls this keeps the snapshot
  // small and puts the dialog's own buttons first instead of past the cap.
  const modal = openModal();
  let visible = modal ? pageVisible.filter((e) => composedContains(modal, e.el)) : pageVisible;
  const within = typeof args.within === 'string' && args.within ? args.within : null;
  if (within) visible = withinMatches(visible, within);
  pruneRefs();

  const elements: SnapshotElement[] = [];
  let bytes = 0;
  let truncated = false;
  for (const entry of visible) {
    if (elements.length >= maxElements) {
      truncated = true;
      break;
    }
    const context = nearestContainer(entry.el);
    const item: SnapshotElement = {
      ref: refFor(entry.el, entry.role, entry.name, context),
      role: entry.role,
      name: clip(entry.name, MAX_NAME),
      ...controlState(entry.el),
    };
    if (entry.source === 'placeholder' || entry.source === 'none') item.nameSource = entry.source;
    if (context) item.context = clip(context, MAX_CONTEXT);
    if (entry.el instanceof HTMLAnchorElement && entry.el.href) item.href = clip(entry.el.href, 200);
    const sensitive = sensitivity(entry.el, entry.name);
    if (sensitive) item.sensitive = true;
    const rect = entry.el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) item.offscreen = true;
    bytes += JSON.stringify(item).length;
    if (bytes > SNAPSHOT_BUDGET_BYTES) {
      truncated = true;
      break;
    }
    elements.push(item);
  }

  const wantedScope = within ? norm(within) : null;
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
    .filter((h) => isVisible(h))
    // A scoped snapshot keeps only the headings of that scope.
    .filter((h) => !wantedScope || norm(textOf(h)) === wantedScope || containerChain(h).some((l) => norm(l) === wantedScope))
    .slice(0, MAX_HEADINGS)
    .map((h) => ({ level: Number(h.tagName[1]), text: clip(textOf(h), MAX_NAME) }));

  const frames = Array.from(document.querySelectorAll('iframe,frame'));
  const crossOriginFrames = frames.filter((f) => {
    try {
      return !(f as HTMLIFrameElement).contentDocument;
    } catch {
      return true;
    }
  }).length;

  let text: string | undefined;
  let textTruncated = false;
  if (includeText) {
    const full = clean(document.body?.innerText ?? '');
    textTruncated = full.length > maxText;
    text = full.slice(0, maxText);
  }

  return {
    ok: true,
    snapshotId: `s${state.snapshotId}`,
    docId: state.docId,
    url: location.href,
    title: clip(document.title, 200),
    elements,
    headings,
    text,
    challenge: detectChallenge(),
    counts: {
      interactive: all.length,
      visible: pageVisible.length,
      returned: elements.length,
      hidden: all.length - pageVisible.length,
      ...(modal || within ? { inScope: visible.length } : {}),
    },
    modal: modal ? { name: clip(accessibleName(modal).name || containerLabel(modal), MAX_NAME), outside: pageVisible.length - (modal ? pageVisible.filter((e) => composedContains(modal, e.el)).length : 0) } : null,
    within,
    limits: {
      truncated,
      textTruncated,
      frames: frames.length,
      crossOriginFrames,
      note: [
        modal ? 'A modal dialog is open: only its controls are listed and can be targeted. Close it to reach the page behind.' : '',
        within && visible.length === 0 ? `No visible controls are inside "${clip(within, 80)}".` : '',
        crossOriginFrames ? 'Controls inside cross-origin frames are not inspected.' : '',
      ].filter(Boolean).join(' ') || undefined,
    },
  };
}

function resolve(args: Record<string, unknown>): ResolvedTarget | EngineFailure {
  const target = (args.target ?? {}) as Target;
  const purpose = String(args.purpose ?? 'click');
  const found = match(target);
  if ('ok' in found) return found;

  const { el, role, name } = found;
  const context = nearestContainer(el);
  const ref = refFor(el, role, name, context);
  const base = { ref, role, name: clip(name, MAX_NAME), context: context ? clip(context, MAX_CONTEXT) : undefined };

  if (purpose !== 'probe') {
    if (isDisabled(el)) return fail('TARGET_NOT_INTERACTABLE', `${role} "${clip(name, 60)}" is disabled.`, { target: base });
    const proxy = clickProxy(el);
    if (!proxy) return fail('TARGET_NOT_INTERACTABLE', `${role} "${clip(name, 60)}" is not visible.`, { target: base });
  }

  const result: ResolvedTarget = {
    ok: true,
    ...base,
    docId: state.docId,
    risk: riskOf(el, role, name),
    sensitive: sensitivity(el, name),
    state: controlState(el),
    challenge: detectChallenge(),
    mutations: state.mutations,
    url: location.href,
    hidden: document.visibilityState === 'hidden',
  };

  if (args.scroll) {
    const proxy = clickProxy(el)!;
    proxy.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = proxy.getClientRects()[0] ?? proxy.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
      return fail('TARGET_NOT_INTERACTABLE', `${role} "${clip(name, 60)}" could not be scrolled into view.`, { target: base });
    }
    const root = proxy.getRootNode() as Root;
    const hit = root.elementFromPoint(x, y);
    const ok = hit !== null && (composedContains(proxy, hit) || composedContains(el, hit) ||
      (hit instanceof HTMLLabelElement && labelsOf(el).includes(hit)));
    if (!ok) {
      const blocker = hit ? `${hit.tagName.toLowerCase()} "${clip(accessibleName(hit).name || textOf(hit), 40)}"` : 'nothing';
      return fail('TARGET_NOT_INTERACTABLE', `${role} "${clip(name, 60)}" is covered by ${blocker}.`, { target: base });
    }
    result.point = { x, y };
    result.pageRect = {
      x: rect.left + scrollX,
      y: rect.top + scrollY,
      width: rect.width,
      height: rect.height,
    };
    result.mutations = state.mutations;
  }
  return result;
}

/**
 * Click through the page's own event path.
 *
 * Chrome does not route trusted CDP input to a background tab: no frames are
 * rendered, so the events are never delivered (the demo's checkbox stayed
 * unchecked while the result honestly said "no change observed"). Everything
 * here runs inside the page, where a DOM click is delivered regardless of
 * visibility. The click is not `isTrusted`, which the action layer reports.
 */
function dispatchDomClick(el: Element): void {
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

function click(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const proxy = clickProxy(entry.el);
  if (!proxy) return fail('TARGET_NOT_INTERACTABLE', `"${clip(entry.name, 60)}" is not visible.`);
  const rect = proxy.getClientRects()[0] ?? proxy.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return fail('TARGET_NOT_INTERACTABLE', `"${clip(entry.name, 60)}" has no visible area.`);
  }
  dispatchDomClick(proxy);
  return {
    ok: true,
    ref: args.ref,
    method: 'dom',
    hidden: document.visibilityState === 'hidden',
    state: controlState(entry.el),
    mutations: state.mutations,
  };
}

function editableOf(el: Element): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement) {
    const nonText = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'];
    return nonText.includes(el.type) ? null : el;
  }
  if ((el as HTMLElement).isContentEditable) return el as HTMLElement;
  return null;
}

/** Focus a text field and select its content so the next insertText replaces it. */
function fillPrepare(args: Record<string, unknown>) {
  const resolved = resolve({ target: args.target, purpose: 'fill', scroll: true });
  if (!resolved.ok) return resolved;
  const el = resolveRef(resolved.ref) as Entry;
  if (resolved.sensitive) {
    return fail('USER_ACTION_REQUIRED',
      `"${resolved.name}" is a sensitive field (${resolved.sensitive}). BrowserZap never types into it; ask the user to fill it.`,
      { target: { ref: resolved.ref, role: resolved.role, name: resolved.name } });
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

function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

function currentValue(el: Element): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return (el as HTMLElement).innerText ?? '';
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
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
function fillApply(args: Record<string, unknown>) {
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

function selectOption(args: Record<string, unknown>) {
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
  };
}

function observe(args: Record<string, unknown>) {
  let target: Record<string, unknown> | undefined;
  if (typeof args.ref === 'string') {
    const record = state.refs.get(args.ref);
    const el = record?.el.deref();
    target = el && el.isConnected ? { connected: true, ...controlState(el) } : { connected: false };
  }
  // Polled every 40 ms while verifying an action, so it reports only what the
  // service worker reads: no challenge scan, no accessible-name work.
  const out: Record<string, unknown> = {
    ok: true,
    docId: state.docId,
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    mutations: state.mutations,
    target,
  };
  if (typeof args.since === 'number') {
    const changes = changesSince(args.since);
    out.changes = changes.count;
    out.changeQuietMs = changes.quietMs;
  }
  // One call, not two: postcondition checks used to cost an observe plus a
  // probe round-trip on every poll (the dominant cost of wait_for_state).
  if (args.expect && typeof args.expect === 'object') {
    const result = probeResult(args.expect as Record<string, unknown>);
    out.expect = { text: result.text, target: result.target, targetGone: result.targetGone, ambiguous: result.targetAmbiguous };
  }
  return out;
}

/** Condition check for wait_for_state and postcondition probes. */
function probeResult(args: Record<string, unknown>) {
  const out: Record<string, unknown> = { ok: true, docId: state.docId, url: location.href };
  if (typeof args.text === 'string') {
    out.text = norm(document.body?.innerText).includes(norm(args.text));
  }
  if (args.target) {
    const found = match(args.target as Target);
    out.target = !('ok' in found) && visibleOf(found);
    out.targetAmbiguous = 'ok' in found && found.code === 'TARGET_AMBIGUOUS';
  }
  if (args.targetGone) {
    const found = match(args.targetGone as Target);
    out.targetGone = 'ok' in found ? found.code === 'TARGET_NOT_FOUND' || found.code === 'STALE_SNAPSHOT' : !visibleOf(found);
  }
  return out;
}

function probe(args: Record<string, unknown>) {
  return probeResult(args);
}

/** What pressing a key would do — Enter inside a form is a submission. */
function keyContext(args: Record<string, unknown>) {
  const active = deepActiveElement();
  const key = String(args.key ?? '');
  const base = { ok: true, docId: state.docId, url: location.href, hidden: document.visibilityState === 'hidden' };
  if (key !== 'Enter' || !active) return { ...base, risk: 'reversible' as Risk };
  // Enter on a focused button or link activates that control itself.
  if (active instanceof HTMLButtonElement || (active instanceof HTMLAnchorElement && active.href) ||
      (active instanceof HTMLInputElement && ['submit', 'image', 'button'].includes(active.type))) {
    const { name } = accessibleName(active);
    const role = roleOf(active);
    return {
      ...base,
      risk: riskOf(active, role, name),
      submits: { role, name: clip(name, MAX_NAME), fingerprint: fingerprint(role, name) },
      challenge: detectChallenge(),
    };
  }
  const form = implicitSubmitForm(active);
  if (!form) return { ...base, risk: 'reversible' as Risk };
  const submitter = defaultButton(form);
  const name = submitter ? accessibleName(submitter).name : containerLabel(form) || 'form';
  const role = submitter ? roleOf(submitter) : 'form';
  const risk = submitter ? riskOf(submitter, role, name)
    : form.method.toLowerCase() === 'post' ? 'external_side_effect' : 'reversible';
  return {
    ...base,
    risk,
    submits: { role, name: clip(name, MAX_NAME), fingerprint: fingerprint(role, name) },
    challenge: detectChallenge(),
  };
}

/** The form that pressing Enter in `el` would submit, if any. */
function implicitSubmitForm(el: Element | null): HTMLFormElement | null {
  if (!el || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable) return null;
  return (el as HTMLInputElement).form ?? el.closest('form');
}

function defaultButton(form: HTMLFormElement): HTMLButtonElement | HTMLInputElement | null {
  return form.querySelector('button[type=submit],button:not([type]),input[type=submit],input[type=image]');
}

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return editableOf(el) !== null;
  return (el as HTMLElement).isContentEditable === true;
}

/** Focusable in sequential (Tab) order, in composed tree order. */
function tabbables(): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of elementsIn(document)) {
    const html = el as HTMLElement;
    if (typeof html.tabIndex !== 'number' || html.tabIndex < 0 || isDisabled(el)) continue;
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
    if (isVisible(el)) out.push(html);
  }
  const positive = out.filter((e) => e.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
  return [...positive, ...out.filter((e) => e.tabIndex === 0)];
}

const SCROLL_KEYS: Record<string, (page: number) => { top?: number; left?: number; to?: 'start' | 'end' }> = {
  ArrowDown: () => ({ top: 40 }),
  ArrowUp: () => ({ top: -40 }),
  ArrowRight: () => ({ left: 40 }),
  ArrowLeft: () => ({ left: -40 }),
  PageDown: (page) => ({ top: page }),
  PageUp: (page) => ({ top: -page }),
  Space: (page) => ({ top: page }),
  Home: () => ({ to: 'start' }),
  End: () => ({ to: 'end' }),
};

/**
 * Press a key through the page's own event path, for a background tab.
 *
 * Chrome does not deliver trusted CDP key events to a hidden tab (verified
 * headed: the page saw no keydown at all, while the old result said "Pressed
 * Escape."). Listeners get keydown/keypress/keyup here; when the page does not
 * cancel keydown, the browser's default action is reproduced for the keys
 * where one matters: Enter submits (via the default button, as the browser
 * does) or activates, Space activates, Tab moves focus, Escape cancels a
 * modal dialog, editing keys delete, navigation keys scroll.
 */
function pressKey(args: Record<string, unknown>) {
  const key = String(args.key ?? '');
  const modifiers = new Set(Array.isArray(args.modifiers) ? (args.modifiers as string[]) : []);
  const target: Element = deepActiveElement() ?? document.body ?? document.documentElement;
  const keyCode = Number(args.keyCode) || 0;
  const init = {
    key: key === 'Space' ? ' ' : key,
    code: String(args.code ?? key),
    keyCode,
    which: keyCode,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    altKey: modifiers.has('alt'),
    ctrlKey: modifiers.has('ctrl'),
    metaKey: modifiers.has('meta'),
    shiftKey: modifiers.has('shift'),
  } as KeyboardEventInit;
  const proceed = target.dispatchEvent(new KeyboardEvent('keydown', init));
  if (proceed && (key === 'Enter' || key === 'Space')) target.dispatchEvent(new KeyboardEvent('keypress', init));
  let defaultAction = 'none';
  if (proceed && !init.altKey && !init.ctrlKey && !init.metaKey) defaultAction = keyDefault(key, target, Boolean(init.shiftKey));
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return { ok: true, method: 'dom', prevented: !proceed, defaultAction, mutations: state.mutations };
}

function keyDefault(key: string, target: Element, shift: boolean): string {
  const html = target as HTMLElement;
  const activatable = target instanceof HTMLButtonElement || target.tagName === 'SUMMARY' ||
    (target instanceof HTMLInputElement && ['button', 'submit', 'reset', 'image', 'checkbox', 'radio'].includes(target.type));
  if (key === 'Enter') {
    if (target instanceof HTMLAnchorElement && target.href) { html.click(); return 'activate'; }
    if (target instanceof HTMLButtonElement || target.tagName === 'SUMMARY') { html.click(); return 'activate'; }
    const form = implicitSubmitForm(target);
    if (form && target instanceof HTMLInputElement && editableOf(target)) {
      const button = defaultButton(form);
      if (button) {
        if (isDisabled(button)) return 'none';
        button.click();
      } else {
        form.requestSubmit();
      }
      return 'submit';
    }
    return 'none';
  }
  if (key === 'Space' && activatable) { html.click(); return 'activate'; }
  if (key === 'Tab') {
    const order = tabbables();
    if (!order.length) return 'none';
    const at = order.indexOf(html);
    const next = at < 0 ? order[shift ? order.length - 1 : 0] : order[(at + (shift ? -1 : 1) + order.length) % order.length];
    next.focus();
    return 'focus';
  }
  if (key === 'Escape') {
    const dialog = Array.from(document.querySelectorAll('dialog[open]')).reverse()
      .find((d) => d.matches(':modal')) as HTMLDialogElement | undefined;
    if (dialog && dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) {
      dialog.close();
      return 'closeDialog';
    }
    return 'none';
  }
  if ((key === 'Backspace' || key === 'Delete') && isEditable(target)) {
    document.execCommand(key === 'Backspace' ? 'delete' : 'forwardDelete');
    return 'delete';
  }
  const scrollBy = SCROLL_KEYS[key];
  if (scrollBy && !isEditable(target) && !activatable) {
    const move = scrollBy(Math.round(innerHeight * 0.875));
    if (move.to) scrollTo({ top: move.to === 'start' ? 0 : document.documentElement.scrollHeight, behavior: 'instant' });
    else window.scrollBy({ top: (shift && key === 'Space' ? -1 : 1) * (move.top ?? 0), left: move.left ?? 0, behavior: 'instant' });
    return 'scroll';
  }
  return 'none';
}

function scroll(args: Record<string, unknown>) {
  const amount = Math.min(Math.max(Number(args.amount) || 600, 1), 5000);
  const direction = String(args.direction ?? 'down');
  const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
  const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
  let scroller: Element | Window = window;
  if (args.target) {
    const found = match(args.target as Target);
    if ('ok' in found) return found;
    scroller = found.el;
  }
  const read = () => (scroller === window ? { x: scrollX, y: scrollY } : { x: (scroller as Element).scrollLeft, y: (scroller as Element).scrollTop });
  const before = read();
  scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
  const after = read();
  return {
    ok: true,
    moved: before.x !== after.x || before.y !== after.y,
    position: after,
    atEnd: scroller === window && innerHeight + scrollY >= document.documentElement.scrollHeight - 2,
  };
}

// ─── Teach by demonstration (Phase 9) ────────────────────────────────────────

/**
 * While recording, the person's own clicks, typing, choices and Enter presses
 * become workflow steps. Only trusted events count (`isTrusted`): a page
 * script cannot add steps by dispatching synthetic events. Each step's target
 * is checked to resolve back to the same element (adding `within` if needed);
 * when no unique target exists the step is marked `ambiguous`. Values typed
 * into sensitive fields are never captured.
 */
let recording: { off: () => void } | null = null;
let recordSeq = 0;
const recordedValues = new WeakMap<Element, string>();

function controlFor(node: EventTarget | null): Element | null {
  let current = node instanceof Element ? node : null;
  while (current && !isInteractive(current)) current = parentOf(current);
  return current;
}

function recordTarget(el: Element): { target: Target; ambiguous: boolean; name: string } {
  // Listeners run outside run(), so start from fresh label caches each time.
  labelMemo = new Map();
  siblingMemo = new Map();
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

function emit(step: Record<string, unknown>, value?: string): void {
  try {
    chrome.runtime.sendMessage({ source: 'engine-recorder', step: { ...step, id: `${state.docId}-${++recordSeq}` }, value });
  } catch { /* extension reloaded: recording ends with it */ }
}

function isTextField(el: Element): boolean {
  return (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden', 'range', 'color'].includes(el.type)) ||
    el instanceof HTMLTextAreaElement;
}

/** Record a text field's current value once (on change, or just before Enter submits it). */
function recordFill(el: Element): void {
  const value = (el as HTMLInputElement | HTMLTextAreaElement).value;
  if (recordedValues.get(el) === value) return;
  recordedValues.set(el, value);
  const { target, ambiguous, name } = recordTarget(el);
  const sensitive = Boolean(sensitivity(el, name));
  emit({ tool: 'field_fill', args: { target }, label: `Type into "${name || 'field'}"`, param: name || 'value', sensitive, ambiguous },
    sensitive ? undefined : value);
}

function recordStart(): { ok: true; recording: true } {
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

function recordStop(): { ok: true; recording: false } {
  recording?.off();
  recording = null;
  return { ok: true, recording: false };
}

// ─── Dispatch ────────────────────────────────────────────────────────────────

/**
 * How this document loaded, from the Navigation Timing API: the HTTP status
 * of the main document, and when the first byte, DOMContentLoaded and load
 * arrived (ms from the start of the navigation). Numbers only; no URLs.
 */
function loadInfo() {
  const nav = performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  const ms = (v: number | undefined) => (typeof v === 'number' && v > 0 ? Math.round(v) : null);
  return {
    ok: true,
    docId: state.docId,
    readyState: document.readyState,
    httpStatus: nav?.responseStatus || null,
    ttfbMs: ms(nav?.responseStart),
    domContentLoadedMs: ms(nav?.domContentLoadedEventStart),
    loadMs: ms(nav?.loadEventEnd),
  };
}

const BUSY_SELECTOR = [
  '[aria-busy="true"]', '[role="progressbar"]', 'progress', '[role="status"]', '[role="alert"]',
  '[class*="spinner" i]', '[class*="loading" i]', '[class*="loader" i]', '[id*="spinner" i]', '[id*="loading" i]',
].join(', ');
const BUSY_WORDS = /load|wait|fetch|progress|processing|please|searching|saving/i;

/**
 * Whether the page shows that it is still working: a visible spinner,
 * progress bar, aria-busy region or a "Loading…" status. Returns a short label
 * for it (page text, like any snapshot), or null.
 */
function busyState() {
  let indicator: string | null = null;
  for (const el of Array.from(document.querySelectorAll(BUSY_SELECTOR))) {
    if (!isVisible(el)) continue;
    const role = el.getAttribute('role');
    const text = clean((el as HTMLElement).innerText ?? el.textContent);
    if ((role === 'status' || role === 'alert') && !BUSY_WORDS.test(text)) continue;
    indicator = clip(text || el.getAttribute('aria-label') || role || el.tagName.toLowerCase(), 60);
    break;
  }
  return { ok: true, docId: state.docId, readyState: document.readyState, mutations: state.mutations, indicator };
}

const OPERATIONS: Record<string, (args: Record<string, unknown>) => unknown> = {
  loadInfo,
  busyState,
  recordStart,
  recordStop,
  snapshot,
  resolve,
  click,
  fillPrepare,
  fillApply,
  selectOption,
  observe,
  probe,
  keyContext,
  pressKey,
  scroll,
};

if (globalThis.__browserzapEngine?.version !== ENGINE_VERSION) {
  globalThis.__browserzapEngine = {
    version: ENGINE_VERSION,
    run(op: string, args: Record<string, unknown>) {
      const fn = Object.prototype.hasOwnProperty.call(OPERATIONS, op) ? OPERATIONS[op] : undefined;
      if (!fn) return fail('INVALID_ARGUMENT', `Unknown engine operation: ${op}`);
      labelMemo = new Map();
      siblingMemo = new Map();
      try {
        return fn(args ?? {});
      } catch (err) {
        return fail('INTERNAL', err instanceof Error ? err.message : String(err));
      } finally {
        // Labels are only valid within one call; the page changes in between.
        labelMemo = new Map();
        siblingMemo = new Map();
      }
    },
  };
}
