/**
 * The three E2E lanes, one suite (see docs/TESTING.md).
 *
 * `fast` is what to run before a commit: the cheapest files that still cover
 * targeting, forms, approvals, overlays, uploads and the resolver kinds.
 * Stress, session tabs and debugger detach stay out: they are destructive,
 * timer-bound or both.
 */

export const FAST = new Set([
  'scenarios.e2e.mjs',
  'clickable.e2e.mjs',
  'duplicates.e2e.mjs',
  'resolver.e2e.mjs',
  'wait-kinds.e2e.mjs',
  'dialogs.e2e.mjs',
  'comment-mode.e2e.mjs',
  'upload.e2e.mjs',
  'devlog.e2e.mjs',
]);
