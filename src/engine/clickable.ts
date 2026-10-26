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
import { clean, clip, elementsIn, norm, parentOf, textOf } from './dom';
import type { Entry } from './entries';
import { accessibleName, isInteractive, roleOf } from './names';
import { isOverlayNode } from './overlay';
import { isDisabled, isVisible } from './visibility';

/** The role a clickable region is listed and matched by. */
export const CLICKABLE_ROLE = 'clickable';

const NO_ANCESTORS: Set<Element> = new Set();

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
function factsFor(el: Element, accepted: Set<Element>): ClickableFacts {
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
  };
}

/** What a person reads on it: laid-out text, so separate cells/rows do not run together. */
function visibleText(el: Element): string {
  const laidOut = (el as HTMLElement).innerText;
  return clean(typeof laidOut === 'string' && laidOut ? laidOut : textOf(el));
}

/** A clickable region's name: its visible text, clipped like any other name. */
export function clickableName(el: Element): string {
  return clip(visibleText(el), 200);
}

/** Whether this one element is a clickable region right now (used for refs). */
export function isClickableElement(el: Element): boolean {
  return isClickableRegion(factsFor(el, NO_ANCESTORS));
}

/** The role an element is listed and refs are fingerprinted by. */
export function effectiveRole(el: Element): string {
  return isClickableElement(el) ? CLICKABLE_ROLE : roleOf(el);
}

/** The name a ref is fingerprinted by: text for a clickable region, ARIA otherwise. */
export function effectiveName(el: Element, role: string): { name: string; source: string } {
  return role === CLICKABLE_ROLE ? { name: clickableName(el), source: 'content' } : accessibleName(el);
}

/** Every visible-or-not clickable region on the page, outermost first, in document order. */
export function collectClickable(): Entry[] {
  const accepted = new Set<Element>();
  const entries: Entry[] = [];
  for (const el of elementsIn(document)) {
    if (!isClickableRegion(factsFor(el, accepted))) continue;
    accepted.add(el);
    entries.push({ el, role: CLICKABLE_ROLE, name: clickableName(el), source: 'content', proxy: false });
  }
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
