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
  'resolvers.e2e.mjs',
  'misc.e2e.mjs',
  'comment-mode.e2e.mjs',
  'upload.e2e.mjs',
  'pointer.e2e.mjs',
  'press-safety.e2e.mjs',
  'person-wait.e2e.mjs',
  'look-and-mode.e2e.mjs',
  'selection.e2e.mjs',
]);

/**
 * Files that must not share the machine with another file (docs/TESTING.md, "Parallel files"). They run after the
 * parallel part, one at a time, whatever the worker count. Nothing is here because of shared ports or folders (every
 * stack has its own); each entry is a measured memory or timing reason.
 *
 *   many-tabs  50 open tabs (66 Chromium processes, 1.6 GB of free memory at its peak, about twice an ordinary file)
 *              and a 15 s bound on how fast the agent works among them.
 */
export const SERIAL = new Set([
  'many-tabs.e2e.mjs',
]);

/**
 * Seconds per file from single-worker runs (4a baseline and 4b-2 after-merge numbers). Used only to start the longest
 * files first when files run side by side; a stale number costs balance, never correctness.
 */
export const COST_S = {
  'scenarios.e2e.mjs': 321,
  'slow-server.e2e.mjs': 106,
  'hit-guard.e2e.mjs': 112,
  'concurrent-agents.e2e.mjs': 102,
  'press-unseen.e2e.mjs': 94,
  'input-fidelity.e2e.mjs': 89,
  'request-holds.e2e.mjs': 82,
  'session-tabs.e2e.mjs': 80,
  'upload.e2e.mjs': 79,
  'panel.e2e.mjs': 65,
  'debug-tools.e2e.mjs': 63,
  'resolvers.e2e.mjs': 57,
  'duplicates.e2e.mjs': 54,
  'change-report.e2e.mjs': 53,
  'stress.e2e.mjs': 53,
  'debugger-detach.e2e.mjs': 53,
  'unattended.e2e.mjs': 51,
  'finished-note.e2e.mjs': 51,
  'clickable.e2e.mjs': 48,
  'chat-live.e2e.mjs': 44,
  'misc.e2e.mjs': 38,
  'call-cancel.e2e.mjs': 37,
  'reliability.e2e.mjs': 36,
  'many-tabs.e2e.mjs': 32,
  'slow.e2e.mjs': 28,
  'workflows.e2e.mjs': 24,
  'selection.e2e.mjs': 23,
  'comment-mode.e2e.mjs': 22,
  'call-ids.e2e.mjs': 22,
  'press-safety.e2e.mjs': 21,
  'person-wait.e2e.mjs': 48,
  'look-and-mode.e2e.mjs': 30,
  'pointer.e2e.mjs': 20,
  'chat-history.e2e.mjs': 15,
  'responsive.e2e.mjs': 13,
  'trace.e2e.mjs': 10,
};
