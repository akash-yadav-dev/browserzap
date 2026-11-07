/**
 * Page engine: the small probes behind trusted hover, wheel scrolling, the
 * "since you were last here" snapshot and the list of controls a hover
 * revealed (0.8.5, F-2/F-5/F-6 and tab rule D-0.8-11).
 *
 * They report shapes and counts only. No field value is ever returned.
 */

import type { Target } from '../types/engine';
import { clean, clip, pageHidden } from './dom';
import { collectInteractive, visibleOf } from './entries';
import { match, resolveRef } from './match';
import { accessibleName, roleOf } from './names';
import { state } from './state';
import { clickProxy, controlState, firstRect, isVisible } from './visibility';
import { MAX_NAME } from './vocabulary';

const TEXT_INPUT_TYPES = new Set([
  '', 'text', 'search', 'email', 'url', 'tel', 'password', 'number',
  'date', 'time', 'datetime-local', 'month', 'week',
]);

function fieldText(el: Element): string | null {
  if (el instanceof HTMLInputElement) {
    if (!TEXT_INPUT_TYPES.has(el.type)) return null;
    return el.value;
  }
  if (el instanceof HTMLTextAreaElement) return el.value;
  if (el instanceof HTMLSelectElement) return el.value;
  if ((el as HTMLElement).isContentEditable) return (el as HTMLElement).innerText ?? '';
  return null;
}

/**
 * What the agent should know about the tab before acting, without any value:
 * address, title, document identity, how many visible fields are filled or
 * empty, and where the page is scrolled.
 */
export function tabState() {
  let filled = 0;
  let empty = 0;
  for (const el of Array.from(document.querySelectorAll('input,textarea,select,[contenteditable]'))) {
    const text = fieldText(el);
    if (text === null || !isVisible(el)) continue;
    if (clean(text)) filled += 1;
    else empty += 1;
  }
  return {
    ok: true,
    docId: state.docId,
    url: location.href,
    title: clip(document.title, 200),
    filled,
    empty,
    scrollX: Math.round(scrollX),
    scrollY: Math.round(scrollY),
    hidden: pageHidden(),
  };
}

/** Visible controls as role + name, for comparing what a hover revealed. */
export function interactiveList() {
  const items: Array<{ role: string; name: string }> = [];
  const seen = new Set<string>();
  for (const entry of collectInteractive()) {
    if (!visibleOf(entry)) continue;
    const key = `${entry.role}|${entry.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ role: entry.role, name: clip(entry.name, MAX_NAME) });
    if (items.length >= 300) break;
  }
  return { ok: true, items, docId: state.docId, mutations: state.mutations };
}

/** The in-page fallback for hover, used only when the debugger cannot attach. */
export function hover(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  const el = clickProxy(entry.el) ?? entry.el;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = firstRect(el);
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  el.dispatchEvent(new MouseEvent('mouseover', init));
  el.dispatchEvent(new MouseEvent('mouseenter', { ...init, bubbles: false }));
  el.dispatchEvent(new MouseEvent('mousemove', init));
  return { ok: true, method: 'dom', mutations: state.mutations };
}

/** Current scroll position and the point a wheel event should go to. */
export function scrollState(args: Record<string, unknown>) {
  let scroller: Element | Window = window;
  let point = { x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) };
  if (args.target) {
    const found = match(args.target as Target);
    if ('ok' in found) return found;
    scroller = found.el;
    const el = clickProxy(found.el) ?? found.el;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = firstRect(el);
    if (rect.width > 0 && rect.height > 0) {
      point = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    }
  }
  const read = () => scroller === window
    ? { x: scrollX, y: scrollY }
    : { x: (scroller as Element).scrollLeft, y: (scroller as Element).scrollTop };
  const position = read();
  const root = document.scrollingElement ?? document.documentElement;
  const height = scroller === window ? root.scrollHeight : (scroller as Element).scrollHeight;
  const atEnd = scroller === window
    ? innerHeight + scrollY >= height - 2
    : (scroller as Element).scrollTop + (scroller as Element).clientHeight >= height - 2;
  return {
    ok: true,
    x: position.x,
    y: position.y,
    // How tall the scrolled content is: a page that loads more at the bottom grows after the scroll (E-10).
    height,
    atEnd,
    point,
    hidden: pageHidden(),
  };
}

/** A control's current state and role, for a hover result ("the menu opened"). */
export function targetInfo(args: Record<string, unknown>) {
  const entry = resolveRef(String(args.ref));
  if ('ok' in entry) return entry;
  return {
    ok: true,
    role: roleOf(entry.el),
    name: clip(accessibleName(entry.el).name, MAX_NAME),
    ...controlState(entry.el),
  };
}
