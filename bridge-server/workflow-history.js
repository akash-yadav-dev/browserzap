/**
 * BrowserZap — run history: how long each step of a workflow usually takes and
 * what blocked it (docs/WORKFLOWS.md, audit AU-09, resolvers 0.6.0).
 *
 * Numbers and blocker ids only, never values, targets or page content, in
 * <config dir>/workflow-history/<name>.json. Best effort: a failed write only
 * costs the tuning. No module-level state; each runHistory() call holds its own
 * data and the caller decides when to save().
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { configDir } = require('./secret');
const { promotable } = require('./resolvers');
const { checkName } = require('./workflow-schema');
const { writeAtomic } = require('./workflow-store');

/** Durations kept per step for learning how fast a site is (run history). */
const HISTORY_RUNS = 20;
/** Step-profile thresholds (0.6.0): learn after this many runs, promote a blocker seen this often, demote one never cleared. */
const PROFILE_MIN_RUNS = 3;
const PROFILE_PROMOTE_RATE = 0.6;
const PROFILE_DEMOTE_MISSES = 3;
/** How many runs the promotion rule looks at: a blocker that stops happening stops being promoted (A6-07). */
const PROFILE_WINDOW_RUNS = 10;

// ─── Run history (how fast each step usually is) ─────────────────────────────

function historyFile(name) {
  checkName(name);
  return path.join(configDir(), 'workflow-history', `${name}.json`);
}

/**
 * How long each step of a workflow took in its last successful runs: numbers
 * only, never values or page content. Kept per workflow version; a new
 * version starts afresh. Used to give a slow site's steps more room and to
 * flag a step that got much slower (audit AU-09).
 */
function runHistory(wf) {
  let data = { version: wf.version, steps: {} };
  try {
    const stored = JSON.parse(fs.readFileSync(historyFile(wf.name), 'utf8'));
    if (stored?.version === wf.version && stored.steps && typeof stored.steps === 'object') data = stored;
  } catch { /* no history yet */ }
  return {
    /** The 95th-percentile duration of a step, once it has run at least three times. */
    typicalMs(index) {
      return p95(profileOf(data, index).ms);
    },
    record(index, ms) {
      const profile = profileOf(data, index);
      profile.ms.push(Math.max(0, Math.round(ms)));
      writeProfile(data, index, profile);
    },
    /**
     * What this step learned (0.6.0): a learned budget, a blocker frequent
     * enough to wait for before acting, and blockers that never cleared. Ids,
     * counts and milliseconds only.
     *
     * Promotion looks at the last PROFILE_WINDOW_RUNS runs (the blockerRuns
     * ring), never at lifetime counts: a blocker that stopped happening is no
     * longer waited for (A6-07).
     */
    profile(index) {
      const profile = profileOf(data, index);
      const runs = profile.ms.length;
      const window = profile.blockerRuns.slice(-PROFILE_WINDOW_RUNS);
      const recent = {};
      for (const id of window) if (id) recent[id] = (recent[id] ?? 0) + 1;
      const blockers = {};
      let promotedId = null;
      const demoted = [];
      for (const [id, raw] of Object.entries(profile.blockers)) {
        const seen = Number(raw?.seen) || 0;
        const cleared = Number(raw?.cleared) || 0;
        blockers[id] = { seen, cleared, recent: recent[id] ?? 0 };
        if (window.length >= PROFILE_MIN_RUNS && (recent[id] ?? 0) / window.length >= PROFILE_PROMOTE_RATE
          && cleared > 0 && promotable(id) && !promotedId) promotedId = id;
        if (seen >= PROFILE_DEMOTE_MISSES && cleared === 0) demoted.push(id);
      }
      return {
        runs, window: window.length, p95Ms: p95(profile.ms), settleP95Ms: p95(profile.settleMs),
        blockers, promotedId, demoted, outcomes: { ...profile.outcomes },
      };
    },
    /** One step's outcome. Milliseconds and blocker ids; no targets, text or values. */
    recordProfile(index, { settleMs, blocker, cleared, resolved, ok } = {}) {
      const profile = profileOf(data, index);
      if (Number.isFinite(settleMs) && settleMs >= 0) profile.settleMs.push(Math.round(settleMs));
      // One entry per run, even when nothing blocked it: the ring is the
      // denominator of the promotion rate.
      profile.blockerRuns.push(blocker ?? null);
      if (blocker) {
        const entry = profile.blockers[blocker] ?? { seen: 0, cleared: 0 };
        entry.seen += 1;
        if (cleared) entry.cleared += 1;
        profile.blockers[blocker] = { seen: entry.seen, cleared: entry.cleared };
      }
      if (resolved) profile.outcomes.ok_after_resolve += 1;
      else if (ok) profile.outcomes.ok += 1;
      else profile.outcomes.failed += 1;
      writeProfile(data, index, profile);
    },
    save() {
      try {
        writeAtomic(historyFile(wf.name), data);
      } catch { /* best effort: history only tunes timeouts */ }
    },
  };
}

/**
 * A step's stored profile, upgrading the old shapes: an array of durations
 * (0.5.x), or an object without the blockerRuns ring (0.6.0 before A6-07). An
 * old profile loads as empty history for the ring — the durations it holds are
 * still used — never as an error and never by rewriting the workflow.
 */
function profileOf(data, index) {
  const empty = () => ({ ms: [], settleMs: [], blockers: {}, blockerRuns: [], outcomes: { ok: 0, ok_after_resolve: 0, failed: 0 } });
  const raw = data.steps[index];
  if (Array.isArray(raw)) return { ...empty(), ms: raw.filter(Number.isFinite) };
  if (!raw || typeof raw !== 'object') return empty();
  return {
    ms: Array.isArray(raw.ms) ? raw.ms.filter(Number.isFinite) : [],
    settleMs: Array.isArray(raw.settleMs) ? raw.settleMs.filter(Number.isFinite) : [],
    blockers: raw.blockers && typeof raw.blockers === 'object' ? raw.blockers : {},
    blockerRuns: Array.isArray(raw.blockerRuns) ? raw.blockerRuns.filter((id) => id === null || typeof id === 'string') : [],
    outcomes: { ok: 0, ok_after_resolve: 0, failed: 0, ...(raw.outcomes && typeof raw.outcomes === 'object' ? raw.outcomes : {}) },
  };
}

function writeProfile(data, index, profile) {
  data.steps[index] = {
    ms: profile.ms.slice(-HISTORY_RUNS),
    settleMs: profile.settleMs.slice(-HISTORY_RUNS),
    blockers: profile.blockers,
    blockerRuns: profile.blockerRuns.slice(-PROFILE_WINDOW_RUNS),
    outcomes: profile.outcomes,
  };
}

function p95(list) {
  if (list.length < 3) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

module.exports = { runHistory };
