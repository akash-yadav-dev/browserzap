/**
 * "Since you were last here" (0.8.5, tab rule D-0.8-11).
 *
 * The agent keeps its own tab when the person clicks, types or navigates in it.
 * On the agent's next action the result carries a short, value-free note about
 * what changed while it was away: the address and title before/after, whether
 * the document was replaced, how many fields moved between filled and empty,
 * and whether the page was scrolled.
 *
 * Pure so the diff can be unit tested (tests/tab-changes.test.mjs).
 */

import { redactUrl } from '../actions/secret-redact';

export interface TabSnapshot {
  url: string;
  title: string;
  docId: string;
  /** Visible fields that have text. How many, never what. */
  filled: number;
  /** Visible fields that are empty. */
  empty: number;
  scrollX: number;
  scrollY: number;
}

export interface TabChanges {
  urlBefore: string;
  urlAfter: string;
  titleBefore: string;
  titleAfter: string;
  documentChanged: boolean;
  /** Fields that moved between filled and empty (values are never read). */
  fieldsChanged: number;
  scrollChanged: boolean;
  summary: string;
}

const SCROLL_DELTA = 50;

/**
 * What changed between two snapshots, or null when nothing did. Anything the
 * agent should look at again counts: a new document, a different address or
 * title, or a field whose filled state changed. A scroll alone does not: pages
 * scroll themselves (an editor that grows, a feed that loads), refs stay valid,
 * and reporting it blamed the person for what the page did (0.8.5 review).
 * The note says what changed, never who did it — the snapshot cannot tell.
 */
export function diffTabState(before: TabSnapshot | null | undefined, after: TabSnapshot | null | undefined): TabChanges | null {
  if (!before || !after) return null;
  const documentChanged = before.docId !== after.docId;
  const urlChanged = stripHash(before.url) !== stripHash(after.url);
  const titleChanged = before.title !== after.title;
  const fieldsChanged = Math.max(Math.abs(after.filled - before.filled), Math.abs(after.empty - before.empty));
  const scrollChanged = Math.abs(after.scrollX - before.scrollX) > SCROLL_DELTA ||
    Math.abs(after.scrollY - before.scrollY) > SCROLL_DELTA;
  if (!documentChanged && !urlChanged && !titleChanged && !fieldsChanged) return null;

  const parts: string[] = [];
  if (urlChanged) parts.push(`the tab moved from ${short(before.url)} to ${short(after.url)}`);
  else if (documentChanged) parts.push('the page reloaded');
  if (titleChanged) parts.push(`the title changed to "${trim(after.title, 60)}"`);
  if (fieldsChanged) parts.push(`${fieldsChanged} field(s) changed between filled and empty`);
  if (scrollChanged) parts.push('the page was scrolled');
  if (parts.length === 0) parts.push('the tab changed');

  return {
    // An address can carry a credential (an OAuth redirect lands on `?code=…` or `#access_token=…`): the note goes to the
    // agent, so the credential parameters are replaced first (SEC-H6).
    urlBefore: redactUrl(before.url),
    urlAfter: redactUrl(after.url),
    titleBefore: before.title,
    titleAfter: after.title,
    documentChanged,
    fieldsChanged,
    scrollChanged,
    summary: `Since your last action (by the person or the page): ${parts.join('; ')}. Values are not included. Call page_inspect before acting.`,
  };
}

function stripHash(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}

function short(url: string): string {
  if (!url) return '(blank)';
  try {
    const parsed = new URL(url);
    return redactUrl(`${parsed.origin}${parsed.pathname}`);
  } catch {
    return trim(redactUrl(url), 80);
  }
}

function trim(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
