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
  const headings = Array.from(document.querySelectorAll('h1,h2'))
    .filter((h) => isVisible(h))
    .slice(0, MAX_HEADINGS)
    .map((h) => ({ level: Number(h.tagName[1]), text: clip(clean(textOf(h)), 120) }));
  return detectSiteError({
    headings,
    text: clean(main.innerText ?? '').slice(0, MAX_MAIN_TEXT),
    network5xx,
  });
}

/** Engine operation: just the error-page state, for one check after an action. */
export function siteError(args: Record<string, unknown>) {
  return { ok: true, docId: state.docId, siteError: siteErrorOf(args.network5xx === true) };
}
