'use strict';

/**
 * Stable names for connected browser profiles, kept per extension install id.
 *
 * An unnamed profile gets "Profile N" once and keeps it across reconnects and bridge restarts; the number is
 * never handed to another install. A rename changes only that install. Names live in `profiles.json` in the
 * config folder (no page data, only id → label). Without a file (tests) they live in memory.
 */

const fs = require('fs');

const MAX_ENTRIES = 50;

function createProfileLabels(file = null) {
  /** @type {Record<string, { label: string, custom: boolean, number?: number, seen: number }>} */
  let entries = {};
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) entries = parsed;
    } catch {
      /* first run or unreadable: start empty */
    }
  }

  function save() {
    const ids = Object.keys(entries);
    if (ids.length > MAX_ENTRIES) {
      ids.sort((a, b) => entries[a].seen - entries[b].seen).slice(0, ids.length - MAX_ENTRIES).forEach((id) => delete entries[id]);
    }
    if (!file) return;
    try {
      fs.writeFileSync(file, JSON.stringify(entries, null, 2), { mode: 0o600 });
    } catch {
      /* names still work for this run */
    }
  }

  function nextNumber() {
    let max = 0;
    for (const entry of Object.values(entries)) if (typeof entry.number === 'number' && entry.number > max) max = entry.number;
    return max + 1;
  }

  return {
    /** The name for an install that just connected: what it sent, else what it had, else a new "Profile N". */
    connect(id, sentLabel) {
      const entry = entries[id];
      if (sentLabel) {
        // A named install still reserves a number, so clearing the name later gives back its own.
        entries[id] = { ...entry, label: sentLabel, custom: true, number: entry?.number ?? nextNumber(), seen: Date.now() };
      } else if (entry) {
        entry.seen = Date.now();
      } else {
        const number = nextNumber();
        entries[id] = { label: `Profile ${number}`, custom: false, number, seen: Date.now() };
      }
      save();
      return entries[id].label;
    },
    /** The person renamed this install; no other entry changes. */
    rename(id, label) {
      entries[id] = { ...entries[id], label, custom: true, number: entries[id]?.number ?? nextNumber(), seen: Date.now() };
      save();
      return label;
    },
    /** The person cleared the name: back to this install's own "Profile N". */
    reset(id) {
      const number = entries[id]?.number ?? nextNumber();
      entries[id] = { label: `Profile ${number}`, custom: false, number, seen: Date.now() };
      save();
      return entries[id].label;
    },
    get(id) {
      return entries[id]?.label ?? null;
    },
  };
}

module.exports = { createProfileLabels };
