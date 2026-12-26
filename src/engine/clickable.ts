/**
 * Page engine: clickable non-semantic elements — pointer-cursor rows, cards and
 * divs with JS click handlers, which have no role and no tab stop but are still
 * what a person clicks (docs/TOOL_CONTRACT.md §4, defect D-30).
 *
 * They are listed with role "clickable" and named by their visible text, and a
 * `text` target resolves to one when the text is the region's whole text or the
 * text of a leaf inside it (the ID cell of a clickable row).
 */

import { INTERACTIVE_DESCENDANT } from './context';
import { isClickableRegion, type ClickableFacts } from './clickable-rules';
import { clean, clip, composedContains, elementsIn, norm, parentOf, textOf } from './dom';
import type { Entry } from './entries';
import { accessibleName, isInteractive, roleOf } from './names';
import { isOverlayNode } from './overlay';
import { state } from './state';
import { isDisabled, isVisible } from './visibility';

/** The role a clickable region is listed and matched by. */
export const CLICKABLE_ROLE = 'clickable';

const NO_ANCESTORS: Set<Element> = new Set();

/** Elements a plain-text target resolved to (D-33): their refs keep the "clickable" role. */
const plainRegions = new WeakSet<Element>();

function cursorOf(el: Element): string {
  try {
    return getComputedStyle(el).cursor;
  } catch {
    return '';
  }
}

/**
 * The facts a decision needs, computed on demand: getComputedStyle and layout
 * are the expensive part, and most elements fail an earlier, cheaper test.
 */
function factsFor(el: Element, accepted: Set<Element>): ClickableFacts & { name(): string } {
  let cursor: string | null = null;
  const selfCursor = () => (cursor ??= cursorOf(el));
  let parent: Element | null | undefined;
  const parentEl = () => (parent === undefined ? (parent = parentOf(el)) : parent);
  let parentCursor: string | null = null;
  let text: string | null = null;
  let ancestors: { interactive: boolean; clickable: boolean } | null = null;
  const up = () => {
    if (ancestors) return ancestors;
    const found = { interactive: false, clickable: false };
    for (let p = parentEl(); p; p = parentOf(p)) {
      if (isInteractive(p)) found.interactive = true;
      if (accepted.has(p)) found.clickable = true;
    }
    ancestors = found;
    return found;
  };
  return {
    get overlay() { return isOverlayNode(el); },
    get interactive() { return isInteractive(el); },
    get insideInteractive() { return up().interactive; },
    get insideClickableRegion() { return up().clickable; },
    get cursorPointer() { return selfCursor() === 'pointer'; },
    get draggable() {
      if (el.getAttribute('draggable') === 'true') return true;
      const c = selfCursor();
      if (c !== 'move' && c !== 'grab') return false;
      // Inherited from a draggable parent: the parent is the thing to drag.
      const p = parentEl();
      return !(p !== null && cursorOf(p) === c);
    },
    get inlineOnClick() { return el.hasAttribute('onclick'); },
    get tabbable() { return (el as HTMLElement).tabIndex >= 0; },
    get parentCursorPointer() {
      const p = parentEl();
      return p !== null && (parentCursor ??= cursorOf(p)) === 'pointer';
    },
    get containsInteractive() { return el.querySelector(INTERACTIVE_DESCENDANT) !== null; },
    get visible() { return isVisible(el); },
    get enabled() { return !isDisabled(el); },
    get hasText() { return (text ??= visibleText(el)).length > 0; },
    /** The region's name: the text the decision already read (laying it out is the costly part), clipped like any name. */
    name() { return clip((text ??= visibleText(el)), CLICKABLE_NAME_MAX); },
  };
}

/** What a person reads on it: laid-out text, so separate cells/rows do not run together. */
function visibleText(el: Element): string {
  const laidOut = (el as HTMLElement).innerText;
  return clean(typeof laidOut === 'string' && laidOut ? laidOut : textOf(el));
}

const CLICKABLE_NAME_MAX = 200;

/** A clickable region's name: its visible text, clipped like any other name. */
export function clickableName(el: Element): string {
  return clip(visibleText(el), CLICKABLE_NAME_MAX);
}

/** Whether this one element is a clickable region right now (used for refs). */
export function isClickableElement(el: Element): boolean {
  return isClickableRegion(factsFor(el, NO_ANCESTORS));
}

/** The role an element is listed and refs are fingerprinted by. */
export function effectiveRole(el: Element): string {
  return plainRegions.has(el) || surfaces.has(el) || isClickableElement(el) ? CLICKABLE_ROLE : roleOf(el);
}

/**
 * A canvas editor's surface (the Google Docs page): listed as a clickable region with the name the snapshot gave it,
 * so its ref resolves to the same role and name (backlog E-11). It has no text or pointer cursor of its own.
 */
const surfaces = new WeakMap<Element, string>();
export function markSurface(el: Element, name: string): void {
  surfaces.set(el, name);
}

/** The name a ref is fingerprinted by: text for a clickable region, ARIA otherwise. */
export function effectiveName(el: Element, role: string): { name: string; source: string } {
  const surface = surfaces.get(el);
  if (surface !== undefined && role === CLICKABLE_ROLE) return { name: surface, source: 'content' };
  return role === CLICKABLE_ROLE ? { name: clickableName(el), source: 'content' } : accessibleName(el);
}

/** Short-lived cache for clickable regions during rapid polls/snapshots; short TTL prevents stale CSS-only state (:hover/:target/:checked). */
const CLICKABLE_CACHE_TTL_MS = 100;
let clickableCache: { docId: string; mutations: number; vw: number; vh: number; sx: number; sy: number; at: number; items: Entry[] } | null = null;

export function invalidateClickable(): void {
  clickableCache = null;
}

/** Every visible-or-not clickable region on the page, outermost first, in document order. */
export function collectClickable(): Entry[] {
  const now = Date.now();
  if (clickableCache && clickableCache.docId === state.docId && clickableCache.mutations === state.mutations
    && clickableCache.vw === innerWidth && clickableCache.vh === innerHeight
    && clickableCache.sx === scrollX && clickableCache.sy === scrollY
    && now - clickableCache.at < CLICKABLE_CACHE_TTL_MS) {
    return clickableCache.items.map((item) => ({ el: item.el, role: item.role, name: item.name, source: item.source, proxy: false }));
  }
  const mutations = state.mutations;
  const accepted = new Set<Element>();
  const entries: Entry[] = [];
  let shadow = false;
  for (const el of elementsIn(document)) {
    if (el.shadowRoot) shadow = true;
    const facts = factsFor(el, accepted);
    if (!isClickableRegion(facts)) continue;
    accepted.add(el);
    entries.push({ el, role: CLICKABLE_ROLE, name: facts.name(), source: 'content', proxy: false });
  }
  clickableCache = shadow ? null : {
    docId: state.docId,
    mutations,
    vw: innerWidth,
    vh: innerHeight,
    sx: scrollX,
    sy: scrollY,
    at: now,
    items: entries.map((item) => ({ el: item.el, role: item.role, name: item.name, source: item.source, proxy: false })),
  };
  return entries;
}

/**
 * Whether a leaf inside `region` has exactly `wanted` text (already normalised).
 * A cell of a clickable row is a fair thing to name: the click still lands on
 * the region, so its handler runs.
 */
export function clickableLeafMatches(region: Element, wanted: string): boolean {
  if (!wanted) return false;
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node as Element;
    if (el.children.length === 0 && norm(textOf(el)) === wanted) return true;
  }
  return false;
}

/** What a person clicks when a line of text in it is all there is to name it by. */
const ROW_SELECTOR = 'tr, [role=row], li, [role=listitem]';

/** The text an element holds itself, without its children's ("AP-10172" in `<td>AP-10172<span>CHILD</span></td>`). */
function ownText(el: Element): string {
  let text = '';
  for (const node of Array.from(el.childNodes)) if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
  return text;
}

function insideControl(el: Element): boolean {
  // Text inside a rich editor is where a person clicks to put the caret (a
  // Medium story's "Tell your story…" line, B-30): the editing host is not a
  // control that owns the text the way a button owns its label.
  for (let p = parentOf(el); p; p = parentOf(p)) {
    if (isInteractive(p) && !(p as HTMLElement).isContentEditable) return true;
  }
  return false;
}

/**
 * The last resort for a `text` target (D-33): the visible element whose own
 * text is exactly `wanted`, with no role, no pointer cursor and no attribute to
 * say it is clickable — a React row whose handler only the framework knows
 * about. A person clicks the text, so the agent may too. When the text sits in
 * a table row or list item that holds no control, the row is the target (it is
 * what gets selected); otherwise the element itself, and the click bubbles to
 * whatever listens. Header cells are not candidates. The caller applies the
 * usual uniqueness rule and verifies the click's effect.
 */
export function plainTextMatches(wanted: string, scope: Element | null): Entry[] {
  const seen = new Set<Element>();
  const entries: Entry[] = [];
  if (!wanted) return entries;
  for (const el of elementsIn(document)) {
    if (scope && !composedContains(scope, el)) continue;
    const own = el.children.length === 0 ? textOf(el) : ownText(el);
    if (norm(own) !== wanted) continue;
    if (isOverlayNode(el) || isInteractive(el) || insideControl(el) || !isVisible(el)) continue;
    if (el.closest('th, thead, [role=columnheader]')) continue;
    const row = el.closest(ROW_SELECTOR);
    const region = row && !row.querySelector(INTERACTIVE_DESCENDANT) ? row : el;
    if (seen.has(region) || isDisabled(region)) continue;
    seen.add(region);
    plainRegions.add(region);
    entries.push({ el: region, role: CLICKABLE_ROLE, name: clickableName(region), source: 'content', proxy: false });
  }
  return entries;
}
