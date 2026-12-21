'use strict';

/**
 * BrowserZap — the Chrome-profile tools (docs/MULTI_PROFILE.md, docs/design/FIND_ACROSS_PROFILES.md).
 *
 * browser_list_profiles, browser_select_profile, browser_profile_info and browser_profile_probe: each is one request
 * to the bridge (`bridge_reply`), plus what only this side knows: the searches this session may run, the sites a
 * profile was found on, and the profile this client chose last time from this working folder (perf wave 1, B7). It
 * was those parts of mcp-server.js and moved here unchanged.
 *
 * State, one set per `createProfileTools` call: the client's name (from `initialize`), the one remembered-profile
 * attempt per bridge session, the one-line notice the next result carries after a remembered profile was bound, and
 * the three stores (probe rate limit, site hints, last-profile memory).
 */

const crypto = require('crypto');
const path = require('path');
const { configDir } = require('./secret');
const { errorEnvelope, okEnvelope } = require('./executor');
const { MAX_PROBE_PROFILES, PROFILE_ACTION_TIMEOUT_MS } = require('./limits');
const profileFind = require('./profile-find');

/**
 * @param {object} options
 * @param {Function} options.bridgeRequest (type, payload, timeoutMs) -> Promise of the bridge reply
 * @param {{ active: () => object|null }} options.backgroundRuns a background run drives the tab: no probe then
 * @param {string|null} options.preferredProfile BROWSERZAP_PROFILE (never remembered, never overridden)
 * @param {string[]|null} options.allowedOrigins BROWSERZAP_ALLOWED_ORIGINS
 * @param {*} options.log (event, fields) -> void
 */
function createProfileTools({
  bridgeRequest, backgroundRuns, preferredProfile: PREFERRED_PROFILE, allowedOrigins: ALLOWED_ORIGINS, log,
}) {
  // ─── The profile this client used last, from this folder (perf wave 1, B7) ───

  /** The MCP client's own name from `initialize` (sessionName can be renamed; this cannot). */
  let clientName = null;
  /** One attempt per bridge session, shared by calls that arrive together. Reset on session_started. */
  let rememberedBind = null;
  /** The one-line notice the next result carries after a remembered profile was bound. */
  let profileNotice = null;

  /**
   * Which profile this client chose last time when started from this working directory. The key is a hash of the
   * client name and the folder, so the file names no folder. Null without a client name (nothing to remember by).
   */
  function profileMemoryKey() {
    if (!clientName) return null;
    return crypto.createHash('sha256').update(`${clientName}\n${process.cwd()}`).digest('hex').slice(0, 32);
  }

  /** Remember an explicit choice (browser_select_profile, or a probe that switched). Never a guess, never the env pin. */
  function rememberProfile(profile) {
    const key = profileMemoryKey();
    if (!key || PREFERRED_PROFILE || !profile || typeof profile.id !== 'string') return;
    profileMemory.remember(key, { id: profile.id, label: profile.label });
  }

  /**
   * Several profiles are connected and this session has not chosen: bind the one this client chose last time from this
   * folder, but only when exactly that profile is connected now. Nothing remembered, the profile not connected, or a
   * choice already made: nothing happens, and the call gets PROFILE_REQUIRED (or acts) exactly as before.
   */
  function bindRememberedProfile() {
    if (rememberedBind) return rememberedBind;
    rememberedBind = (async () => {
      const key = profileMemoryKey();
      const hint = key && !PREFERRED_PROFILE ? profileMemory.get(key) : null;
      if (!hint) return;
      let list;
      try {
        list = await bridgeRequest('profiles_list', {}, 1500);
      } catch {
        return;
      }
      const profiles = Array.isArray(list?.data?.profiles) ? list.data.profiles : [];
      if (profiles.some((p) => p.selected)) return;
      const match = profiles.filter((p) => p.id === hint.profileId);
      if (match.length !== 1) return;
      try {
        const reply = await bridgeRequest('profile_select', { profile: hint.profileId }, 3000);
        if (!reply?.ok) return;
      } catch {
        return;
      }
      const label = match[0].label ?? hint.label;
      profileMemory.remember(key, { id: hint.profileId, label });
      log('profile_remembered_bound');
      profileNotice = `This session acts in the Chrome profile "${label}", the one chosen last time from this folder; ` +
        'browser_select_profile changes it.';
    })().catch(() => {});
    return rememberedBind;
  }

  /**
   * browser_list_profiles / browser_select_profile / browser_profile_info / browser_profile_probe: answered by the
   * bridge (docs/MULTI_PROFILE.md). Each is one request on the bridge_reply channel; how long it may take follows
   * what it does — a probe reads one page per profile, so its bound is that many per-profile timeouts. The bridge
   * waits PROFILE_ACTION_TIMEOUT_MS for one profile (the extension's own 10 s plus a margin, limits.js), so this
   * side must wait longer than that per profile or it gives up on the bridge's honest answer: the old numbers
   * (4 × 10 s + 5 s against a bridge that could take 4 × 10 s) failed the last profile of a full probe.
   */
  const PROFILE_TOOL_REQUEST = {
    browser_list_profiles: ['profiles_list', 3000],
    browser_select_profile: ['profile_select', 3000],
    browser_profile_info: ['profile_info', PROFILE_ACTION_TIMEOUT_MS + 2000],
    browser_profile_probe: ['profile_probe', MAX_PROBE_PROFILES * PROFILE_ACTION_TIMEOUT_MS + 5000],
  };

  /** The one action that fixes each way a per-profile request can fail (B6: never a hang, always a next step). */
  function profileErrorNext(code) {
    switch (code) {
      case 'UNSUPPORTED':
        return 'Ask the person to update BrowserZap in that Chrome profile: open chrome://extensions there and press Update, then repeat the call.';
      case 'REBIND_REQUIRED':
        return 'Say which tabs will close, then repeat browser_select_profile with the same profile and rebind: true — or start a new session in that profile.';
      case 'TARGET_AMBIGUOUS':
        return 'Repeat the call with one of the accepted names it lists.';
      case 'BRIDGE_DISCONNECTED':
      case 'TIMEOUT':
        return 'Open the BrowserZap side panel once in that Chrome profile so it connects, then repeat the call.';
      case 'INVALID_ARGUMENT':
      case 'PROFILE_REQUIRED':
        return 'Call browser_list_profiles and use one of the labels or aliases it returns.';
      case 'EXTENSION_NOT_CONNECTED':
        return 'Ask the person to open Chrome with the BrowserZap extension loaded (its side panel once to pair it), then repeat the call.';
      default:
        return null;
    }
  }

  /** What browser_profile_info says in one line, from the extension's counts and hosts only (B4). */
  function describeProfileInfo(label, info) {
    const parts = [];
    parts.push(Number.isInteger(info.openTabCount) ? `${info.openTabCount} tab(s) open` : 'tab count not reported');
    if (typeof info.activeHost === 'string' && info.activeHost) parts.push(`the active tab is on ${info.activeHost}`);
    const hosts = Array.isArray(info.topHosts)
      ? info.topHosts.filter((h) => h && typeof h.host === 'string').slice(0, 5)
      : [];
    if (hosts.length) {
      parts.push(`mostly ${hosts.map((h) => (Number.isInteger(h.count) ? `${h.host} (${h.count})` : h.host)).join(', ')}`);
    }
    if (Number.isInteger(info.incognitoWindows) && info.incognitoWindows > 0) parts.push(`${info.incognitoWindows} Incognito window(s)`);
    return `"${label}": ${parts.join('; ')}.`;
  }

  // ─── Find across profiles (browser_profile_probe, 0.9.1) ─────────────────────

  /** Searches this session may run (bridge-server/profile-find.js): `find` must not become an oracle on other accounts. */
  const probeLimiter = profileFind.createRateLimiter();
  /** "This site was in that profile", site only, 30 days (bridge-server/profile-find.js). */
  const profileHints = profileFind.createHintStore({ file: path.join(configDir(), 'profile-hints.json') });
  /**
   * "This client, started from this folder, chose that profile" (perf wave 1, B7): client+folder hash → profile id,
   * label and time; 30 days, at most 200 entries (the hint store's own bounds). `browserzap profiles --forget` clears it.
   */
  const profileMemory = profileFind.createHintStore({ file: path.join(configDir(), 'last-profile.json') });

  /** A probe answer with the page path kept only for the chosen profile: another account's path can name its account. */
  function trimProbeResults(results, chosenId) {
    return results.map((r) => {
      if (!r || typeof r.finalUrl !== 'string' || r.profile?.id === chosenId) return r;
      let site = null;
      try { site = new URL(r.finalUrl).origin; } catch { /* dropped */ }
      const { finalUrl: _path, ...rest } = r;
      return { ...rest, ...(site ? { site } : {}) };
    });
  }

  async function probeTool(traceId, args) {
    const url = String(args.url ?? '').trim();
    const checked = profileFind.checkFind(args.find);
    if (!checked.ok) return errorEnvelope(traceId, 'INVALID_ARGUMENT', checked.message, 'Repeat with find set to the exact name the site shows (3–100 characters).');
    const find = checked.find;
    let origin = null;
    try { origin = new URL(url).origin; } catch { /* refused below */ }
    // Never outside BROWSERZAP_ALLOWED_ORIGINS (the extension checks again), never an address whose opening acts.
    if (ALLOWED_ORIGINS && (!origin || !ALLOWED_ORIGINS.includes(origin))) {
      return errorEnvelope(traceId, 'POLICY_BLOCKED',
        'That site is outside BROWSERZAP_ALLOWED_ORIGINS, so no profile will open it.',
        `Probe a site this session may use: ${ALLOWED_ORIGINS.join(', ')}.`);
    }
    const risk = profileFind.probeUrlRisk(url);
    if (risk) {
      return errorEnvelope(traceId, 'POLICY_BLOCKED', `That address is never opened in another profile: ${risk}.`,
        'Probe the site\'s home or list page instead (e.g. https://dash.cloudflare.com/), without one-time codes or tokens.');
    }
    const running = backgroundRuns.active();
    if (running) {
      return errorEnvelope(traceId, 'TAB_BUSY',
        `A background run of "${running.workflow}" (${running.runId}) is driving this session's tab, so BrowserZap will not read other profiles as well.`,
        `Call workflow_status with runId "${running.runId}" to follow it, or with cancel: true to stop it first.`);
    }
    const waitMs = probeLimiter.take();
    if (waitMs !== null) {
      return errorEnvelope(traceId, 'POLICY_BLOCKED',
        `This session has searched other profiles ${profileFind.RATE_MAX} times in ${profileFind.RATE_WINDOW_MS / 60000} minutes, the limit.`,
        `Use the answers you have, or ask the person which profile to use; another search is possible in ${Math.ceil(waitMs / 1000)} s.`);
    }
    const [type, timeoutMs] = PROFILE_TOOL_REQUEST.browser_profile_probe;
    const base = { url, ...(find ? { find } : {}), ...(ALLOWED_ORIGINS ? { allowedOrigins: ALLOWED_ORIGINS } : {}) };
    const ask = async (profiles) => bridgeRequest(type, { ...base, ...(profiles ? { profiles } : {}) }, timeoutMs);

    let reply;
    let remembered = null;
    try {
      // A remembered answer is checked first and alone; it stands only on the same clear result, otherwise every
      // profile is searched.
      const hint = find && args.fresh !== true && !Array.isArray(args.profiles) && origin ? profileHints.get(origin) : null;
      if (hint) {
        const first = await ask([hint.profileId]).catch(() => null);
        const only = first?.ok && Array.isArray(first.data?.results) ? first.data.results[0] : null;
        if (only?.ok && only.found === 'exact') {
          reply = first;
          remembered = hint;
        } else {
          profileHints.forget(origin);
        }
      }
      if (!reply) reply = await ask(Array.isArray(args.profiles) ? args.profiles : null);
    } catch (err) {
      return errorEnvelope(traceId, err.code || 'BRIDGE_DISCONNECTED', err.message, 'Ask the user to run "browserzap doctor".');
    }
    const known = reply.data?.known ?? [];
    if (!reply.ok) {
      const code = reply.error?.code ?? 'INVALID_ARGUMENT';
      const env = errorEnvelope(traceId, code, reply.error?.message ?? 'Could not read the profiles.', profileErrorNext(code));
      env.evidence = {
        ...(Array.isArray(reply.data?.results) ? { results: trimProbeResults(reply.data.results, null), notProbed: reply.data.notProbed ?? [] } : {}),
        ...(known.length ? { known } : {}),
      };
      return env;
    }
    const raw = Array.isArray(reply.data?.results) ? reply.data.results : [];
    const decision = profileFind.decideFind(raw, { find });
    const chosen = decision.action === 'select' ? decision.profile : null;
    const results = trimProbeResults(raw, chosen?.id ?? null);
    const host = reply.data?.host ?? (origin ? new URL(origin).host : null);
    const notProbed = [
      ...(reply.data?.notProbed ?? []),
      ...(remembered ? [{ profile: { label: 'every other profile' }, reason: `not searched: "${remembered.label}" had it last time (fresh: true searches all)` }] : []),
    ];
    const payload = {
      url, host, ...(find ? { find } : {}),
      decision: {
        action: decision.action, reason: decision.reason,
        ...(chosen ? { profile: chosen } : {}), ...(decision.profiles ? { profiles: decision.profiles } : {}),
      },
      results, notProbed, known,
    };
    const unread = results.filter((r) => r.ok === false);
    const unreadNote = unread.length ? ` Not read: ${unread.map((r) => `"${r.profile.label}" (${r.message})`).join('; ')}.` : '';
    const chosenPath = chosen ? results.find((r) => r.profile?.id === chosen.id)?.finalUrl ?? url : url;

    if (chosen && find && !remembered) profileHints.remember(origin, chosen);
    if (chosen && args.select === true) {
      const [selectType, selectTimeout] = PROFILE_TOOL_REQUEST.browser_select_profile;
      let switched;
      try {
        switched = await bridgeRequest(selectType, { profile: chosen.id }, selectTimeout);
      } catch (err) {
        switched = { ok: false, error: { code: err.code, message: err.message } };
      }
      if (switched.ok) {
        rememberProfile(chosen);
        const env = okEnvelope(traceId,
          `Found on ${host} in "${chosen.label}" (${decision.reason}); this session now acts in "${chosen.label}". ` +
          `The other profiles were only read, and their tabs are closed.${unreadNote}`, payload);
        env.nextAction = `Call browser_navigate with ${chosenPath} and carry on there.`;
        return env;
      }
      const env = okEnvelope(traceId,
        `Found on ${host} in "${chosen.label}" (${decision.reason}), but this session was not switched: ` +
        `${switched.error?.message ?? 'the switch was refused'}${unreadNote}`,
        { ...payload, ...(switched.data?.rebindRequired ? { rebindRequired: true } : {}) });
      env.nextAction = switched.data?.rebindRequired
        ? `Tell the person that switching to "${chosen.label}" closes the tabs this session opened in its current profile, then call browser_select_profile { profile: "${chosen.label}", rebind: true }.`
        : `Call browser_select_profile with "${chosen.label}".`;
      return env;
    }
    const what = find ? `"${find}" is` : 'Signed in';
    const summary = chosen
      ? `${what} on ${host} only in "${chosen.label}".${unreadNote}`
      : decision.action === 'ask'
        ? `${what} on ${host} in ${decision.profiles.map((p) => `"${p.label}"`).join(' and ')}.${unreadNote}`
        : `On ${host}: ${decision.reason}.${unreadNote}`;
    const env = okEnvelope(traceId, summary, payload);
    env.nextAction = chosen
      ? `Call browser_select_profile with "${chosen.label}" (or repeat with select: true to switch in one call), then browser_navigate to ${chosenPath}.`
      : decision.action === 'ask'
        ? 'Ask the person which of these accounts they mean, then call browser_select_profile with that label.'
        : unread.length
          ? 'A profile that could not be read needs its BrowserZap updated or its side panel opened once; then repeat.'
          : find
            ? 'Probe the page that lists it (a deeper URL) or a different name; if it is still nowhere, ask the person where it is.'
            : 'Say that no profile looks signed in there; the person may need to sign in first (task_pause) before you act.';
    return env;
  }

  async function profileTool(traceId, toolName, args) {
    if (toolName === 'browser_profile_probe') return probeTool(traceId, args);
    const [type, timeoutMs] = PROFILE_TOOL_REQUEST[toolName];
    let payload = {};
    if (toolName === 'browser_select_profile') {
      payload = { profile: args.profile, ...(args.rebind === true ? { rebind: true } : {}) };
    } else if (toolName === 'browser_profile_info') {
      payload = { profile: args.profile };
    }
    let reply;
    try {
      reply = await bridgeRequest(type, payload, timeoutMs);
    } catch (err) {
      return errorEnvelope(traceId, err.code || 'BRIDGE_DISCONNECTED', err.message, 'Ask the user to run "browserzap doctor".');
    }
    const profiles = reply.data?.profiles ?? [];
    const known = reply.data?.known ?? [];
    if (!reply.ok) {
      const code = reply.error?.code ?? 'INVALID_ARGUMENT';
      const env = errorEnvelope(traceId, code,
        reply.error?.message ?? 'Could not read that Chrome profile.',
        profileErrorNext(code));
      env.evidence = {
        ...(profiles.length ? { profiles } : {}),
        ...(known.length ? { known } : {}),
        ...(reply.data?.rebindRequired === true ? { rebindRequired: true } : {}),
      };
      return env;
    }
    if (toolName === 'browser_profile_info') {
      const profile = reply.data?.profile ?? null;
      const info = reply.data?.info ?? {};
      return okEnvelope(traceId, describeProfileInfo(profile?.label ?? args.profile, info), {
        profile,
        info: {
          openTabCount: Number.isInteger(info.openTabCount) ? info.openTabCount : null,
          activeHost: typeof info.activeHost === 'string' ? info.activeHost : null,
          topHosts: Array.isArray(info.topHosts) ? info.topHosts.slice(0, 5) : [],
          incognitoWindows: Number.isInteger(info.incognitoWindows) ? info.incognitoWindows : 0,
        },
      });
    }
    const chosen = profiles.find((p) => p.selected);
    if (toolName === 'browser_select_profile') rememberProfile(chosen);
    const summary = toolName === 'browser_select_profile'
      ? `This session now acts in the Chrome profile "${chosen?.label}".`
      : profiles.length === 0
        ? 'No Chrome profile is connected.'
        : `${profiles.length} Chrome profile(s) connected: ${profiles.map((p) => `"${p.label}"${p.aliases?.length ? ` (also ${p.aliases.join(', ')})` : ''}${p.selected ? ' (this session)' : ''}`).join(', ')}.`;
    const next = toolName !== 'browser_list_profiles'
      ? null
      : profiles.length > 1 && !chosen
        ? 'Match the person\'s words to a label or alias above, then call browser_select_profile with that name.'
        : known.length
          ? `Known but not connected: ${known.map((k) => `"${k.label}"`).join(', ')}. Tell the person, and say the fix: open Chrome with that profile, or open its BrowserZap side panel once to pair it.`
          : null;
    return {
      ...okEnvelope(traceId, summary, { profiles, selected: chosen?.id ?? null, known }),
      nextAction: next,
    };
  }

  /** A new bridge session: the remembered profile may be bound again (once per session). */
  function resetBinding() {
    rememberedBind = null;
  }

  /** The MCP client's own name, from `initialize`. */
  function setClientName(name) {
    clientName = name;
  }

  /** The notice the next result carries after a remembered profile was bound, or null. */
  function notice() {
    return profileNotice;
  }

  function clearNotice() {
    profileNotice = null;
  }

  return { profileTool, bindRememberedProfile, resetBinding, setClientName, notice, clearNotice };
}

module.exports = { createProfileTools };
