/**
 * Page engine: popups drawn without dialog markup, and the control that closes them (0.9 backlog E-9).
 *
 * `openModal()` (match.ts) knows native `<dialog>` and `aria-modal` dialogs. Many sites instead pin a plain <div>
 * over the whole viewport and close it with a "×" <div>. This adapter finds such a layer by what a person sees: it
 * covers the viewport, it is on top where you would click, and it holds only a few of the page's controls. The
 * decisions themselves are pure, in popup-rules.ts.
 */

import { collectClickable } from './clickable';
import { clean, composedContains, elementsIn, parentOf, textOf } from './dom';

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
import { collectInteractive, visibleOf } from './entries';
import { accessibleName, isInteractive } from './names';
import { isOverlayNode } from './overlay';
import { closeScore, consentChoice, isBlockingLayer, looksLikeConsent } from './popup-rules';
import type { Entry } from './entries';
import { isVisible } from './visibility';

/** Sample points across the viewport (fractions of width and height): where a person would click. */
const SAMPLES: Array<[number, number]> = [
  [0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.15], [0.5, 0.85], [0.1, 0.5], [0.9, 0.5],
];

function pinned(el: Element): boolean {
  const position = getComputedStyle(el).position;
  return position === 'fixed' || position === 'sticky';
}

/** The fixed ancestor-or-self of the topmost element at (x, y), skipping BrowserZap's own overlays. */
function pinnedLayerAt(x: number, y: number): Element | null {
  const stack = document.elementsFromPoint(x, y);
  for (const hit of stack) {
    if (isOverlayNode(hit) || hit.closest('[data-browserzap-cursor],[data-browserzap-control],[data-browserzap-approval],[data-browserzap-approve],[data-browserzap-note],[data-browserzap-handoff],[data-browserzap-comment]')) continue;
    // The outermost pinned ancestor: the layer, not the panel inside it.
    let layer: Element | null = null;
    for (let el: Element | null = hit; el && el !== document.body && el !== document.documentElement; el = parentOf(el)) {
      if (pinned(el)) layer = el;
    }
    return layer;
  }
  return null;
}

/**
 * The plain popup covering the page, if any. Cheap when there is none: nine `elementsFromPoint` calls; the control
 * count (which walks the page) only runs for a layer that already covers the viewport.
 */
export function coveringLayer(): Element | null {
  const vw = innerWidth;
  const vh = innerHeight;
  if (!vw || !vh) return null;
  const hits = new Map<Element, number>();
  for (const [fx, fy] of SAMPLES) {
    const layer = pinnedLayerAt(vw * fx, vh * fy);
    if (layer) hits.set(layer, (hits.get(layer) ?? 0) + 1);
  }
  let best: Element | null = null;
  let bestHits = 0;
  for (const [layer, count] of hits) if (count > bestHits) { best = layer; bestHits = count; }
  if (!best) return null;
  const rect = best.getBoundingClientRect();
  const widthShare = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0)) / vw;
  const heightShare = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0)) / vh;
  const base = { pinned: true, visible: isVisible(best), overlay: isOverlayNode(best), widthShare, heightShare, pointsHit: bestHits, pointsTotal: SAMPLES.length };
  // Geometry first: most pages stop here without counting anything.
  if (!isBlockingLayer({ ...base, controlsInside: 0, controlsOnPage: 0 })) return null;
  // Counting walks the whole page. `observe` asks up to 25 times a second while an action is verified, and a
  // full-screen app shell (Google Docs, Figma, a web mail) passes the geometry on every call, so the verdict for one
  // layer is reused for a moment. Without this a key press in Google Docs timed out (backlog E-11).
  const now = Date.now();
  const cached = verdicts.get(best);
  if (cached && now - cached.at < VERDICT_TTL_MS) return cached.blocking ? best : null;
  const controls = [...collectInteractive(), ...collectClickable()].filter(visibleOf);
  const inside = controls.filter((e) => composedContains(best!, e.el)).length;
  const blocking = isBlockingLayer({ ...base, controlsInside: inside, controlsOnPage: controls.length });
  verdicts.set(best, { at: now, blocking });
  return blocking ? best : null;
}

/** The last control-count verdict per layer, and how long it is trusted. */
const verdicts = new WeakMap<Element, { at: number; blocking: boolean }>();
const VERDICT_TTL_MS = 1500;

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
    const label = clean(accessibleName(el).name || textOf(el));
    const score = closeScore({
      label,
      hint: `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`.trim(),
      classAndId: `${typeof el.className === 'string' ? el.className : ''} ${el.id}`,
      clickable: clickable(el),
      visible: isVisible(el),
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
  const popupIsConsent = popup !== null && looksLikeConsent(clean(textOf(popup)).slice(0, 4000));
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
      if (looksLikeConsent(clean(textOf(el)).slice(0, 2000))) { block = el; break; }
    }
    if (!block) continue;
    if (banner && !composedContains(banner, entry.el) && !composedContains(block, banner)) continue;
    if (!banner || composedContains(block, banner)) banner = block;
    found[choice] = entry;
  }
  return found.accept || found.reject ? found : null;
}
