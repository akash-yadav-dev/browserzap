'use strict';

/**
 * BrowserZap — the profile side of the bridge.
 *
 * Every Chrome profile has its own copy of the extension and connects once (docs/MULTI_PROFILE.md). This module owns
 * what the bridge knows about those profiles and nothing else: which are connected, their names and aliases, which
 * session acts in which profile, the per-profile questions the bridge asks an extension (info, probe) and the
 * replies to them, and the choice of profile for an agent's call. It was the profile half of `createBridgeServer`
 * (server.js) and moved here unchanged.
 *
 * What stays in server.js, where it can be read in one place: the listener, the loopback / Host / Origin checks, the
 * token and who may pair (this module only records a profile that was accepted), the protocol check, rate and size limits, and the rule that a profile answers only
 * for its own calls and sessions (SEC-M1). The router never sees the pairing token (it is not passed in) and has no
 * socket server of its own: it is handed a socket by the connection code and sends through the callbacks it is given.
 *
 * State, one set per `createProfileRouter` call: `profiles`, `socketToProfile`, `anonymousProfiles`, `labels`,
 * `profileActionWaiters`. `agentSessions` is the one Map server.js also holds: this module is the only writer of a
 * session's `profile` (bindSession) and reads its `name` and `acted`.
 */

const { WebSocket } = require('ws');
const pairing = require('./pairing');
const { createProfileLabels, nameKey } = require('./profile-labels');
const { MAX_PROBE_PROFILES, PROFILE_PROBE_TIMEOUT_MS, PROFILE_ACTION_TIMEOUT_MS } = require('./limits');
const { compareVersions } = require('./extension-version');
const { STORE_EXTENSION_ID } = require('./extension-id');
const { PROTOCOL_VERSION, sanitizeSessionName } = require('./constants');

// Close code sent to the older socket when the same install connects again (protocol 4, docs/MULTI_PROFILE.md).
const CLOSE_REPLACED = 4001;

/**
 * The extension build that answers `profile_action` (0.9.1, B4/B6). The store build can lag npm by a review
 * cycle, so an older one is asked nothing: the bridge answers UNSUPPORTED and the agent says "update
 * BrowserZap in that profile" (ADR-013). Protocol stays 4: the new messages are additive.
 */
const PROFILE_ACTION_MIN_VERSION = '0.9.1';

/**
 * The agent actions every extension build up to 0.9.1 accepts (its AGENT_ACTIONS). A build from perf wave 1 on lists
 * the actions it accepts in its hello (`actions`); a build that sends no list accepts at most these. Such a build
 * drops any other action WITHOUT answering (websocket-bridge.ts isValidAgentMessage), so forwarding one costs the
 * agent its whole deadline: 45 s for browser_close_tab { all: true } (`finish_task`) with the store 0.9.1 build
 * (REALBROWSER-FINDINGS F7). The bridge answers UNSUPPORTED instead. Never add a later action here.
 */
const ACTIONS_UNTIL_0_9_1 = new Set([
  'status', 'inspect', 'navigate', 'click', 'hover', 'fill', 'select_option', 'wait_for',
  'screenshot', 'press_key', 'scroll', 'pause', 'resume',
  'new_tab', 'list_tabs', 'switch_tab', 'close_tab', 'notify', 'upload',
  'console', 'network', 'say', 'viewport', 'measure', 'check',
  'style_apply', 'style_list', 'style_remove', 'drag', 'select_text',
  'request_detail', 'streams', 'har', 'dialogs', 'emulate', 'styles', 'storage',
]);

/** The `actions` list of an extension hello: known action names only, bounded; null when the build sent none. */
function helloActions(hello, validActions) {
  if (!Array.isArray(hello.actions)) return null;
  return new Set(hello.actions.slice(0, 200).filter((a) => typeof a === 'string' && validActions.has(a)));
}

/**
 * Whether that build answers `profile_action` (0.9.1+). A build that reports no version at all is older
 * than 0.9.1: "unknown" is treated as "not supported", because asking it would only time out.
 */
function supportsProfileActions(version) {
  return typeof version === 'string' && version.trim() !== '' && compareVersions(version, PROFILE_ACTION_MIN_VERSION) >= 0;
}

/** Whether that profile's build accepts the action: its own list, or the 0.9.1 set for a build that sent none. */
function extensionAccepts(profile, action) {
  return profile.actions ? profile.actions.has(action) : ACTIONS_UNTIL_0_9_1.has(action);
}

/** A URL without its query, fragment or credentials; null-safe for anything unparsable. */
function originAndPath(value) {
  try {
    const u = new URL(value);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '';
  }
}

/**
 * @param {object} deps
 * @param {Map<string, { ws: WebSocket | null, name: string, profile: string | null, builtIn?: boolean, acted?: boolean, trackProfile?: boolean }>} deps.agentSessions
 *   server.js's session Map, shared by reference. Only `bindSession` writes `profile`.
 * @param {string | null} deps.labelsFile  Where profile names are kept; null keeps them in memory (tests).
 * @param {(msg: string) => void} deps.log
 * @param {(ext: WebSocket | null, msg: object) => void} deps.sendTo
 * @param {(ws: WebSocket, obj: object) => void} deps.safeSend
 * @param {(agentWs: WebSocket, id: string, session: string, message: string, code?: string, data?: object) => void} deps.failAction
 * @param {() => void} deps.flushPending  Called when a profile has connected: queued calls may have a route now.
 * @param {Set<string>} deps.validAgentActions  The actions the bridge knows (an extension's hello is cut to these).
 */
function createProfileRouter({ agentSessions, labelsFile, log, sendTo, safeSend, failAction, flushPending, validAgentActions }) {
  /**
   * Connected browser profiles. Every Chrome profile has its own copy of the
   * extension (its own instance id, tabs and logins), and each may connect
   * once (multi-profile, docs/MULTI_PROFILE.md). The same install reconnecting
   * replaces its own socket. `extensionVersion` is what the extension reported
   * in its hello (WP5); null when it is older and reports nothing.
   * `extensionId` is the Chrome extension id: two different ids connected at
   * once mean two different builds (store + developer), not one profile each (B-05).
   * @type {Map<string, { ws: WebSocket, browser: string, label: string, connectedAt: number, extensionVersion: string | null, extensionId: string | null, actions: Set<string> | null }>}
   */
  const profiles = new Map();
  /** @type {Map<WebSocket, string>} */
  const socketToProfile = new Map();
  let anonymousProfiles = 0;
  // Names per install id, kept on disk so a restart never renumbers profiles (B-05, 0.8 public).
  // Tests that pass their own secret keep names in memory unless they name a file.
  const labels = createProfileLabels(labelsFile);

  const profileSocket = (id) => {
    const p = id ? profiles.get(id) : undefined;
    return p && p.ws.readyState === WebSocket.OPEN ? p.ws : null;
  };

  /**
   * The connected profiles as an agent sees them (A2, A6, B1): `acceptedNames` is every name that profile
   * answers to, `buildId` tells a store build from a developer one, and `supported` says whether
   * browser_profile_info / browser_profile_probe can work in it.
   */
  const profileList = (selected) => [...profiles.entries()].map(([id, p]) => {
    const aliases = labels.getAliases(id);
    return {
      id, label: p.label, browser: p.browser, connectedAt: new Date(p.connectedAt).toISOString(), selected: id === selected,
      // What the build said in its hello; null for a build older than 0.7.0 / 0.8.0.
      extensionVersion: p.extensionVersion ?? null,
      extensionId: p.extensionId ?? null,
      connected: true,
      lastSeenAt: new Date(p.connectedAt).toISOString(),
      buildId: p.extensionId === STORE_EXTENSION_ID ? 'store' : 'dev',
      aliases,
      acceptedNames: [p.label, ...aliases],
      supported: supportsProfileActions(p.extensionVersion),
    };
  });

  /**
   * Profiles that connected before and are not connected now (A2): an agent can say "known, not connected"
   * instead of quietly working in another account. Remembers only what this bridge ever saw, no page data.
   */
  const knownProfiles = () => labels.known()
    .filter((entry) => !profiles.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      aliases: entry.aliases,
      lastSeenAt: new Date(entry.seen).toISOString(),
    }));

  /**
   * The connected profiles a person's words name (B1): id, label or alias, ignoring case and spacing, and a
   * unique part of a name also matches ("work profile", "office"). Every candidate is returned, so the caller
   * can list them instead of guessing.
   *
   * Only connected profiles are ever returned, so a session can never be bound to one that is known and not
   * connected. And a name that belongs exactly to such a profile is not answered by a fuzzy match to a different
   * connected one either: with "Work" connected and "Work laptop" known but closed, "work laptop" must not quietly
   * start acting in "Work". No match here means the caller lists the profiles and says which one to open instead.
   */
  /** "Work laptop" -> ["work", "laptop"]. */
  function nameWords(name) {
    return String(name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  }

  /** Whether `inner` appears as consecutive words of `outer`. */
  function containsRun(outer, inner) {
    if (!inner.length || inner.length > outer.length) return false;
    for (let i = 0; i + inner.length <= outer.length; i++) {
      if (inner.every((word, j) => outer[i + j] === word)) return true;
    }
    return false;
  }

  function matchProfiles(wanted) {
    const key = nameKey(wanted);
    if (!key) return [];
    const exact = [];
    const partial = [];
    const wantedWords = nameWords(wanted);
    for (const [id, p] of profiles) {
      const names = [id, p.label, ...labels.getAliases(id)];
      const keys = names.map(nameKey).filter(Boolean);
      if (keys.includes(key)) {
        exact.push([id, p]);
        continue;
      }
      // Whole words of a name, both ways round: "work profile" finds "Work", and "the work one" finds "Work". Never
      // part of a word: "Profile 12" must not find "Profile 1", nor "home" find "Me" (never guess an account).
      if (names.some((name) => { const w = nameWords(name); return w.length && (containsRun(wantedWords, w) || containsRun(w, wantedWords)); })) {
        partial.push([id, p]);
      }
    }
    if (exact.length) return exact;
    const belongsToClosed = knownProfiles().some((entry) => [entry.label, ...entry.aliases].map(nameKey).includes(key));
    return belongsToClosed ? [] : partial;
  }

  /** "Work" (work, office), "Profile 1" — every name a caller may use, for an error that has to be actionable. */
  const acceptedNamesText = () => {
    const list = profileList(null);
    if (list.length === 0) return 'none';
    return list.map((p) => `"${p.label}"${p.aliases.length ? ` (${p.aliases.join(', ')})` : ''}`).join(', ');
  };

  /** The reply for a name that matches no single connected profile, with the names to use instead. */
  function noUniqueProfile(wanted, session) {
    const match = matchProfiles(wanted);
    const known = knownProfiles();
    const knownNote = known.length
      ? ` Previously connected and not connected now: ${known.map((k) => `"${k.label}"`).join(', ')} — open Chrome with that profile (or its BrowserZap side panel once to pair it).`
      : '';
    return {
      ok: false,
      error: match.length
        ? {
          code: 'TARGET_AMBIGUOUS',
          message: `"${wanted}" matches ${match.length} connected profiles: ${match.map(([, p]) => `"${p.label}"`).join(', ')}. Use one of the accepted names: ${acceptedNamesText()}.`,
        }
        : {
          code: 'INVALID_ARGUMENT',
          message: `No connected profile matches "${wanted}". Accepted names: ${acceptedNamesText()}.${knownNote}`,
        },
      data: {
        profiles: profileList(session?.profile ?? null),
        known,
        // The candidates for an ambiguous name: exactly the names to choose between.
        ...(match.length ? { candidates: match.map(([id, p]) => ({ id, label: p.label, aliases: labels.getAliases(id) })) } : {}),
      },
    };
  }

  /**
   * Replies to profile_action requests, by id (B4, B6). Every entry is bounded and cleared on timeout and on
   * that extension's disconnect, so a build that cannot answer never leaves a caller waiting.
   * @type {Map<string, { ws: WebSocket, resolve: (body: object) => void, timer: NodeJS.Timeout }>}
   */
  const profileActionWaiters = new Map();
  let profileActionSeq = 0;

  /**
   * Ask one profile's extension for something only 0.9.1 can answer (B4, B6), and wait at most timeoutMs.
   * Resolves { ok: true, data } or { ok: false, code, message } — never rejects, so a caller always has an
   * answer it can put in an error envelope.
   *
   * The default is PROFILE_ACTION_TIMEOUT_MS: the extension's own 10 s bound plus a margin (limits.js), so its
   * precise answer — "TIMEOUT, the page did not finish loading" — arrives before this one gives up.
   */
  function askProfile(profileId, action, args = {}, timeoutMs = PROFILE_ACTION_TIMEOUT_MS) {
    const p = profiles.get(profileId);
    if (!p) return Promise.resolve({ ok: false, code: 'INVALID_ARGUMENT', message: 'That Chrome profile is not connected.' });
    if (!supportsProfileActions(p.extensionVersion)) {
      return Promise.resolve({
        ok: false,
        code: 'UNSUPPORTED',
        message: `The BrowserZap extension in "${p.label}" is ${p.extensionVersion ? `${p.extensionVersion}, older than ${PROFILE_ACTION_MIN_VERSION}` : `older than ${PROFILE_ACTION_MIN_VERSION}`} and cannot do ${action}. Update BrowserZap in that profile (chrome://extensions → Update) and try again.`,
      });
    }
    const ext = profileSocket(profileId);
    if (!ext) return Promise.resolve({ ok: false, code: 'BRIDGE_DISCONNECTED', message: `"${p.label}" disconnected from the bridge.` });
    return new Promise((resolve) => {
      const id = `pa-${++profileActionSeq}`;
      const settle = (body) => {
        const waiter = profileActionWaiters.get(id);
        if (!waiter) return;
        profileActionWaiters.delete(id);
        clearTimeout(waiter.timer);
        resolve(body);
      };
      const timer = setTimeout(() => settle({
        ok: false,
        code: 'TIMEOUT',
        message: `"${p.label}" did not answer ${action} within ${Math.round(PROFILE_PROBE_TIMEOUT_MS / 1000)} s. Open its BrowserZap side panel once and try again.`,
      }), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      profileActionWaiters.set(id, { ws: ext, resolve: settle, timer });
      safeSend(ext, { type: 'profile_action', id, action, args });
    });
  }

  /** One profile's answer to browser_profile_probe, with a classification this bridge can reason about (B6). */
  function probeResult(profileId, label, answer, find = null) {
    const profile = { id: profileId, label };
    if (!answer.ok) return { profile, ok: false, code: answer.code, message: answer.message };
    const data = answer.data ?? {};
    // Accept both shapes: the 0.9.1 extension answers `verdict` + `signals[]`; `classification` + `signal` is the
    // bridge's own vocabulary, so either side can be extended without a protocol change.
    const verdict = [data.classification, data.verdict].find((v) => ['signedIn', 'signedOut', 'unknown'].includes(v));
    const signal = typeof data.signal === 'string' && data.signal
      ? data.signal
      : Array.isArray(data.signals) && typeof data.signals[0] === 'string' && data.signals[0]
        ? data.signals.join('; ')
        : 'the extension reported no signal';
    return {
      profile,
      ok: true,
      classification: verdict ?? 'unknown',
      signal,
      // Origin and path only: a redirect's query can carry an OAuth code or a token from another account.
      ...(typeof data.finalUrl === 'string' ? { finalUrl: originAndPath(data.finalUrl) } : {}),
      ...(Number.isFinite(data.elapsedMs) ? { elapsedMs: data.elapsedMs } : {}),
      // find: only a verdict and counts. An extension without find support answers no `found`: "unknown", not "none".
      ...(find ? {
        found: ['exact', 'partial', 'none'].includes(data.found) ? data.found : 'unknown',
        matches: {
          exact: Number.isInteger(data.matches?.exact) ? data.matches.exact : 0,
          partial: Number.isInteger(data.matches?.partial) ? data.matches.partial : 0,
        },
      } : {}),
    };
  }

  /**
   * Every probed profile's answer, in probe order (perf wave 1, B7). It returns before the slowest profile only when
   * the rest cannot change the decision: two profiles that both have `find` exactly (or, without `find`, are both
   * signed in) mean "ask the person" whatever the others say. One match never ends it early — a slower profile could
   * be a second match, and choosing the first to answer would be a guess between accounts (docs/MULTI_PROFILE.md).
   * A profile not waited for is reported as not read, with the reason; its background tab closes on its own.
   */
  function collectProbes(probed, args, find) {
    return new Promise((resolve) => {
      const results = new Array(probed.length).fill(null);
      let left = probed.length;
      let matches = 0;
      let done = false;
      const finish = () => {
        done = true;
        resolve(results.map((r, i) => r ?? {
          profile: { id: probed[i][0], label: probed[i][1].label },
          ok: false,
          code: 'CANCELLED',
          message: 'not waited for: two other profiles already match, so the person chooses either way',
        }));
      };
      if (left === 0) {
        finish();
        return;
      }
      probed.forEach(([profileId, p], i) => {
        askProfile(profileId, 'profile_probe', args).then((answer) => {
          if (done) return;
          const result = probeResult(profileId, p.label, answer, find);
          results[i] = result;
          left -= 1;
          if (result.ok && (find ? result.found === 'exact' : result.classification === 'signedIn')) matches += 1;
          if (left === 0 || matches >= 2) finish();
        });
      });
    });
  }

  /**
   * browser_profile_probe (B6): the same URL read once per connected profile, one at a time, read-only. The
   * extension opens one background tab outside any tab group, reads it, classifies it and closes it; the
   * bridge only collects those answers and says which profile the set points at. At most MAX_PROBE_PROFILES.
   */
  async function probeProfiles(msg, session) {
    const url = typeof msg.url === 'string' ? msg.url.trim() : '';
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return {
        ok: false,
        error: { code: 'INVALID_ARGUMENT', message: 'url must be an http(s) URL, e.g. https://example.com/account.' },
        data: { profiles: profileList(session?.profile ?? null) },
      };
    }
    const wanted = Array.isArray(msg.profiles) ? msg.profiles.filter((name) => typeof name === 'string' && name.trim()) : [];
    let targets = [...profiles.entries()];
    if (wanted.length) {
      targets = [];
      for (const name of wanted) {
        const match = matchProfiles(name);
        if (match.length !== 1) {
          const refusal = noUniqueProfile(name, session);
          return { ok: false, error: refusal.error, data: refusal.data };
        }
        if (!targets.some(([id]) => id === match[0][0])) targets.push(match[0]);
      }
    }
    // One background tab each, all at once: the rest are named rather than silently dropped.
    const notProbed = targets.slice(MAX_PROBE_PROFILES).map(([, p]) => ({
      profile: { label: p.label },
      reason: `at most ${MAX_PROBE_PROFILES} profiles are read in one call; ask again for the rest`,
    }));
    const host = parsed.host;
    const allowedOrigins = Array.isArray(msg.allowedOrigins)
      ? msg.allowedOrigins.filter((origin) => typeof origin === 'string')
      : null;
    const probed = targets.slice(0, MAX_PROBE_PROFILES);
    const find = typeof msg.find === 'string' && msg.find ? msg.find : null;
    // Opened in background tabs outside the session, so it is at least on the record (never the text searched for).
    log(`Profile probe: ${parsed.origin}${find ? ' (find)' : ''} in ${probed.map(([, p]) => p.label).join(', ') || 'no profile'}`);
    const args = { url, ...(allowedOrigins ? { allowedOrigins } : {}), ...(find ? { find } : {}) };
    const results = await collectProbes(probed, args, find);
    if (results.length === 0) {
      // No profile at all is not "choose one" (PROFILE_REQUIRED is about several connected profiles): it is the
      // same problem every other browser call has, and it has the same fix.
      return {
        ok: false,
        error: {
          code: 'EXTENSION_NOT_CONNECTED',
          message: 'No Chrome profile with the BrowserZap extension is connected, so there is nothing to read.',
        },
        data: { profiles: profileList(session?.profile ?? null) },
      };
    }
    const read = results.filter((r) => r.ok);
    // Nothing could be read at all (every build too old, every profile gone): one code the caller can act on,
    // so an old store build answers "update BrowserZap" instead of a probe that reports nothing.
    if (read.length === 0) {
      const first = results[0];
      const same = results.every((r) => r.code === first.code);
      return {
        ok: false,
        error: {
          code: same ? first.code : 'INTERNAL',
          message: results.length === 1 ? first.message : `No profile could be read: ${results.map((r) => `"${r.profile.label}" (${r.message})`).join('; ')}.`,
        },
        data: { url, host, results, notProbed, profiles: profileList(session?.profile ?? null) },
      };
    }
    const signedIn = read.filter((r) => r.classification === 'signedIn');
    let recommendation;
    if (signedIn.length === 1) {
      recommendation = `Only "${signedIn[0].profile.label}" is signed in on ${host}: act in that profile.`;
    } else if (signedIn.length > 1) {
      recommendation = `${signedIn.map((r) => `"${r.profile.label}"`).join(' and ')} are signed in on ${host}: ask the person which account to use.`;
    } else {
      recommendation = `No profile BrowserZap could read looks signed in on ${host}.`;
    }
    return { ok: true, data: { url, host, results, recommendation, notProbed } };
  }

  /**
   * The extension view of the connected profiles, sent on every change so each
   * side panel can warn when two different builds run at once (B-05). An older
   * extension ignores the event, which is why it is additive.
   */
  function broadcastProfiles() {
    const data = { profiles: profileList(null) };
    for (const p of profiles.values()) safeSend(p.ws, { type: 'event', event: 'profiles', data });
    notifyAgentsOfProfiles();
  }

  /**
   * Agents are told how many profiles are connected whenever that may have changed (perf wave 1, F17), so an MCP
   * server need not ask before every call. A count only — no ids or labels — and additive: an older MCP server
   * ignores the event and keeps asking, and session_started says `events: true` so a newer one knows it may rely on it.
   */
  function notifyAgentsOfProfiles() {
    const count = profiles.size;
    for (const s of agentSessions.values()) {
      if (!s.builtIn && s.ws) safeSend(s.ws, { type: 'event', event: 'profiles_changed', data: { count } });
    }
  }

  /**
   * Bind a session to a profile and tell that profile's extension about it
   * (session_start), ending it in the profile it was bound to before.
   */
  function bindSession(sessionId, profileId) {
    const session = agentSessions.get(sessionId);
    if (!session || session.profile === profileId) return;
    if (session.profile) sendTo(profileSocket(session.profile), { type: 'session_end', session: sessionId });
    // A confirmed switch after the first action changes the reconnect destination too.
    if (session.profile && session.trackProfile && session.acted) {
      sendTo(session.ws, { type: 'session_profile', profile: profileId });
    }
    session.profile = profileId;
    sendTo(profileSocket(profileId), { type: 'session_start', session: sessionId, name: session.name });
    log(`Agent "${session.name}" acts in profile "${profiles.get(profileId)?.label}" (session: ${sessionId})`);
  }

  /**
   * Where a session's next message goes: its profile's socket; null while it
   * (or, for an unbound session, any profile) is not connected; 'ambiguous'
   * when several profiles are connected and the session has not chosen.
   */
  function routeFor(sessionId) {
    const session = agentSessions.get(sessionId);
    if (!session) return null;
    if (session.profile) return profileSocket(session.profile);
    const open = [...profiles.keys()].filter((id) => profileSocket(id));
    if (open.length === 0) return null;
    if (open.length > 1) return 'ambiguous';
    bindSession(sessionId, open[0]);
    return profileSocket(open[0]);
  }

  function failAmbiguous(agentWs, msg) {
    failAction(agentWs, msg.id, msg.session,
      `More than one Chrome profile is connected (${acceptedNamesText()}). BrowserZap will not guess which account to act in.`,
      'PROFILE_REQUIRED',
      {
        state: 'failed',
        nextAction: 'If the person named a profile, call browser_list_profiles, match their words to a label or alias and call browser_select_profile. If not, do not ask: call browser_profile_probe { url, find: what you are looking for, select: true } and it picks the profile that has it. Private/Incognito is not a profile.',
        profiles: profileList(null),
        known: knownProfiles(),
      });
  }

  /** Requests an agent makes of the bridge itself (profiles). Answered with { type: 'bridge_reply', id, ok, data | error }. */
  function handleBridgeRequest(ws, sessionId, msg) {
    const reply = (body) => safeSend(ws, { type: 'bridge_reply', id: msg.id, ...body });
    const session = agentSessions.get(sessionId);
    if (msg.type === 'profiles_list') {
      reply({
        ok: true,
        data: { profiles: profileList(session?.profile ?? null), selected: session?.profile ?? null, known: knownProfiles() },
      });
      return;
    }
    if (msg.type === 'profile_info') {
      const wanted = typeof msg.profile === 'string' ? msg.profile.trim() : '';
      const match = matchProfiles(wanted);
      if (match.length !== 1) {
        reply(noUniqueProfile(wanted, session));
        return;
      }
      const [profileId, p] = match[0];
      const data = { profile: { id: profileId, label: p.label }, profiles: profileList(session?.profile ?? null) };
      // It reads the hosts of that profile's open tabs: on the record, like a probe.
      log(`Profile info read: ${p.label}`);
      askProfile(profileId, 'profile_info').then((answer) => {
        reply(answer.ok
          ? { ok: true, data: { ...data, info: answer.data } }
          : { ok: false, error: { code: answer.code, message: answer.message }, data });
      });
      return;
    }
    if (msg.type === 'profile_probe') {
      probeProfiles(msg, session)
        .then(reply)
        .catch((err) => {
          log(`Profile probe failed: ${err.message}`);
          reply({ ok: false, error: { code: 'INTERNAL', message: 'The profile probe failed before it could read anything.' } });
        });
      return;
    }
    // profile_select: by id, label or alias, or a unique part of one (B1).
    const wanted = typeof msg.profile === 'string' ? msg.profile.trim() : '';
    const match = matchProfiles(wanted);
    if (match.length !== 1) {
      reply(noUniqueProfile(wanted, session));
      return;
    }
    const [profileId, target] = match[0];
    // Switching ends the session in the profile it works in, and with it the tabs it opened there (B5). A
    // session that has not acted yet loses nothing, so it may still move.
    const current = session?.profile ?? null;
    if (session?.acted && current && current !== profileId && msg.rebind !== true) {
      reply({
        ok: false,
        error: {
          code: 'REBIND_REQUIRED',
          message: `This session is already working in "${profiles.get(current)?.label ?? current}". Switching to "${target.label}" ends the session in the old profile and closes the tabs it opened there. Say so to the person, then repeat with rebind: true — or start a new session.`,
        },
        data: { profiles: profileList(current), current, requested: profileId, rebindRequired: true },
      });
      return;
    }
    bindSession(sessionId, profileId);
    reply({ ok: true, data: { profiles: profileList(profileId), selected: profileId, known: knownProfiles() } });
  }


  // A per-profile read answered by the extension the request went to (0.9.1, B4/B6): only that socket
  // may answer, so one profile can never speak for another.
  function acceptReply(ws, msg) {
    const waiter = profileActionWaiters.get(msg.id);
    if (!waiter || waiter.ws !== ws) return;
    const error = msg.error;
    waiter.resolve(msg.ok === true
      ? { ok: true, data: msg.data && typeof msg.data === 'object' ? msg.data : {} }
      : {
        ok: false,
        code: (error && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'INTERNAL'),
        message: (error && typeof error === 'object' && typeof error.message === 'string' ? error.message : typeof error === 'string' && error ? error : 'The BrowserZap extension in that profile could not do this.'),
      });
  }

  /** `profile_update` from the extension of profile `fromProfile` (taken from the socket, never from the message). */
  function updateProfile(fromProfile, msg) {
    const p = profiles.get(fromProfile);
    if (p) {
      // 0.9.1 (B1): the person also gave this profile other names to be found by. Only this install is
      // touched; a message without `aliases` leaves them as they are.
      if (Array.isArray(msg.aliases)) {
        const aliases = labels.setAliases(fromProfile, msg.aliases);
        log(`Profile "${p.label}" also answers to ${aliases.length} name(s)`);
      }
      const label = sanitizeSessionName(msg.label);
      if (msg.label !== undefined) {
        // An empty name gives this install back its own "Profile N"; no other profile changes.
        p.label = label ? labels.rename(fromProfile, label) : labels.reset(fromProfile);
        log(`Profile renamed to "${p.label}"`);
      }
      broadcastProfiles();
    }
  }

  function acceptExtension(ws, hello) {
    const id = typeof hello.instanceId === 'string' && hello.instanceId ? hello.instanceId.slice(0, 64) : `anonymous-${++anonymousProfiles}`;
    // Any successful connection closes the first-run pairing window, whether it
    // came from auto-pairing or from a pasted token (ADR-009).
    pairing.recordPairing(id);
    const browser = typeof hello.browser === 'string' ? hello.browser : 'unknown';
    // Additive hello field (WP5): a build older than 0.7.0 sends nothing, which
    // is accepted as it always was. A reconnect that omits it keeps the version
    // this profile reported before.
    const extensionVersion = typeof hello.extensionVersion === 'string' && hello.extensionVersion ? hello.extensionVersion.slice(0, 32) : null;
    // Which build this is. Additive: a pre-0.8 extension sends nothing.
    const extensionId = typeof hello.extensionId === 'string' && /^[a-p]{32}$/.test(hello.extensionId) ? hello.extensionId : null;
    const existing = profiles.get(id);
    if (existing && existing.ws !== ws && existing.ws.readyState === WebSocket.OPEN) {
      log('Browser profile reconnected (replacing old connection)');
      existing.ws.close(CLOSE_REPLACED, 'Replaced by new extension connection');
    }
    const label = labels.connect(id, sanitizeSessionName(hello.label));
    profiles.set(id, {
      ws, browser, label, connectedAt: Date.now(),
      extensionVersion: extensionVersion ?? existing?.extensionVersion ?? null,
      extensionId: extensionId ?? existing?.extensionId ?? null,
      // Never carried over from an earlier connection: a hello without the list is from a build that accepts at most
      // the 0.9.1 actions (F7), so the safe reading is "the older set".
      actions: helloActions(hello, validAgentActions),
    });
    socketToProfile.set(ws, id);
    log(`Browser profile "${label}" connected (${browser}, ${id.slice(0, 8)}); ${profiles.size} connected`);

    safeSend(ws, {
      type: 'event', event: 'connected',
      data: { protocolVersion: PROTOCOL_VERSION, profile: { id, label }, profiles: profiles.size, profilesList: profileList(id) },
    });
    broadcastProfiles();

    // The built-in panel session exists in every profile; agent sessions only in the one they act in.
    for (const [sessionId, session] of agentSessions) {
      if (session.builtIn || session.profile === id) sendTo(ws, { type: 'session_start', session: sessionId, name: session.name });
    }

    flushPending();
    return true;
  }

  /** The extension on this socket never answered what it was asked: answer it now (the first thing a close does). */
  function failWaitersOf(ws) {
    // A per-profile request that socket never answered can never be answered now (0.9.1).
    for (const waiter of [...profileActionWaiters.values()]) {
      if (waiter.ws !== ws) continue;
      waiter.resolve({
        ok: false,
        code: 'BRIDGE_DISCONNECTED',
        message: 'That Chrome profile disconnected before it answered. Open its BrowserZap side panel once and try again.',
      });
    }
  }

  /** A socket closed. True when it was a profile's, and the profile is dealt with; false for any other socket. */
  function socketClosed(ws) {
    const profileId = socketToProfile.get(ws);
    if (profileId) {
      socketToProfile.delete(ws);
      // Sessions stay bound to the profile: their actions wait for it to come back.
      if (profiles.get(profileId)?.ws === ws) {
        log(`Browser profile "${profiles.get(profileId).label}" disconnected`);
        profiles.delete(profileId);
        broadcastProfiles();
      }
      return true;
    }
    return false;
  }

  /** The bridge is shutting down: every pending per-profile question gets its answer. */
  function close() {
    // Every waiter gets an answer before the bridge goes: a promise that never settles would hold the caller's
    // reply (and its request) open for as long as the process lived.
    for (const waiter of [...profileActionWaiters.values()]) {
      waiter.resolve({
        ok: false,
        code: 'BRIDGE_DISCONNECTED',
        message: 'The BrowserZap bridge is shutting down before that Chrome profile answered. Start the agent again.',
      });
    }
    // settle() clears the timer and removes the entry; this is the belt for one that resolved nothing.
    for (const waiter of profileActionWaiters.values()) clearTimeout(waiter.timer);
    profileActionWaiters.clear();
  }

  /** The profile record whose live socket is `ext`, or undefined (O(1) via socketToProfile, perf audit P-18). */
  const profileOfSocket = (ext) => {
    const id = socketToProfile.get(ext);
    if (!id) return undefined;
    const p = profiles.get(id);
    return p && p.ws === ext ? p : undefined;
  };
  /** The id of the profile this socket belongs to, from the socket and never from a message; undefined for any other socket. */
  const profileIdOf = (ws) => socketToProfile.get(ws);
  const isProfileSocket = (ws) => socketToProfile.has(ws);
  const profileCount = () => profiles.size;
  const firstProfileId = () => [...profiles.keys()][0];

  return {
    profileSocket, profileOfSocket, profileIdOf, isProfileSocket, profileCount, firstProfileId,
    bindSession, routeFor, failAmbiguous, handleBridgeRequest,
    acceptExtension, updateProfile, acceptReply, failWaitersOf, socketClosed, close,
  };
}

module.exports = {
  createProfileRouter,
  supportsProfileActions,
  extensionAccepts,
  PROFILE_ACTION_MIN_VERSION,
};
