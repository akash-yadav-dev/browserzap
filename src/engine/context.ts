/**
 * Page engine: container naming: the section, form, dialog, table row or repeated card an element sits in.
 */

import { byIdInRoot, clean, clip, parentOf, textOf } from './dom';
import { isInteractive } from './names';
import { memo } from './state';
import { isVisible } from './visibility';
import { CONTAINER_SELECTOR, MAX_CONTEXT } from './vocabulary';

export function containerLabel(el: Element): string {
  const cached = memo.label.get(el);
  if (cached !== undefined) return cached;
  const label = computeContainerLabel(el);
  memo.label.set(el, label);
  return label;
}

export function computeContainerLabel(el: Element): string {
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

export const ROW_SELECTOR = 'tr,[role=row]';
export const ITEM_SELECTOR = 'li,[role=listitem],article';
export const INTERACTIVE_DESCENDANT =
  'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],' +
  '[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true]';
export const MAX_ITEM_SCAN = 60;

/** A row is named by its row header, else its first cell with text and no controls. */
export function rowLabel(row: Element): string {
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
export function itemLabel(item: Element): string {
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

export function isRepeatedItem(el: Element): boolean {
  const parent = el.parentElement;
  if (!parent || !el.className || typeof el.className !== 'string') return false;
  let counts = memo.sibling.get(parent);
  if (!counts) {
    counts = new Map();
    for (const child of Array.from(parent.children)) {
      if (typeof child.className !== 'string' || !child.className) continue;
      const sig = `${child.tagName}.${child.className}`;
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
    }
    memo.sibling.set(parent, counts);
  }
  return (counts.get(`${el.tagName}.${el.className}`) ?? 0) >= 2 && el.querySelector(INTERACTIVE_DESCENDANT) !== null;
}

/** Labelled ancestors, nearest first. Used for `within` scoping. */
export function containerChain(el: Element): string[] {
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
export function nearestContainer(el: Element): string {
  let current = parentOf(el);
  while (current && current !== document.documentElement) {
    const label = containerLabel(current);
    if (label) return label;
    current = parentOf(current);
  }
  return '';
}
