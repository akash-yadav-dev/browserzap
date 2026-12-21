'use strict';

/**
 * BrowserZap — browser_status.
 *
 * The one tool that reports on the connection itself: the bridge (connected, unauthorized, version mismatch,
 * unreachable), the extension and its version, auto-launch, the plan, the session log, the screenshot folder, the
 * connected Chrome profiles and the tool profile this server serves. It was the status part of mcp-server.js and
 * moved here unchanged; it only reads what the connection, auto-launch, the profile tools and the workflow tools
 * expose, and writes nothing of its own.
 */

const chromeLauncher = require('./chrome-launcher');
const screenshots = require('./screenshots');
const feedback = require('./feedback');
const { PROTOCOL_VERSION } = require('./constants');
const { STATUS_DEADLINE_MS } = require('./limits');
const { MIN_EXTENSION_VERSION, isOlderThan } = require('./extension-version');
const { profileSummary } = require('./tools');
const { envelope, errorEnvelope } = require('./executor');
const { unreadFeedbackNote } = require('./mcp-feedback');

/** The profile a status/report should speak about: the selected one, else the first. */
function relevantProfile(profiles) {
  if (!Array.isArray(profiles) || profiles.length === 0) return null;
  return profiles.find((p) => p.selected) ?? profiles[0];
}

/**
 * Every name the connected profiles answer to (B2, 0.9.1): label and aliases in profile order, without
 * duplicates, so a caller that hit PROFILE_REQUIRED can choose without asking the person twice.
 */
function allAcceptedNames(profiles) {
  if (!Array.isArray(profiles)) return [];
  const names = [];
  for (const profile of profiles) {
    const candidates = [
      profile?.label,
      ...(Array.isArray(profile?.aliases) ? profile.aliases : []),
      ...(Array.isArray(profile?.acceptedNames) ? profile.acceptedNames : []),
    ];
    for (const name of candidates) if (typeof name === 'string' && name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * What browser_status says about a store build that lags this bridge (WP5, F4).
 * A notice only: `ok` never changes and no call is ever refused for it.
 */
function extensionVersionNotice(version) {
  if (version === null) {
    return 'The BrowserZap extension did not report its version, which means it is older than 0.7.0. Chrome updates store extensions automatically; to update now open chrome://extensions → Update.';
  }
  if (isOlderThan(version, MIN_EXTENSION_VERSION)) {
    return `The BrowserZap extension is older than this bridge (${version} < ${MIN_EXTENSION_VERSION}). Chrome updates store extensions automatically; to update now open chrome://extensions → Update.`;
  }
  return null;
}

/**
 * @param {object} options
 * @param {object} options.link the bridge connection (mcp-bridge-link.js): state, requests, session wait
 * @param {{ launched: boolean, launchedAt: string|null }} options.autoLaunch
 * @param {() => object} options.planEvidence the plan and the recording (mcp-workflow-tools.js)
 * @param {{ file: () => string }} options.sessionLog
 * @param {() => Promise<void>} options.bindRememberedProfile
 * @param {() => string|null} options.getProfileNotice
 * @param {(action: string, params: object, deadlineMs: number) => { id: string, promise: Promise<object> }} options.startAction
 * @param {string[]|null} options.allowedOrigins
 * @param {{ name: string }} options.toolProfile
 * @param {string} options.session
 * @param {string} options.serverVersion
 */
function createStatusTool({
  link, autoLaunch, planEvidence, sessionLog, bindRememberedProfile, getProfileNotice, startAction,
  allowedOrigins: ALLOWED_ORIGINS, toolProfile: TOOL_PROFILE, session: SESSION_ID, serverVersion: SERVER_VERSION,
}) {
  const { bridgeRequest, ensureSession, describeBridgeProblem } = link;

  /** The version the connected extension reported, or null when it is older than 0.7.0 (WP5). */
  async function connectedExtensionVersion() {
    try {
      const reply = await bridgeRequest('profiles_list', {}, 1500);
      if (reply?.ok !== true) return null;
      const profile = relevantProfile(reply.data?.profiles);
      return typeof profile?.extensionVersion === 'string' ? profile.extensionVersion : null;
    } catch {
      return null;
    }
  }

  async function statusTool(traceId, args) {
    const { sessionStarted, bridgeVersion, lastCloseCode } = link.state();
    const evidence = {
      bridge: sessionStarted ? 'connected' : lastCloseCode === 4003 ? 'unauthorized' : lastCloseCode === 4005 ? 'version_mismatch' : 'unreachable',
      protocolVersion: PROTOCOL_VERSION,
      serverVersion: SERVER_VERSION,
      bridgeVersion,
      allowedOrigins: ALLOWED_ORIGINS,
      extension: 'unknown',
      autoLaunch: {
        enabled: chromeLauncher.autoLaunchEnabled(),
        launched: autoLaunch.launched,
        ...(autoLaunch.launched ? { launchedAt: autoLaunch.launchedAt } : {}),
      },
      plan: planEvidence(),
      sessionLog: process.env.BROWSERZAP_LOG === 'off' ? null : sessionLog.file(),
      screenshots: { folder: screenshots.screenshotDir(), keepDays: screenshots.keepDays() },
      profiles: null,
      known: [],
      extensionVersion: null,
    };
    if (!sessionStarted) {
      try {
        await ensureSession(1500);
        evidence.bridge = 'connected';
      } catch {
        return { ...errorEnvelope(traceId, 'BRIDGE_DISCONNECTED', describeBridgeProblem(),
          'Ask the user to run "browserzap doctor"; every failed line says what to do.'), evidence };
      }
    }
    const listProfiles = async () => {
      try {
        const reply = await bridgeRequest('profiles_list', {}, 1500);
        evidence.profiles = reply.data?.profiles ?? null;
        evidence.known = reply.data?.known ?? [];
      } catch { /* an older bridge: no profile list */ }
    };
    await listProfiles();
    // browser_status is often the first call: the profile this client chose last time from this folder is bound here
    // too (when it is connected), instead of answering PROFILE_REQUIRED and costing the agent list + select turns.
    if (Array.isArray(evidence.profiles) && evidence.profiles.length > 1 && !evidence.profiles.some((p) => p.selected)) {
      await bindRememberedProfile();
      if (getProfileNotice()) await listProfiles();
    }
    // Which lean profile this server is serving (BROWSERZAP_TOOLS). Reported so a missing tool is never a mystery: the
    // agent can tell the person exactly how to get the rest back instead of guessing or working around it.
    evidence.tools = profileSummary(TOOL_PROFILE.name);
    evidence.extensionVersion = relevantProfile(evidence.profiles)?.extensionVersion ?? null;
    if (Array.isArray(evidence.profiles) && evidence.profiles.length > 1 && !evidence.profiles.some((p) => p.selected)) {
      // The extension did answer (with its profile list), so the version notice
      // belongs here too; the error itself is unchanged.
      const notice = extensionVersionNotice(evidence.extensionVersion);
      return {
        ...errorEnvelope(traceId, 'PROFILE_REQUIRED',
          `${evidence.profiles.length} Chrome profiles are connected (${evidence.profiles.map((p) => `"${p.label}"`).join(', ')}). Choose one first.`,
          // B2 (0.9.1): a path, not an instruction — list, match the person's words, select.
          'If the person named a profile: call browser_list_profiles, match their words to a label or alias (a unique ' +
          'part of a name counts too) and call browser_select_profile. If not, do not ask: call browser_profile_probe ' +
          '{ url, find: the project or page you need, select: true } — it searches every profile and picks the one ' +
          'that has it. Never guess an account. Private/Incognito is not a profile.'),
        // Every name the agent may pass, so step 3 needs no second question.
        evidence: { ...evidence, extension: 'connected', acceptedNames: allAcceptedNames(evidence.profiles) },
        ...(notice ? { notice } : {}),
      };
    }
    const call = startAction('status', { includeTab: args.includeTab === true }, STATUS_DEADLINE_MS);
    try {
      const result = await call.promise;
      const env = envelope(call.id, result);
      env.evidence = { ...evidence, extension: 'connected' };
      const notice = extensionVersionNotice(evidence.extensionVersion);
      if (notice) env.notice = notice;
      const waiting = feedback.pendingCount({ session: SESSION_ID });
      if (waiting && typeof env.summary === 'string') {
        env.summary = `${env.summary} ${unreadFeedbackNote(waiting)}`;
      }
      return env;
    } catch {
      evidence.extension = 'not_connected';
      return {
        ...errorEnvelope(call.id, 'BRIDGE_DISCONNECTED',
          'The bridge is running but the BrowserZap extension did not answer.',
          'Ask the user to open Chrome, load the BrowserZap extension, and pair it from its side panel.'),
        evidence,
      };
    }
  }

  return { statusTool, connectedExtensionVersion };
}

module.exports = { createStatusTool };
