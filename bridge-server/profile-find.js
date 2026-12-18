/**
 * Find across profiles (0.9.1): the rules behind `browser_profile_probe { url, find, select }`.
 *
 * An agent that does not know which Chrome profile holds a site, a project or a document asks BrowserZap to look in
 * every connected profile at once. Each profile opens the URL in a background tab, reads only whether it is signed
 * in and whether `find` is the name of a link, button, heading or list item there, and closes the tab. Nothing is
 * clicked or typed, and no page text or name leaves another profile: only a verdict, "exact" / "partial" / "none"
 * and counts.
 *
 * This file is the pure part (no I/O except the hint store's own file), unit-tested in tests/profile-find.test.mjs:
 *   - checkFind / probeUrlRisk   what may be searched, and which addresses are never opened (opening them acts);
 *   - decideFind                 which profile the results point to, and when the person must choose;
 *   - createRateLimiter          searches per session, so `find` cannot become a yes/no oracle on another account;
 *   - createHintStore            "dash.cloudflare.com was in work": site → profile only, 30 days, can be forgotten.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const FIND_MIN = 3;
const FIND_MAX = 100;
/** Searches one MCP session may run in a rolling window. */
const RATE_MAX = 6;
const RATE_WINDOW_MS = 10 * 60 * 1000;
/** How long a remembered "site → profile" answer is trusted before a full search runs again. */
const HINT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const HINT_MAX = 200;

/** `find` as compared: 3–100 characters, spacing collapsed. Returns { ok, find } or { ok: false, message }. */
function checkFind(raw) {
  if (raw === undefined) return { ok: true, find: null };
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (text.length < FIND_MIN || text.length > FIND_MAX) {
    return { ok: false, message: `find must be ${FIND_MIN} to ${FIND_MAX} characters: the name of a project, account or document as the site shows it.` };
  }
  return { ok: true, find: text };
}

/** Path words whose page acts on a GET: logging out, unsubscribing, confirming, one-time links. */
const ACTION_PATH = /(^|[/_.-])(log-?out|sign-?out|logoff|unsubscribe|delete|remove|destroy|confirm|verify|verification|activate|approve|accept|magic|one-?time|reset|revoke|cancel)([/_.?-]|$)/i;
/** Query names that carry a credential or a one-time code: opening such a URL spends it. */
const SECRET_QUERY = /^(code|token|access_?token|id_?token|auth|key|sig|signature|ticket|otp|nonce|password|secret|magic)$/i;

/** Why this URL is never opened in another profile, or null when it may be. */
function probeUrlRisk(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return 'it is not a valid URL'; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'only http(s) pages can be searched';
  if (parsed.username || parsed.password) return 'it carries a user name or password';
  if (ACTION_PATH.test(parsed.pathname)) return 'opening it may act (log out, unsubscribe, confirm, delete…)';
  for (const name of parsed.searchParams.keys()) {
    if (SECRET_QUERY.test(name) || /token|secret|password|signature/i.test(name)) return `its query carries "${name}", which opening the page could spend`;
  }
  return null;
}

/**
 * Where the results point. `results` are the per-profile answers the bridge collected
 * ({ profile: { id, label }, ok, classification, found }). Returns:
 *   { action: 'select', profile }         exactly one profile has an exact match
 *   { action: 'ask', profiles, reason }   two or more have it: the person chooses
 *   { action: 'report', reason }          partial matches only, nothing found, or nothing readable
 */
function decideFind(results, { find }) {
  const read = results.filter((r) => r.ok);
  if (!find) {
    const signedIn = read.filter((r) => r.classification === 'signedIn');
    if (signedIn.length === 1) return { action: 'select', profile: signedIn[0].profile, reason: 'the only profile signed in' };
    if (signedIn.length > 1) return { action: 'ask', profiles: signedIn.map((r) => r.profile), reason: 'more than one profile is signed in' };
    if (read.some((r) => r.classification === 'unknown')) return { action: 'report', reason: 'it could not be told whether a profile is signed in (no sign-in or account control showed in time)' };
    return { action: 'report', reason: read.length ? 'no profile looks signed in' : 'no profile could be read' };
  }
  const exact = read.filter((r) => r.found === 'exact');
  if (exact.length === 1) return { action: 'select', profile: exact[0].profile, reason: `"${find}" is only in this profile` };
  if (exact.length > 1) return { action: 'ask', profiles: exact.map((r) => r.profile), reason: `"${find}" is in more than one profile` };
  const partial = read.filter((r) => r.found === 'partial');
  if (partial.length) {
    return { action: 'report', reason: `nothing is named exactly "${find}"; a longer name contains it in ${partial.map((r) => `"${r.profile.label}"`).join(', ')}` };
  }
  if (read.some((r) => r.classification === 'signedIn')) {
    return { action: 'report', reason: `"${find}" is not on this page in any profile that is signed in; try the page that lists it` };
  }
  if (read.some((r) => r.classification === 'unknown')) {
    return { action: 'report', reason: `"${find}" was not found, and it could not be told whether ${read.filter((r) => r.classification === 'unknown').map((r) => `"${r.profile.label}"`).join(', ')} is signed in (the page showed no sign-in or account control in time)` };
  }
  return { action: 'report', reason: read.length ? 'no profile is signed in on this site' : 'no profile could be read' };
}

/** At most `max` searches per `windowMs`. `take()` returns null when allowed, or the ms until the next one is. */
function createRateLimiter({ max = RATE_MAX, windowMs = RATE_WINDOW_MS, now = Date.now } = {}) {
  const times = [];
  return {
    take() {
      const at = now();
      while (times.length && at - times[0] >= windowMs) times.shift();
      if (times.length >= max) return windowMs - (at - times[0]);
      times.push(at);
      return null;
    },
  };
}

/**
 * "This site was found in that profile": origin → { profileId, label, at }. The text searched for is never stored,
 * so the file says which account a site lives in, not what was looked for. Unreadable or expired entries are ignored.
 */
function createHintStore({ file, now = Date.now, ttlMs = HINT_TTL_MS } = {}) {
  const read = () => {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  };
  const write = (data) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* a hint that cannot be saved only costs a full search next time */ }
  };
  return {
    get(origin) {
      const data = read();
      const entry = Object.hasOwn(data, origin) ? data[origin] : null;
      if (!entry || typeof entry.profileId !== 'string' || !Number.isFinite(entry.at)) return null;
      return now() - entry.at > ttlMs ? null : entry;
    },
    remember(origin, profile) {
      const data = read();
      data[origin] = { profileId: profile.id, label: profile.label, at: now() };
      // Bounded: the oldest go first.
      const keys = Object.keys(data).sort((a, b) => (data[b].at ?? 0) - (data[a].at ?? 0));
      for (const key of keys.slice(HINT_MAX)) delete data[key];
      write(data);
    },
    forget(origin) {
      const data = read();
      if (Object.hasOwn(data, origin)) { delete data[origin]; write(data); }
    },
    clear() {
      try { fs.rmSync(file, { force: true }); } catch { /* already gone */ }
    },
    list() {
      const data = read();
      return Object.entries(data)
        .filter(([, e]) => e && Number.isFinite(e.at) && now() - e.at <= ttlMs)
        .map(([origin, e]) => ({ origin, label: e.label, at: e.at }));
    },
  };
}

module.exports = {
  FIND_MIN, FIND_MAX, RATE_MAX, RATE_WINDOW_MS, HINT_TTL_MS,
  checkFind, probeUrlRisk, decideFind, createRateLimiter, createHintStore,
};
