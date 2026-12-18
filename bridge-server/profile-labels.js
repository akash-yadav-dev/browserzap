'use strict';

/**
 * Stable names for connected browser profiles, kept per extension install id.
 *
 * An unnamed profile gets "Profile N" once and keeps it across reconnects and bridge restarts; the number is
 * never handed to another install. A rename changes only that install. Names live in `profiles.json` in the
 * config folder (no page data, only id → label, other names and when it was last seen). Without a file (tests)
 * they live in memory.
 *
 * 0.9.1 (B1): an entry also keeps `aliases` — up to 5 other names the person uses for that profile ("work",
 * "office"), so a profile can be found by the person's own words instead of asking. A file written by an older
 * bridge has no aliases and loads unchanged; the field is only written once an install has some.
 */

const fs = require('fs');

const MAX_ENTRIES = 50;
/** Other names per profile (B1: "up to 5, 32 characters each"). */
const MAX_ALIASES = 5;
const MAX_ALIAS_LENGTH = 32;

/** A name as a person says it: lower case, one space between words, no ends. */
function normaliseName(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The form two names are compared in: no case and no spacing at all, so "work profile", "Work Profile" and
 * "workprofile" are one name.
 */
function nameKey(value) {
  return normaliseName(value).replace(/\s+/g, '');
}

/**
 * Other names as they are stored: trimmed, one space between words, no duplicates (compared as `nameKey`), at
 * most MAX_ALIAS_LENGTH characters each and at most MAX_ALIASES of them.
 */
function cleanAliases(aliases) {
  const out = [];
  if (!Array.isArray(aliases)) return out;
  for (const raw of aliases) {
    if (typeof raw !== 'string') continue;
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_ALIAS_LENGTH);
    if (!name || out.some((seen) => nameKey(seen) === nameKey(name))) continue;
    out.push(name);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

function createProfileLabels(file = null) {
  // No prototype: an install id is whatever a client sends in its hello, so "__proto__", "constructor" and "toString" must
  // be ordinary keys, never the object's own machinery (SEC-M2). Applies to what is loaded from the file as well.
  /** @type {Record<string, { label: string, custom: boolean, number?: number, seen: number, aliases?: string[] }>} */
  const entries = Object.create(null);
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, entry] of Object.entries(parsed)) {
          if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.label === 'string') entries[id] = entry;
        }
      }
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
      // Written beside the file and renamed over it: a crash mid-write leaves the old names, not half a file (SEC-M12).
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      /* names still work for this run */
    }
  }

  function nextNumber() {
    let max = 0;
    for (const entry of Object.values(entries)) if (typeof entry.number === 'number' && entry.number > max) max = entry.number;
    return max + 1;
  }

  /** The other names of an install, always a fresh array an older file simply has none of. */
  function aliasesOf(id) {
    return cleanAliases(entries[id]?.aliases);
  }

  return {
    /** The name for an install that just connected: what it sent, else what it had, else a new "Profile N". */
    connect(id, sentLabel) {
      const entry = entries[id];
      if (sentLabel) {
        // A named install takes no number: "Profile N" counts unnamed ones. It keeps one it already had.
        entries[id] = { ...entry, label: sentLabel, custom: true, seen: Date.now() };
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
      entries[id] = { ...entries[id], label, custom: true, seen: Date.now() };
      save();
      return label;
    },
    /** The person cleared the name: back to this install's own "Profile N". Its other names stay. */
    reset(id) {
      const number = entries[id]?.number ?? nextNumber();
      entries[id] = { ...entries[id], label: `Profile ${number}`, custom: false, number, seen: Date.now() };
      save();
      return entries[id].label;
    },
    get(id) {
      return entries[id]?.label ?? null;
    },
    /** The other names this install answers to (B1). Never changes any other entry. */
    getAliases(id) {
      return aliasesOf(id);
    },
    /**
     * Replace this install's other names (B1). Cleaned to MAX_ALIASES of MAX_ALIAS_LENGTH characters,
     * duplicates dropped; an empty list forgets them, and the entry then looks as it did before 0.9.1.
     * An install that never connected is not remembered by an alias alone.
     */
    setAliases(id, aliases) {
      const entry = entries[id];
      if (!entry) return [];
      const cleaned = cleanAliases(aliases);
      if (cleaned.length) entry.aliases = cleaned;
      else delete entry.aliases;
      entry.seen = Date.now();
      save();
      return cleaned;
    },
    /**
     * Every install this bridge remembers — connected now or not — so a caller can tell "not installed" from
     * "installed, not connected" (A2). Most recently seen first.
     */
    known() {
      return Object.entries(entries)
        .map(([id, entry]) => ({ id, label: entry.label, aliases: aliasesOf(id), seen: entry.seen }))
        .sort((a, b) => b.seen - a.seen);
    },
  };
}

module.exports = { createProfileLabels, cleanAliases, normaliseName, nameKey, MAX_ALIASES, MAX_ALIAS_LENGTH, MAX_ENTRIES };
