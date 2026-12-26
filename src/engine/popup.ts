/**
 * Page engine: popups drawn without dialog markup, and the control that closes them (0.9 backlog E-9), plus the
 * nesting of modal layers so an inner dialog wins over the overlay it sits in (0.9.1).
 *
 * `openModal()` (match.ts) knows native `<dialog>` and `aria-modal` dialogs. Many sites instead pin a plain <div>
 * over the whole viewport and close it with a "×" <div>. This adapter finds such a layer by what a person sees: it
 * covers the viewport, it is on top where you would click, and it holds only a few of the page's controls.
 *
 * Since 0.9.1 it also finds the layers *inside* one another: a confirm drawn over a cookie wall, a dialog opened from
 * a dialog, a consent panel inside another overlay. The outer layer masks the inner one for `elementsFromPoint`, so
 * scoping a snapshot to the outer layer listed the wrong controls and put the page's masked buttons first. The layer
 * a person would touch is the topmost innermost candidate. The decisions themselves are pure, in popup-rules.ts.
 */

import { collectClickable } from './clickable';
import { clean, composedContains, elementsIn, parentOf, textOf, textStart } from './dom';
import { type Entry, collectInteractive, visibleOf } from './entries';
import { accessibleName, isInteractive } from './names';
import { isOverlayNode } from './overlay';
import {
  MAX_LAYER_CANDIDATES,
  MAX_CONTROL_SHARE,
  COVER_SHARE,
  type ModalLayerFacts,
  type ModalLayerRole,
  closeScore,
  consentChoice,
  isBlockingLayer,
  layerStack,
  looksLikeConsent,
  paintsAbove,
  pickLayer,
} from './popup-rules';
import { isVisible } from './visibility';

/** Sample points across the viewport (fractions of width and height): where a person would click. */
const SAMPLES: Array<[number, number]> = [
  [0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.15], [0.5, 0.85], [0.1, 0.5], [0.9, 0.5],
];

/** BrowserZap's own overlays, as elements: never "something covering the page" (the cursor, the Stop pill, ...). */
const ZAP_HOSTS = '[data-browserzap-cursor],[data-browserzap-control],[data-browserzap-approval],[data-browserzap-approve],[data-browserzap-note],[data-browserzap-handoff],[data-browserzap-comment]';

function ownOverlay(node: Element): boolean {
  return isOverlayNode(node) || node.closest(ZAP_HOSTS) !== null;
}

/** `el` and everything under it, open shadow roots included. */
function* within(el: Element): Generator<Element> {
  yield el;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const child = node as Element;
    yield child;
    if (child.shadowRoot) yield* elementsIn(child.shadowRoot);
  }
}

function pinned(el: Element): boolean {
  const position = getComputedStyle(el).position;
  return position === 'fixed' || position === 'sticky';
}

/** The fixed ancestor-or-self of the topmost element at (x, y), skipping BrowserZap's own overlays. */
function pinnedLayerAt(x: number, y: number): Element | null {
  const stack = document.elementsFromPoint(x, y);
  for (const hit of stack) {
    if (ownOverlay(hit)) continue;
    // The outermost pinned ancestor: the layer, not the panel inside it.
    let layer: Element | null = null;
    for (let el: Element | null = hit; el && el !== document.body && el !== document.documentElement; el = parentOf(el)) {
      if (pinned(el)) layer = el;
    }
    return layer;
  }
  return null;
}

/** The pinned layers under the sample points, with how many points each one won. Nine `elementsFromPoint` calls. */
function samplePinnedLayers(): Map<Element, number> {
  const hits = new Map<Element, number>();
  const vw = innerWidth;
  const vh = innerHeight;
  if (!vw || !vh) return hits;
  for (const [fx, fy] of SAMPLES) {
    const layer = pinnedLayerAt(vw * fx, vh * fy);
    if (layer) hits.set(layer, (hits.get(layer) ?? 0) + 1);
  }
  return hits;
}

/** How much of the viewport a layer covers, and whether that is "over the page" in both directions. */
interface Box {
  widthShare: number;
  heightShare: number;
  areaShare: number;
  covers: boolean;
}

function boxOf(el: Element): Box {
  const vw = innerWidth || 1;
  const vh = innerHeight || 1;
  const rect = el.getBoundingClientRect();
  const widthShare = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0)) / vw;
  const heightShare = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0)) / vh;
  return {
    widthShare,
    heightShare,
    areaShare: widthShare * heightShare,
    covers: widthShare >= COVER_SHARE && heightShare >= COVER_SHARE,
  };
}

/** The last control-count verdict per layer, and how long it is trusted. */
const verdicts = new WeakMap<Element, { at: number; blocking: boolean }>();
const VERDICT_TTL_MS = 1500;

/**
 * The page's visible controls: the walk every control-share verdict needs. One walk is shared by every layer
 * examined in the same moment — a snapshot after a click may weigh several covering layers — for a few milliseconds.
 */
let counted: { at: number; list: Entry[] } | null = null;
const COUNT_TTL_MS = 50;

function pageControls(): Entry[] {
  const now = Date.now();
  if (counted && now - counted.at < COUNT_TTL_MS) return counted.list;
  const list = [...collectInteractive(), ...collectClickable()].filter(visibleOf);
  counted = { at: now, list };
  return list;
}

/** True when `layer` houses a full-size embedded app iframe or canvas (e.g. Excel Online WacFrame), not a popup. */
function hasEmbeddedApp(layer: Element): boolean {
  const box = layer.getBoundingClientRect();
  const area = box.width * box.height;
  if (area <= 0) return false;
  const targets = layer.matches('iframe,canvas') ? [layer] : Array.from(layer.querySelectorAll('iframe,canvas'));
  for (const el of targets) {
    if (!isVisible(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.width * r.height) / area >= 0.5) return true;
  }
  return false;
}

/** Elements that show or run something, so a layer holding one is not an empty sheet. */
const SHOWS_SOMETHING = 'img,svg,picture,video,canvas,iframe,object,embed';
/** An empty sheet is one element or a few wrappers; anything bigger is content. */
const MAX_BARE_ELEMENTS = 20;

/** True when `layer` holds nothing a person can see or use: a menu library's backdrop, not a popup (`LayerFacts.bare`). */
function isBare(layer: Element): boolean {
  let seen = 0;
  for (const el of within(layer)) {
    seen += 1;
    // A custom element may keep its content in a closed shadow root: it counts as content.
    if (seen > MAX_BARE_ELEMENTS || el.shadowRoot || el.localName.includes('-') || el.matches(SHOWS_SOMETHING)) return false;
    if (getComputedStyle(el).backgroundImage.includes('url(')) return false;
  }
  return !textStart(layer, 1).trim();
}

/**
 * Whether `layer` is a popup over the page: geometry first, then the count of controls it holds. `pointsHit` is how
 * many sample points it won.
 */
function blockingVerdict(layer: Element, pointsHit: number): boolean {
  const box = boxOf(layer);
  const embeddedApp = hasEmbeddedApp(layer);
  const base = { pinned: true, visible: isVisible(layer), overlay: isOverlayNode(layer), embeddedApp, widthShare: box.widthShare, heightShare: box.heightShare, pointsHit, pointsTotal: SAMPLES.length };
  // Geometry first: most pages stop here without counting anything.
  if (!isBlockingLayer({ ...base, controlsInside: 0, controlsOnPage: 0 })) return false;
  // Counting walks the whole page. `observe` asks up to 25 times a second while an action is verified, and a
  // full-screen app shell (Google Docs, Figma, a web mail) passes the geometry on every call, so the verdict for one
  // layer is reused for a moment. Without this a key press in Google Docs timed out (backlog E-11).
  const now = Date.now();
  const cached = verdicts.get(layer);
  if (cached && now - cached.at < VERDICT_TTL_MS) return cached.blocking;
  const controls = pageControls();
  const inside = controls.filter((e) => composedContains(layer, e.el)).length;
  const blocking = isBlockingLayer({ ...base, controlsInside: inside, controlsOnPage: controls.length, bare: inside === 0 && isBare(layer) });
  verdicts.set(layer, { at: now, blocking });
  return blocking;
}

/**
 * The plain popup covering the page, if any. Cheap when there is none: nine `elementsFromPoint` calls; the control
 * count (which walks the page) only runs for a layer that already covers the viewport.
 */
export function coveringLayer(): Element | null {
  const hits = samplePinnedLayers();
  let best: Element | null = null;
  let bestHits = 0;
  for (const [layer, count] of hits) if (count > bestHits) { best = layer; bestHits = count; }
  if (!best) return null;
  return blockingVerdict(best, bestHits) ? best : null;
}

// ─── Nested layers (0.9.1) ───────────────────────────────────────────────────

/** The selectors that mark a layer as dialog-shaped, most specific first. */
const DIALOG_SELECTORS = ['dialog[open]', '[aria-modal="true"]', '[role=alertdialog]', '[role=dialog]'];

/** What a candidate looks like in markup; anything else is a plain layer pinned over the page. */
const DIALOG_MARKUP = `dialog,[role=dialog],[role=alertdialog],[aria-modal="true"]`;

/** Candidates whose layer is markup: dialog-shaped, never the plain pinned layer. Leaves room for that one. */
const DIALOG_BUDGET = MAX_LAYER_CANDIDATES - 1;

/** A candidate layer, before it is measured. */
interface Candidate {
  el: Element;
  role: ModalLayerRole;
  plain: boolean;
  modal: boolean;
}

/**
 * The dialog-shaped layers on the page: `<dialog open>`, `[aria-modal=true]`, `[role=alertdialog]`, `[role=dialog]`.
 * Cheap queries, and bounded — the selectors are ordered so that the strongest markup is kept when a page has many
 * look-alike wrappers.
 */
function dialogLayers(): Element[] {
  const out: Element[] = [];
  const seen = new Set<Element>();
  for (const selector of DIALOG_SELECTORS) {
    let scanned = 0;
    for (const el of Array.from(document.querySelectorAll(selector))) {
      if (out.length >= DIALOG_BUDGET) return out;
      if (seen.has(el)) continue;
      // A page with hundreds of these stops being scanned; the cap keeps one snapshot bounded.
      if (scanned >= MAX_LAYER_CANDIDATES * 3) break;
      scanned += 1;
      seen.add(el);
      if (el === document.body || el === document.documentElement) continue;
      if (isOverlayNode(el) || !isVisible(el)) continue;
      out.push(el);
    }
  }
  return out;
}

/** The plain layer over the page, exactly as `coveringLayer()` finds it: one candidate, at most. */
function plainLayers(): Element[] {
  const best = coveringLayer();
  return best ? [best] : [];
}

function roleOf(el: Element): ModalLayerRole {
  if (el.matches('[role=alertdialog]')) return 'alertdialog';
  if (el.matches('dialog,[role=dialog]')) return 'dialog';
  return 'popup';
}

/** In the browser's top layer: a `<dialog>` opened with `showModal()`, painted above every z-index on the page. */
function topLayerOf(el: Element): boolean {
  try {
    return el.matches(':modal');
  } catch {
    return false;
  }
}

/** The modal signals `openModal()` accepted before: `showModal()`, or `aria-modal` on a dialog role. */
function modalSignal(el: Element): boolean {
  if (topLayerOf(el)) return true;
  return el.getAttribute('aria-modal') === 'true' && el.matches('dialog,[role=dialog],[role=alertdialog]');
}

/** True when `el` is the topmost thing a person would hit at its own centre, BrowserZap's overlays skipped. */
function topmostAt(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
  for (const hit of document.elementsFromPoint(x, y)) {
    if (ownOverlay(hit)) continue;
    return composedContains(el, hit);
  }
  return false;
}

/** Whether two elements' boxes share any area on screen. */
function boxesOverlap(a: Element, b: Element): boolean {
  const r = a.getBoundingClientRect();
  const s = b.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && s.width > 0 && s.height > 0
    && r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom;
}

function zIndexOf(el: Element): number {
  const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
  return Number.isFinite(z) ? z : 0;
}

/** Last app-shell verdict per layer, trusted as long as a popup verdict. */
const shells = new WeakMap<Element, { at: number; shell: boolean }>();

/**
 * A layer that covers the page and holds most of its controls is the page, not a popup: the same rule the pinned
 * layers get from `isBlockingLayer`, applied to dialog markup. Only covering layers are weighed, so a small dialog
 * on a page whose controls are nearly all inside it is still a dialog.
 */
function appShellOf(el: Element): boolean {
  const now = Date.now();
  const cached = shells.get(el);
  if (cached && now - cached.at < VERDICT_TTL_MS) return cached.shell;
  if (hasEmbeddedApp(el)) {
    shells.set(el, { at: now, shell: true });
    return true;
  }
  const controls = pageControls();
  const inside = controls.filter((e) => composedContains(el, e.el)).length;
  const shell = controls.length > 0 && inside / controls.length > MAX_CONTROL_SHARE;
  shells.set(el, { at: now, shell });
  return shell;
}

/** One candidate layer, as `modal.stack` reports it. */
export interface ModalLayer {
  el: Element;
  role: ModalLayerRole;
  /** How many other candidate layers contain it: 0 is an outermost layer. */
  depth: number;
}

export interface ModalLayers {
  /** The layer a person would interact with: the topmost innermost candidate. */
  chosen: Element;
  /** Every candidate layer, in document order. */
  layers: ModalLayer[];
  /** The chain from outermost to innermost, ending with `chosen`: one entry when nothing is nested. */
  stack: ModalLayer[];
}

/**
 * The layer a person is interacting with, with the overlays it sits in.
 *
 * A confirm over a cookie wall, a dialog opened from a dialog, a consent panel inside another overlay: the inner layer
 * has to win, or `page_inspect` scopes to the masked outer one and the agent cannot reach the inner controls. The
 * candidates are measured once each and the choice is pure (`pickLayer`). Sampling stays where it was — nine points
 * for the pinned layers; dialog candidates cost one query and one hit test each, capped at `MAX_LAYER_CANDIDATES`.
 *
 * Null when nothing covers the page, which is also what a single full-screen app shell gives.
 */
export function modalLayers(): ModalLayers | null {
  if (!innerWidth || !innerHeight) return null;

  const found: Candidate[] = [];
  const seen = new Set<Element>();
  // The plain layer is vetted as a blocking layer already; a covering `[role=dialog]` found by both keeps that
  // verdict and its markup role.
  const plain = new Set(plainLayers());
  for (const el of [...dialogLayers(), ...plain]) {
    if (seen.has(el)) continue;
    seen.add(el);
    found.push({ el, role: roleOf(el), plain: plain.has(el) || !el.matches(DIALOG_MARKUP), modal: modalSignal(el) });
  }
  if (!found.length) return null;
  // Document order is the last ranking signal: the later layer paints above the earlier one.
  found.sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

  const facts: ModalLayerFacts[] = found.map((candidate, order) => {
    const box = boxOf(candidate.el);
    return {
      role: candidate.role,
      depth: 0,
      areaShare: box.areaShare,
      covers: box.covers,
      zIndex: zIndexOf(candidate.el),
      topLayer: topLayerOf(candidate.el),
      onTop: topmostAt(candidate.el),
      order,
      plain: candidate.plain,
      modal: candidate.modal,
      aboveOther: false,
      // Judged after `aboveOther`: the control count is the expensive part and only covering layers need it.
      appShell: false,
    };
  });
  for (let i = 0; i < facts.length; i += 1) {
    // Depth: is this layer inside another candidate? The innermost candidate wins the choice.
    facts[i].depth = facts.filter((_, j) => j !== i && composedContains(found[j].el, found[i].el)).length;
    // Above another layer that is a popup in its own right, and over it: the confirm drawn on a cookie wall. Two
    // unrelated non-modal role=dialog panels (a popover and a chat widget) never scope the page to one of them.
    facts[i].aboveOther = facts.some((_, j) => j !== i
      && (facts[j].modal || facts[j].plain || facts[j].covers)
      && paintsAbove(facts[i], facts[j])
      && boxesOverlap(found[i].el, found[j].el));
  }
  for (let i = 0; i < facts.length; i += 1) {
    if (facts[i].modal || facts[i].plain || !facts[i].covers) continue;
    facts[i].appShell = appShellOf(found[i].el);
  }

  const chosen = pickLayer(facts);
  if (chosen < 0) return null;
  const contains = facts.map((_, i) => i !== chosen && composedContains(found[i].el, found[chosen].el));
  const chain = layerStack(facts, chosen, contains).map((i) => ({ el: found[i].el, role: found[i].role, depth: facts[i].depth }));
  return { chosen: found[chosen].el, layers: found.map((c, i) => ({ el: c.el, role: c.role, depth: facts[i].depth })), stack: chain };
}

/** The layer a person would interact with, or null. The element behind `modalLayers()`, for callers that scope by it. */
export function interactiveLayer(): Element | null {
  return modalLayers()?.chosen ?? null;
}

// ─── Close and consent controls ──────────────────────────────────────────────

function clickable(el: Element): boolean {
  if (isInteractive(el)) return true;
  const html = el as HTMLElement;
  if (getComputedStyle(el).cursor === 'pointer') return true;
  if (html.onclick || el.hasAttribute('onclick')) return true;
  const tabindex = el.getAttribute('tabindex');
  return tabindex !== null && Number(tabindex) >= 0;
}

/**
 * The control that closes `popup`: a "×", a close word, or a close class. The best match wins; on a tie, the one
 * nearest the popup panel's top-right corner, where close buttons live. Null when the popup has none.
 */
export function closeControlOf(popup: Element): Element | null {
  let best: Element | null = null;
  let bestScore = 0;
  let bestDistance = Infinity;
  const corner = popup.getBoundingClientRect();
  for (const el of within(popup)) {
    if (isOverlayNode(el)) continue;
    const rect = el.getBoundingClientRect();
    // Read on demand and in closeScore's own order: most elements of a popup are not visible controls or are too big,
    // and computing the accessible name of each of them first is the expensive part.
    const score = closeScore({
      get label() { return clean(accessibleName(el).name || textOf(el)); },
      get hint() { return `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`.trim(); },
      get classAndId() { return `${typeof el.className === 'string' ? el.className : ''} ${el.id}`; },
      get clickable() { return clickable(el); },
      get visible() { return isVisible(el); },
      width: rect.width,
      height: rect.height,
    });
    if (score === 0) continue;
    // A clickable wrapper and its "×" span both match: keep the outer clickable one (it owns the handler).
    if (best && composedContains(el, best) && score >= bestScore) {
      best = el;
      bestScore = score;
      continue;
    }
    if (best && composedContains(best, el)) continue;
    const distance = Math.hypot(corner.right - rect.right, rect.top - corner.top);
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = el;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}


export interface ConsentControls {
  accept: Entry | null;
  reject: Entry | null;
  settings: Entry | null;
}

/** How far up from a button to look for the banner text that says it is about cookies. */
const CONSENT_DEPTH = 12;

/**
 * A cookie or consent banner among `entries` (the controls a snapshot can list): its Accept, Reject and settings
 * buttons, when a block around them talks about cookies or consent. Null when there is no such banner. The banner
 * does not have to cover the page: a bar at the bottom counts too.
 */
export function consentControlsOf(entries: Entry[], popup: Element | null = null): ConsentControls | null {
  const found: ConsentControls = { accept: null, reject: null, settings: null };
  // A popup over the page that talks about cookies is the banner as a whole: its buttons can sit far from the text
  // (Le Monde's "Accept" button is many levels away from the paragraph that says "cookies").
  const popupIsConsent = popup !== null && looksLikeConsent(textStart(popup, 4000));
  let banner: Element | null = popupIsConsent ? popup : null;
  for (const entry of entries) {
    const choice = consentChoice(entry.name);
    if (!choice || found[choice]) continue;
    if (popupIsConsent && popup && composedContains(popup, entry.el)) {
      found[choice] = entry;
      continue;
    }
    // The nearest block around the button whose text is about cookies or consent; one banner at a time.
    let block: Element | null = null;
    let el: Element | null = entry.el;
    for (let depth = 0; el && depth < CONSENT_DEPTH; depth += 1, el = parentOf(el)) {
      if (looksLikeConsent(textStart(el, 2000))) { block = el; break; }
    }
    if (!block) continue;
    if (banner && !composedContains(banner, entry.el) && !composedContains(block, banner)) continue;
    if (!banner || composedContains(block, banner)) banner = block;
    found[choice] = entry;
  }
  return found.accept || found.reject ? found : null;
}
