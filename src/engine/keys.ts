/**
 * Page engine: key presses and scrolling.
 */

import type { Risk, Target } from '../types/engine';
import { containerLabel, nearestContainer } from './context';
import { clip, elementsIn, pageHidden, topModalDialog } from './dom';
import { detectChallenge, fingerprint, refFor, riskOf } from './entries';
import { deepActiveElement, editableOf } from './interact';
import { match } from './match';
import { accessibleName, roleOf } from './names';
import { state } from './state';
import { firstRect, isDisabled, isVisible, sensitivity } from './visibility';
import { MAX_NAME } from './vocabulary';

/** Where the cursor goes for a key press, and what an approval ring should mark. */
export function focusedTarget(active: Element | null): { point?: { x: number; y: number }; ref?: string } {
  if (!active || active === document.body || active === document.documentElement) return {};
  if (!isVisible(active)) return {};
  const rect = firstRect(active);
  if (rect.width <= 0 || rect.height <= 0) return {};
  // A whole canvas or app surface has focus (a whiteboard, a document): its left edge says nothing about where the
  // key acts, so the arrow stays parked where the last action was instead of jumping there.
  if (rect.width > innerWidth * 0.5 && rect.height > innerHeight * 0.5) return {};
  // Beside where typing starts in a field; the middle of a small control.
  const x = Math.round(rect.left + Math.min(rect.width / 2, 18));
  const y = Math.round(rect.top + rect.height / 2);
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return {};
  const { name } = accessibleName(active);
  return { point: { x, y }, ref: refFor(active, roleOf(active), name, nearestContainer(active)) };
}

/** What pressing a key would do — Enter inside a form is a submission. */
export function keyContext(args: Record<string, unknown>) {
  const active = deepActiveElement();
  const key = String(args.key ?? '');
  // A password, one-time-code or card field: keys that put text there are refused (only a kind, never a value).
  const activeName = active ? accessibleName(active).name : '';
  const sensitive = active ? sensitivity(active, activeName) : null;
  const target = focusedTarget(active);
  const field = sensitive && active && target.ref ? { ref: target.ref, role: roleOf(active), name: clip(activeName, MAX_NAME) } : null;
  const focused = Boolean(active && active !== document.body && active !== document.documentElement);
  const base = { ok: true, docId: state.docId, url: location.href, hidden: pageHidden(), focused, ...target, ...(sensitive ? { sensitive, field } : {}) };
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
export function implicitSubmitForm(el: Element | null): HTMLFormElement | null {
  if (!el || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable) return null;
  return (el as HTMLInputElement).form ?? el.closest('form');
}

export function defaultButton(form: HTMLFormElement): HTMLButtonElement | HTMLInputElement | null {
  return form.querySelector('button[type=submit],button:not([type]),input[type=submit],input[type=image]');
}

export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return editableOf(el) !== null;
  return (el as HTMLElement).isContentEditable === true;
}

/** Focusable in sequential (Tab) order, in composed tree order. */
export function tabbables(): HTMLElement[] {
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

export const SCROLL_KEYS: Record<string, (page: number) => { top?: number; left?: number; to?: 'start' | 'end' }> = {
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
export function pressKey(args: Record<string, unknown>) {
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
  // A printable key typed into an editable: the page's default action is to
  // insert it, which a synthetic key event never does by itself. This is the
  // in-page fallback only; the trusted path types through Chrome.
  if (proceed && !init.altKey && !init.ctrlKey && !init.metaKey && defaultAction === 'none' && isEditable(target)) {
    const insertion = key === 'Space' ? ' ' : (Array.from(key).length === 1 && !/[\u0000-\u001f\u007f]/.test(key) ? key : '');
    if (insertion) {
      const inserted = document.execCommand('insertText', false, insertion);
      if (inserted) defaultAction = 'insertText';
    }
  }
  target.dispatchEvent(new KeyboardEvent('keyup', init));
  return { ok: true, method: 'dom', prevented: !proceed, defaultAction, mutations: state.mutations };
}

export function keyDefault(key: string, target: Element, shift: boolean): string {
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
    const dialog = topModalDialog();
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

export function scroll(args: Record<string, unknown>) {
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
