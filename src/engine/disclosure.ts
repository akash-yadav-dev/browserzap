import { isVisible } from './visibility';

/**
 * A help topic can mention an action. Require both an explanatory question and
 * a concrete disclosure or local heading destination. Never exempt a control
 * just because it has aria-expanded or a question mark.
 */
const HELP_QUESTION = /^(?:how|why|when|where|what|which|can (?:i|we)|do (?:i|we)|is (?:it|there))\b[^?!]*\?$/iu;
const HEADING = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
const GUARDED = 'dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]';

function guarded(el: Element): boolean {
  return !!el.closest(GUARDED) || el.matches('[aria-haspopup],[command],[commandfor],[popovertarget],[formaction],[formmethod],[aria-pressed]');
}

export function isHelpDisclosure(el: Element, role: string, name: string): boolean {
  if ((role !== 'button' && role !== 'link') || !HELP_QUESTION.test(name)) return false;
  if (guarded(el)) return false;

  if (el instanceof HTMLAnchorElement) {
    if (role !== 'link' || !el.getAttribute('href')?.startsWith('#') || el.matches('[download],[ping],[target]')) return false;
    const destination = new URL(el.href);
    const id = destination.hash.slice(1);
    destination.hash = '';
    return !!id && destination.href === location.href.split('#')[0] && document.getElementById(id)?.matches(HEADING) === true;
  }

  return role === 'button' && disclosurePanel(el) !== null;
}

function disclosurePanel(el: Element): HTMLElement | null {
  if (el.tagName === 'SUMMARY') {
    return el.parentElement instanceof HTMLDetailsElement && el.parentElement.querySelector(':scope > summary') === el ? el.parentElement : null;
  }
  if (!(el instanceof HTMLButtonElement) || el.type === 'reset' || (el.type === 'submit' && el.form)) return null;
  const expanded = el.getAttribute('aria-expanded');
  const id = el.getAttribute('aria-controls');
  if (!id || /\s/.test(id) || (expanded !== 'true' && expanded !== 'false')) return null;
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return null;
  const panel = root.getElementById(id);
  if (!panel || panel.contains(el) || el.contains(panel) || !panel.matches('div,section,article,p,dd')) return null;
  if (panel.matches('[role]:not([role="region"]):not([role="group"]),[popover]')) return null;
  // A heading alone cannot overrule an explicit link to a different trigger.
  const labelledBy = panel.getAttribute('aria-labelledby');
  if (labelledBy !== null && (!el.id || labelledBy.trim() !== el.id || root.getElementById(el.id) !== el)) return null;
  const hidden = panel.getAttribute('aria-hidden');
  const state = panel.getAttribute('data-state');
  if (expanded === 'false') {
    if (hidden === 'false' || state === 'open' || !(panel.hidden || hidden === 'true' || state === 'closed')) return null;
  } else if (panel.hidden || hidden === 'true' || state === 'closed') return null;
  return el.parentElement?.matches(HEADING) || labelledBy !== null ? panel : null;
}

// Isolated-world identity: a replacement with the same id is not the panel that was clicked.
const disclosures = new WeakMap<Element, { panel: WeakRef<HTMLElement>; expanded: boolean; token: number }>();
let sequence = 0;

function expandedState(panel: HTMLElement, el: Element): boolean | undefined {
  if (panel instanceof HTMLDetailsElement) return panel.open;
  const expanded = el.getAttribute('aria-expanded') === 'true';
  if (el.getAttribute('aria-busy') === 'true' || panel.getAttribute('aria-busy') === 'true') return;
  if (isVisible(panel) !== expanded || (expanded && !panel.textContent?.trim())) return;
  return expanded;
}

export function rememberDisclosure(el: Element): number | undefined {
  if (el.tagName !== 'SUMMARY' && !el.hasAttribute('aria-expanded')) return;
  if (guarded(el) || el.closest('a[href],form') || (el instanceof HTMLButtonElement && el.form)) return;
  const panel = disclosurePanel(el);
  if (!panel) return;
  const expanded = expandedState(panel, el);
  if (expanded === undefined) return;
  disclosures.set(el, { panel: new WeakRef(panel), expanded, token: ++sequence });
  return sequence;
}

export function changedDisclosure(el: Element, token: number): boolean | string {
  const saved = disclosures.get(el);
  if (saved?.token !== token || guarded(el) || el.closest('a[href],form') || (el instanceof HTMLButtonElement && el.form)) return 'trigger-changed';
  const panel = disclosurePanel(el);
  if (!panel) return 'panel-unlinked';
  if (panel !== saved.panel.deref()) return 'panel-replaced';
  const expanded = expandedState(panel, el);
  if (expanded === undefined) return 'panel-not-ready';
  return expanded !== saved.expanded ? expanded : 'state-unchanged';
}
