/**
 * A help topic can mention an action. Require both an explanatory question and
 * a concrete disclosure or local heading destination. Never exempt a control
 * just because it has aria-expanded or a question mark.
 */
const HELP_QUESTION = /^(?:how|why|when|where|what|which|can (?:i|we)|do (?:i|we)|is (?:it|there))\b[^?!]*\?$/iu;
const HEADING = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
const GUARDED = 'dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]';

export function isHelpDisclosure(el: Element, role: string, name: string): boolean {
  if ((role !== 'button' && role !== 'link') || !HELP_QUESTION.test(name)) return false;
  if (el.closest(GUARDED) || el.matches('[aria-haspopup],[command],[commandfor],[popovertarget],[formaction],[formmethod],[aria-pressed]')) return false;

  if (el instanceof HTMLAnchorElement) {
    if (role !== 'link' || !el.getAttribute('href')?.startsWith('#') || el.matches('[download],[ping],[target]')) return false;
    const destination = new URL(el.href);
    const id = destination.hash.slice(1);
    destination.hash = '';
    return !!id && destination.href === location.href.split('#')[0] && document.getElementById(id)?.matches(HEADING) === true;
  }

  if (role !== 'button') return false;
  if (el.tagName === 'SUMMARY') {
    return el.parentElement instanceof HTMLDetailsElement && el.parentElement.querySelector(':scope > summary') === el;
  }
  if (!(el instanceof HTMLButtonElement) || el.type === 'reset' || (el.type === 'submit' && el.form)) return false;
  const expanded = el.getAttribute('aria-expanded');
  const id = el.getAttribute('aria-controls');
  if (!id || /\s/.test(id) || (expanded !== 'true' && expanded !== 'false')) return false;
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return false;
  const panel = root.getElementById(id);
  if (!panel || panel.contains(el) || el.contains(panel) || !panel.matches('div,section,article,p,dd')) return false;
  if (panel.matches('[role]:not([role="region"]):not([role="group"]),[popover]')) return false;
  // A heading alone cannot overrule an explicit link to a different trigger.
  const labelledBy = panel.getAttribute('aria-labelledby');
  if (labelledBy !== null && (!el.id || labelledBy.trim() !== el.id || root.getElementById(el.id) !== el)) return false;
  const hidden = panel.getAttribute('aria-hidden');
  const state = panel.getAttribute('data-state');
  if (expanded === 'false') {
    if (hidden === 'false' || state === 'open' || !(panel.hidden || hidden === 'true' || state === 'closed')) return false;
  } else if (panel.hidden || hidden === 'true' || state === 'closed') return false;
  return !!el.parentElement?.matches(HEADING) || labelledBy !== null;
}
