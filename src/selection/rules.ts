/**
 * Selection feature (0.9, backlog E-2): select a given phrase in an editor or field, so formatting shortcuts (Ctrl+B),
 * an editor's link button or a replacement can act on it. Pure rules; the page side is engine.ts, the action
 * actions.ts.
 */

/** Where the `occurrence`-th match of `wanted` starts in `haystack` (1-based occurrence), or -1. Exact first, then
 * ignoring case and runs of spaces (an editor may hold a non-breaking space where the agent typed a space). */
export function findOccurrence(haystack: string, wanted: string, occurrence = 1): { start: number; length: number } | null {
  if (!wanted || occurrence < 1) return null;
  const exact = nth(haystack, wanted, occurrence);
  if (exact >= 0) return { start: exact, length: wanted.length };
  // Loose: same characters, case and space kinds ignored, positions kept 1:1 (only same-length substitutions).
  const fold = (s: string) => s.replace(/[   ]/g, ' ').toLowerCase();
  const loose = nth(fold(haystack), fold(wanted), occurrence);
  return loose >= 0 ? { start: loose, length: wanted.length } : null;
}

function nth(haystack: string, wanted: string, occurrence: number): number {
  let from = 0;
  for (let i = 1; ; i += 1) {
    const at = haystack.indexOf(wanted, from);
    if (at < 0) return -1;
    if (i === occurrence) return at;
    from = at + 1;
  }
}

/** Two selections hold the same text when they match after spaces are normalised. */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/[\s ]+/g, ' ').trim();
  return norm(a) === norm(b);
}
