/**
 * Page engine: when does a document look like the site's own error page?
 *
 * The first real-site bulk run (docs/design/SITE_SETTLE_AND_ERROR_RECOVERY.md)
 * landed on a React admin app's in-app 500 page: an h1 "500", "Error" and
 * "Looks like we have encounted an error." The click that caused it reported
 * "the page changed", so the run carried on against a page that could not work.
 *
 * The rules are deliberately conservative: a bare "500" in a price or a table
 * cell is not an error page. A status or a known phrase counts only in the
 * page's main heading (h1/h2), and a phrase in the body counts only with a 5xx
 * response from the page's own last XHR/fetch. The decision is pure so
 * tests/site-error-rules.test.mjs can pin it down; the DOM adapter and the
 * engine operation live in site-error.ts.
 */
export interface SiteErrorHeading {
  level: number;
  text: string;
}

export interface SiteErrorFacts {
  /** Visible headings of the page, in document order. */
  headings: SiteErrorHeading[];
  /**
   * Visible text of the main content, clipped. A function when reading it is costly: it is called only when a body
   * phrase can matter (`network5xx`), never for the headings.
   */
  text: string | (() => string);
  /** The page's most recent XHR/fetch answered 5xx (from the service worker's network tracker). */
  network5xx?: boolean;
}

export interface SiteErrorSignal {
  /** The HTTP status the page is showing, when it states one. */
  status: number | null;
  /** The heading or the known phrase that matched. Never arbitrary page text. */
  text: string;
}

/** Statuses a site shows on its own error page. Anything else is not a signal. */
export const ERROR_STATUSES: readonly number[] = [404, 500, 502, 503, 504];

export const ERROR_PHRASES: readonly RegExp[] = [
  /\bsomething went wrong\b/,
  /\b(?:we(?:'ve| have) )?encountered an error\b/,
  /\binternal server error\b/,
  /\bservice (?:temporarily )?unavailable\b/,
  /\b(?:an )?unexpected error (?:has )?occurred\b/,
  /\ban error occurred\b/,
  /\bthis page (?:isn'?t|is not) working\b/,
  /\bpage not found\b/,
];

/** Only the main heading of a page says what the page is; an FAQ's h3 does not. */
const MAX_HEADING_LEVEL = 2;
const MAX_HEADINGS = 2;
const MAX_SIGNAL_CHARS = 120;

/** "500", "Error 500", "500 Internal Server Error", "HTTP 502" — but never "5000". */
const STATUS_IN_HEADING = /^(?:error\s+|http\s+)?(\d{3})(?!\d)/;
/** A heading that is only the number. A price tier could be an h2 "500"; an h1 is what the page is. */
const BARE_STATUS = /^(?:error\s+|http\s+)?\d{3}\s*$/;

function statusIn(text: string): number | null {
  const match = text.trim().toLowerCase().match(STATUS_IN_HEADING);
  if (!match) return null;
  const status = Number(match[1]);
  return ERROR_STATUSES.includes(status) ? status : null;
}

/** The phrases as one expression, compiled once (it ran for every heading and the body on every snapshot). */
const ANY_PHRASE = new RegExp(ERROR_PHRASES.map((re) => re.source).join('|'));

function phraseIn(text: string): string | null {
  const found = text.toLowerCase().match(ANY_PHRASE);
  return found ? found[0].slice(0, MAX_SIGNAL_CHARS) : null;
}

/**
 * The site's own error page, or null. A heading-level status or phrase is
 * enough on its own; a phrase in the body needs a 5xx from the page's own
 * request as well.
 */
export function detectSiteError(facts: SiteErrorFacts): SiteErrorSignal | null {
  const headings = facts.headings
    .filter((h) => h.level <= MAX_HEADING_LEVEL && h.text.trim())
    .slice(0, MAX_HEADINGS);

  for (const heading of headings) {
    const status = statusIn(heading.text);
    if (status === null) continue;
    if (heading.level > 1 && BARE_STATUS.test(heading.text.trim())) continue;
    return { status, text: heading.text.trim().slice(0, MAX_SIGNAL_CHARS) };
  }
  for (const heading of headings) {
    const phrase = phraseIn(heading.text);
    if (phrase) return { status: null, text: phrase };
  }
  // The body only counts with a 5xx from the page's own request: without one, its text is never read.
  if (!facts.network5xx) return null;
  const phrase = phraseIn(typeof facts.text === 'function' ? facts.text() : facts.text);
  return phrase ? { status: null, text: phrase } : null;
}
