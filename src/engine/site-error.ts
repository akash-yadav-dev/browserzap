/**
 * Page engine: the site's own error page as the page shows it.
 *
 * The rule itself is pure (site-error-rules.ts); this is the DOM adapter and
 * one cheap engine operation the service worker calls after a click, a
 * navigation or a failed wait (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md).
 */

import type { SiteError } from '../types/engine';
import { clean, clip, textOf } from './dom';
import { detectSiteError } from './site-error-rules';
import { state } from './state';
import { isVisible } from './visibility';

/** Enough of the main content to find a known phrase; the page itself is never returned. */
const MAX_MAIN_TEXT = 4000;
const MAX_HEADINGS = 2;

export function siteErrorOf(network5xx: boolean): SiteError | null {
  const main = (document.querySelector('main') ?? document.body) as HTMLElement | null;
  if (!main) return null;
  const headings: Array<{ level: number; text: string }> = [];
  for (const h of document.querySelectorAll('h1,h2')) {
    if (headings.length >= MAX_HEADINGS) break;
    if (isVisible(h)) headings.push({ level: Number(h.tagName[1]), text: clip(clean(textOf(h)), 120) });
  }
  return detectSiteError({
    headings,
    // Only read when a 5xx makes a body phrase count (every snapshot calls this, almost always without one).
    text: () => clean(visibleTextUpTo(main, MAX_MAIN_TEXT)).slice(0, MAX_MAIN_TEXT),
    network5xx,
  });
}

const SKIP_TEXT_OF = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/**
 * The first `max` characters of the visible text under `root` (perf wave 1, A12 / audit F8). `innerText` of the whole
 * main region laid out and copied all of it, to keep 4 000 characters; this walks text nodes in order and stops there.
 * Hidden text is skipped like innerText skips it (a hidden error template must not count), one visibility check per
 * parent element.
 */
function visibleTextUpTo(root: Element, max: number): string {
  const parts: string[] = [];
  let length = 0;
  const shown = new Map<Element, boolean>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && length < max; node = walker.nextNode()) {
    const text = node.nodeValue;
    const parent = node.parentElement;
    if (!text || !text.trim() || !parent || SKIP_TEXT_OF.has(parent.tagName)) continue;
    let visible = shown.get(parent);
    if (visible === undefined) {
      visible = typeof parent.checkVisibility === 'function' ? parent.checkVisibility() : isVisible(parent);
      shown.set(parent, visible);
    }
    if (!visible) continue;
    parts.push(text);
    length += text.length + 1;
  }
  return parts.join(' ');
}

/** Engine operation: just the error-page state, for one check after an action. */
export function siteError(args: Record<string, unknown>) {
  return { ok: true, docId: state.docId, siteError: siteErrorOf(args.network5xx === true) };
}
