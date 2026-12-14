/**
 * Page engine: the small probes behind trusted hover, wheel scrolling, the
 * "since you were last here" snapshot and the list of controls a hover
 * revealed (0.8.5, F-2/F-5/F-6 and tab rule D-0.8-11).
 *
 * They report shapes and counts only. No field value is ever returned.
 */

import type { Target } from '../types/engine';
import { clean, clip, pageHidden } from './dom';
import { collectInteractive, indexCached, lastIndexSizeNow, refFor, visibleOf } from './entries';
import { nearestContainer } from './context';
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

/** Most controls listed in a change report, per side (A9). */
const CHANGE_REPORT_MAX = 12;

/**
 * Above this many controls the change report is skipped (R1-03): measuring every one of them twice per click costs
 * more than the report is worth, and it shares one bounded engine call with the site-error check.
 */
const CHANGE_REPORT_MAX_CONTROLS = 1500;
/** Time each of the two walks may take before the report gives up for this action. */
const CHANGE_REPORT_WALK_MS = 100;

/**
 * The visible controls when an action began, as `role|name` keys, kept in the page until the change report. `keys`
 * is null when the walk was skipped (a large page). `exact`: the change counter sees every change of this index (no
 * shadow root), so an unchanged counter means an unchanged DOM.
 */
let remembered: { docId: string; mutations: number; exact: boolean; keys: Set<string> | null } | null = null;

/** Null when the page has too many controls or the walk ran out of time. */
function visibleControls(): Array<{ entry: ReturnType<typeof collectInteractive>[number]; key: string }> | null {
  // Decide "large" before walking (R2-06): when the index is not cached, the walk names every control, which on a
  // large page that keeps changing costs as much as the cap is meant to save. The size of this document's last walk
  // (the resolve before a click always walks) answers it without a walk.
  const known = indexCached() ? null : lastIndexSizeNow();
  if (known !== null && known > CHANGE_REPORT_MAX_CONTROLS) return null;
  const all = collectInteractive();
  if (all.length > CHANGE_REPORT_MAX_CONTROLS) return null;
  const until = performance.now() + CHANGE_REPORT_WALK_MS;
  const out: Array<{ entry: ReturnType<typeof collectInteractive>[number]; key: string }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    // Visibility forces layout: check the clock every 32 controls, not on each one.
    if ((i & 31) === 31 && performance.now() > until) return null;
    const entry = all[i];
    if (!visibleOf(entry)) continue;
    const key = `${entry.role}|${clip(entry.name, MAX_NAME)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ entry, key });
  }
  return out;
}

/** Remember the visible controls right before an action (perf wave 1, A9). Nothing leaves the page. */
export function rememberControls(): void {
  const items = visibleControls();
  remembered = {
    docId: state.docId,
    mutations: state.mutations,
    exact: indexCached(),
    keys: items ? new Set(items.map((item) => item.key)) : null,
  };
}

/**
 * What an action changed in the list of visible controls: the ones that appeared (with a ref, so the agent can act on
 * them without page_inspect) and the ones that went, as role + accessible name. Never a value. Null when nothing was
 * remembered for this document (the page navigated: page_inspect is the answer then).
 */
export function changeReport() {
  const before = remembered;
  remembered = null;
  if (!before || before.docId !== state.docId) return { ok: true, report: null };
  // A large page: no report, rather than a slow one (R1-03).
  if (!before.keys) return { ok: true, report: null, skipped: 'large page' };
  // Nothing in the DOM changed since the action began: nothing appeared or went, and nothing is walked. (A menu shown
  // by CSS :hover alone changes no DOM and is not reported.)
  if (before.exact && state.mutations === before.mutations) return { ok: true, report: { added: [], removed: [] } };
  const now = visibleControls();
  if (!now) return { ok: true, report: null, skipped: 'large page' };
  const nowKeys = new Set(now.map((item) => item.key));
  const added: Array<{ ref: string; role: string; name: string }> = [];
  let addedTotal = 0;
  for (const { entry, key } of now) {
    if (before.keys.has(key)) continue;
    addedTotal += 1;
    if (added.length >= CHANGE_REPORT_MAX) continue;
    const name = clip(entry.name, MAX_NAME);
    added.push({ ref: refFor(entry.el, entry.role, entry.name, nearestContainer(entry.el)), role: entry.role, name });
  }
  const removed: Array<{ role: string; name: string }> = [];
  let removedTotal = 0;
  for (const key of before.keys) {
    if (nowKeys.has(key)) continue;
    removedTotal += 1;
    if (removed.length >= CHANGE_REPORT_MAX) continue;
    const at = key.indexOf('|');
    removed.push({ role: key.slice(0, at), name: key.slice(at + 1) });
  }
  const more = addedTotal - added.length + removedTotal - removed.length;
  return { ok: true, report: { added, removed, ...(more > 0 ? { more } : {}) } };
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
