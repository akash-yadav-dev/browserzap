'use strict';

/**
 * BrowserZap — start Chrome when no extension is connected (docs/AUTO_LAUNCH.md).
 *
 * A browser tool cannot run without an extension. Before every browser call this asks how many Chrome profiles are
 * connected (from a cache the bridge's pushes keep fresh, or by asking), and when none is, opens the person's own
 * Google Chrome once and waits for the extension. It was the "Auto-launch" section of mcp-server.js and moved here
 * unchanged. Local tools never get here, so listing workflows never opens Chrome.
 *
 * State, one set per `createAutoLaunch` call: the profile-count cache (written by the three functions the connection
 * calls: `sessionStarted`, `profilesChanged`, `disconnected`), the one launch attempt in flight, when Chrome was last
 * started, and `autoLaunch` (whether this server started Chrome; browser_status reports it).
 */

const chromeLauncher = require('./chrome-launcher');
const { errorEnvelope } = require('./executor');
const { LIMITS } = require('./limits');

/**
 * @param {object} options
 * @param {Function} options.bridgeRequest (type, payload, timeoutMs) -> Promise of the bridge reply
 * @param {() => Promise<void>} options.bindRememberedProfile the profile this client used last (mcp-profile-tools.js)
 * @param {string|null} options.preferredProfile BROWSERZAP_PROFILE
 * @param {*} options.log (event, fields) -> void
 */
function createAutoLaunch({ bridgeRequest, bindRememberedProfile, preferredProfile: PREFERRED_PROFILE, log }) {
  /**
   * A browser tool cannot run without an extension. When none is connected,
   * BrowserZap opens the user's own Google Chrome once and waits (bounded poll,
   * ADR-007) for the extension to connect, so the agent's first call works
   * without the user starting anything.
   */

  /** Bounds the wait for an extension after Chrome was started. */
  const chromeLaunchWaitMs = boundedMs(process.env.BROWSERZAP_CHROME_LAUNCH_WAIT_MS, LIMITS.CHROME_LAUNCH_WAIT_MS);
  /** Chrome is already running: give a waking extension a moment, then say so. */
  const EXTENSION_CONNECT_WAIT_MS = Math.min(3000, chromeLaunchWaitMs);

  /** Whether Chrome was started by this server, for browser_status. Never a value from the page. */
  const autoLaunch = { launched: false, launchedAt: null };
  /** One launch at a time: two calls arriving together share one attempt. */
  let launchAttempt = null;
  /** When Chrome was last started, so a call arriving just after waits instead of starting it again. */
  let chromeStartedAt = null;

  function boundedMs(raw, fallback) {
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(Math.max(Math.round(value), 500), LIMITS.MAX_WAIT_MS);
  }

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * How many Chrome profiles are connected to the bridge; null when the bridge
   * itself did not answer. Then auto-launch is skipped and the call reports its
   * own bridge problem, which launching Chrome could not fix.
   */
  async function askProfileCount() {
    try {
      const reply = await bridgeRequest('profiles_list', {}, 1500);
      const profiles = reply?.data?.profiles;
      return reply?.ok === true && Array.isArray(profiles) ? profiles.length : null;
    } catch {
      return null;
    }
  }

  /**
   * The check runs before every browser call, so a burst of parallel calls shares
   * one answer: otherwise the extra traffic alone can trip the bridge's per-agent
   * message rate (tests/e2e/stress.e2e.mjs). A stale "connected" only means the
   * call proceeds and reports the extension's own error; a stale "none" costs one
   * short wait. Waits that matter ask for a fresh answer.
   */
  const PROFILE_CHECK_CACHE_MS = 1000;
  /**
   * `live`: the bridge pushes every change (`profiles_changed`, sent on each connect and disconnect), so the count is
   * current without asking. Only bridges that say so in session_started (`events: true`) are trusted this way.
   */
  let profileCache = { at: 0, count: 0, pending: null, live: false };

  function connectedProfileCount({ fresh = false } = {}) {
    if (fresh) return askProfileCount();
    if (profileCache.live) return Promise.resolve(profileCache.count);
    if (profileCache.pending) return profileCache.pending;
    if (Date.now() - profileCache.at < PROFILE_CHECK_CACHE_MS) return Promise.resolve(profileCache.count);
    const pending = askProfileCount()
      .then((count) => { profileCache = { at: Date.now(), count, pending: null, live: false }; return count; })
      .catch(() => { profileCache = { at: Date.now(), count: null, pending: null, live: false }; return null; });
    profileCache.pending = pending;
    return pending;
  }

  /** session_started: trust the pushed count only when the bridge says it pushes (`events`). */
  function sessionStarted(pushes, profiles) {
    profileCache = pushes && Number.isInteger(profiles)
      ? { at: Date.now(), count: profiles, pending: null, live: true }
      : { at: 0, count: 0, pending: null, live: false };
  }

  /** A `profiles_changed` push: the count is current without asking. */
  function profilesChanged(count) {
    if (Number.isInteger(count) && count >= 0) profileCache = { at: Date.now(), count, pending: null, live: true };
  }

  /** The socket closed: nothing is pushed while disconnected, so fall back to asking until the next session. */
  function disconnected() {
    profileCache = { at: 0, count: 0, pending: null, live: false };
  }

  /** Bounded poll for an extension connection. Returns as soon as one answers. */
  async function waitForExtension(budgetMs, isCancelled) {
    const started = Date.now();
    let interval = 250;
    while (Date.now() - started < budgetMs) {
      await delay(Math.min(interval, budgetMs - (Date.now() - started)));
      if (isCancelled()) return false;
      if (((await connectedProfileCount({ fresh: true })) ?? 0) > 0) return true;
      interval = Math.min(Math.round(interval * 1.6), 1100);
    }
    return false;
  }

  /** Start Chrome at most once per wait, even when several calls ask together. */
  function startChromeOnce() {
    // A call that arrives while Chrome is still starting waits for the extension
    // rather than opening a second Chrome.
    if (chromeStartedAt !== null && Date.now() - chromeStartedAt < chromeLaunchWaitMs) {
      return Promise.resolve({ status: 'launched', launched: true, path: null, repeated: true });
    }
    if (!launchAttempt) {
      launchAttempt = Promise.resolve()
        .then(() => chromeLauncher.ensureChromeRunning({ profileDirectory: PREFERRED_PROFILE }))
        .then((attempt) => {
          if (attempt.status === 'launched') {
            chromeStartedAt = Date.now();
            autoLaunch.launched = true;
            autoLaunch.launchedAt = new Date().toISOString();
          }
          return attempt;
        })
        .catch((err) => ({ status: 'launch_failed', launched: false, error: err.message }))
        .finally(() => { launchAttempt = null; });
    }
    return launchAttempt;
  }

  /**
   * Make sure the extension can answer a browser tool: null when it can, or an
   * error envelope saying why not. Local tools never get here, so listing
   * workflows never opens Chrome.
   */
  async function ensureBrowserForCall(traceId, progress, isCancelled) {
    const connected = await connectedProfileCount();
    if (connected > 1) await bindRememberedProfile();
    if (connected === null || connected > 0) return null;

    if (!chromeLauncher.autoLaunchEnabled()) {
      return errorEnvelope(traceId, 'EXTENSION_NOT_CONNECTED',
        'No Chrome profile with the BrowserZap extension is connected, and auto-launch is off (BROWSERZAP_AUTO_LAUNCH=0).',
        'Ask the user to open Google Chrome with the BrowserZap extension loaded, or remove BROWSERZAP_AUTO_LAUNCH=0 so BrowserZap can open Chrome itself.',
        'needs_user');
    }

    const started = Date.now();
    const attempt = await startChromeOnce();

    if (attempt.status === 'not_found') {
      return errorEnvelope(traceId, 'CHROME_NOT_FOUND',
        'No Chrome profile with the BrowserZap extension is connected, and Google Chrome was not found on this computer.',
        'Ask the user to install Google Chrome (or open it themselves) with the BrowserZap extension loaded, then repeat the call.',
        'needs_user');
    }

    if (attempt.status === 'already_running') {
      log('chrome_already_running');
      if (await waitForExtension(EXTENSION_CONNECT_WAIT_MS, isCancelled)) return null;
      return errorEnvelope(traceId, 'EXTENSION_NOT_CONNECTED',
        `Google Chrome is running, but the BrowserZap extension is not connected (waited ${Math.round((Date.now() - started) / 1000)} s).`,
        'Ask the user to load or enable the BrowserZap extension in Chrome (chrome://extensions) and pair it from its side panel, then repeat the call.',
        'needs_user');
    }

    if (attempt.status !== 'launched') {
      log('chrome_launch_failed');
      return errorEnvelope(traceId, 'EXTENSION_NOT_CONNECTED',
        `No Chrome profile with the BrowserZap extension is connected, and Chrome could not be started (${attempt.error ?? 'unknown error'}).`,
        'Ask the user to open Google Chrome with the BrowserZap extension loaded, then repeat the call.',
        'needs_user');
    }

    if (!attempt.repeated) {
      log('chrome_launched');
      progress.send('Chrome was not running; BrowserZap opened it and is waiting for the extension to connect…');
    }
    if (await waitForExtension(chromeLaunchWaitMs, isCancelled)) {
      log('chrome_launch_connected', { ms: Date.now() - started });
      return null;
    }
    return errorEnvelope(traceId, 'EXTENSION_NOT_CONNECTED',
      `BrowserZap opened Google Chrome, but the BrowserZap extension did not connect within ${Math.round(chromeLaunchWaitMs / 1000)} s.`,
      'Ask the user to load or enable the BrowserZap extension in Chrome (chrome://extensions) and pair it from its side panel, then repeat the call.',
      'needs_user');
  }

  return { ensureBrowserForCall, autoLaunch, sessionStarted, profilesChanged, disconnected };
}

module.exports = { createAutoLaunch };
