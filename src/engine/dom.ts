/**
 * Page engine: text helpers and DOM traversal (open shadow roots included).
 */

import type { Root } from './state';

// ─── Text helpers ────────────────────────────────────────────────────────────

export function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function norm(text: string | null | undefined): string {
  return clean(text).toLowerCase();
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Text of a subtree, including image alt text, skipping script/style.
 *
 * `stopAfter` bounds the walk for a caller that only reads the first characters: it stops once the text holds more
 * than that many characters other than whitespace, so the result is longer than `stopAfter` (when the subtree has
 * that much) and its first `stopAfter` characters are the ones the full text starts with. See `textStart`.
 */
export function textOf(node: Node, skipControls = false, stopAfter = Infinity): string {
  const parts: string[] = [];
  let seen = 0;
  const walk = (n: Node) => {
    if (seen > stopAfter) return;
    if (n.nodeType === Node.TEXT_NODE) {
      const text = n.textContent ?? '';
      parts.push(text);
      if (stopAfter !== Infinity) seen += text.replace(/\s+/g, '').length;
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
    // A child laid out as its own box (a counter badge, a block, a flex item)
    // is a separate word, as in Chrome's accessible name: "Issues 94", not "Issues94".
    const boxed = el !== node && separateBox(el);
    if (boxed) parts.push(' ');
    for (const child of Array.from(el.childNodes)) walk(child);
    if (boxed) parts.push(' ');
  };
  walk(node);
  return clean(parts.join(''));
}

/** `textOf(node)` cleaned and cut to its first `max` characters, without walking the rest of a large subtree. */
export function textStart(node: Node, max: number): string {
  return textOf(node, false, max).slice(0, max);
}

function separateBox(el: Element): boolean {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display ?? 'inline';
  return display !== 'inline' && display !== 'contents' && display !== 'none';
}

// ─── DOM traversal (open shadow roots included) ──────────────────────────────

export function* elementsIn(root: Root): Generator<Element> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    const el = node as Element;
    yield el;
    if (el.shadowRoot) yield* elementsIn(el.shadowRoot);
    node = walker.nextNode();
  }
}

/** The topmost `<dialog>` shown modally, if any. */
export function topModalDialog(): HTMLDialogElement | null {
  const open = Array.from(document.querySelectorAll('dialog[open]'));
  for (let i = open.length - 1; i >= 0; i--) if (open[i].matches(':modal')) return open[i] as HTMLDialogElement;
  return null;
}

/** Whether the tab is in the background (Chrome renders no frames for it). */
export function pageHidden(): boolean {
  return document.visibilityState === 'hidden';
}

export function parentOf(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

export function composedContains(ancestor: Element, node: Element | null): boolean {
  let current: Element | null = node;
  while (current) {
    if (current === ancestor) return true;
    current = parentOf(current);
  }
  return false;
}

export function byIdInRoot(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Root;
  try {
    return root.querySelector(`#${CSS.escape(id)}`) ?? document.getElementById(id);
  } catch {
    return null;
  }
}
