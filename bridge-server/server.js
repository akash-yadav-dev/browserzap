#!/usr/bin/env node

/**
 * BrowserZap — bridge server.
 *
 * Multiplexes N agent connections to 1 browser extension. Each agent gets a
 * session id; the bridge tags messages with the session so the extension can
 * route actions to the correct tab group and return results to the right agent.
 *
 * Derived from Open Browser Control (MIT, Copyright (c) 2026 smankoo) at commit
 * 4e6c262. Changes from upstream are marked "// BROWSERZAP:" and are summarised in
 * docs/archive/PHASE_1_REPORT.md:
 *
 *   - the listener binds 127.0.0.1 only and refuses to run otherwise (SEC-01)
 *   - every connection must authenticate with the per-install secret before it
 *     may send anything else, and must arrive from loopback (SEC-01, SEC-05)
 *   - `execute_js` is gone from the action allowlist (SEC-02)
 *   - inbound frame size, pending-queue size and message rate are capped (SEC-05)
 *   - the module exports a factory so it can be tested without a fixed socket
 *
 * Usage:
 *   node server.js [--port 9334]
 *   node server.js --print-token     # print the pairing token and exit
 */

'use strict';

const net = require('net');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const fs = require('fs');
const path = require('path');

const { getOrCreateSecret, secretMatches, secretPath, configDir } = require('./secret');
const pairing = require('./pairing');
const { version: BRIDGE_VERSION } = require('../package.json');
const { createPanelRunner } = require('./panel');
const feedback = require('./feedback');
const { createProfileRouter, supportsProfileActions, extensionAccepts, PROFILE_ACTION_MIN_VERSION } = require('./profile-router');
const { LIMITS } = require('./limits');
const { compareVersions } = require('./extension-version');
const { trace, enabled: traceEnabled } = require('./trace');
const { STORE_EXTENSION_ID } = require('./extension-id');
const { DEFAULT_PORT, BIND_HOST, PROTOCOL_VERSION, sanitizeSessionName, fileLogger } = require('./constants');

// ─── Constants ───────────────────────────────────────────────────────────────

// DEFAULT_PORT, BIND_HOST (loopback only, SEC-01) and PROTOCOL_VERSION live in ./constants so the modules that only need
// them do not load this whole file; they are imported above and exported again at the bottom.

// BROWSERZAP: SEC-05 — bounds. Agent frames are small (tool arguments). The
// extension's frames carry screenshots, so it gets a larger cap — but only once
// it has authenticated as the extension. ws enforces the outer cap before
// application code sees the frame.
const MAX_FRAME_BYTES = 512 * 1024;
const MAX_EXTENSION_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 64;
const PENDING_TIMEOUT_MS = 25_000;
const HANDSHAKE_TIMEOUT_MS = 5_000;
// SEC-H11: a socket that has not said hello yet is not trusted with a big frame (a hello is a few hundred bytes plus the
// action list), and there is only room for a few of them, so a local process cannot fill memory with half-open sockets.
const MAX_PRE_AUTH_FRAME_BYTES = 64 * 1024;
const MAX_UNAUTHENTICATED_SOCKETS = 64;
// Over the cap a client is told to try again (1013), never 4003: the MCP server and the extension treat 4003 as a wrong token and stop.
const CLOSE_TRY_AGAIN_LATER = 1013;
const MAX_MESSAGES_PER_SECOND = 50;
// The authenticated extension carries every session's results, events and
// side-panel requests; closing it on a burst would fail all in-flight actions
// (audit AU-15). It gets its own, higher bound.
const MAX_EXTENSION_MESSAGES_PER_SECOND = 500;

// BROWSERZAP: SEC-02 — `execute_js` is deliberately absent. Arbitrary code
// execution in the page is not part of this product.
// Must match AGENT_ACTIONS in src/types/protocol.ts (tests/contract.test.mjs).
const VALID_AGENT_ACTIONS = new Set([
  'status', 'inspect', 'navigate', 'click', 'hover', 'fill', 'select_option', 'wait_for',
  'screenshot', 'press_key', 'scroll', 'pause', 'resume',
  'new_tab', 'list_tabs', 'switch_tab', 'close_tab', 'notify', 'upload',
  'console', 'network', 'say', 'viewport', 'measure', 'check',
  'style_apply', 'style_list', 'style_remove', 'drag', 'select_text',
  // The debugging surface of 0.9.1 (page_request, page_stream, page_har, page_dialog, page_emulate,
  // page_styles, page_storage). Additive: protocol stays 4, and an older extension answers
  // "Unknown action", which the MCP server reports as "update BrowserZap".
  'request_detail', 'streams', 'har', 'dialogs', 'emulate', 'styles', 'storage',
  // Perf wave 1: browser_close_tab { all: true } releases this session's tabs and starts a fresh task. Additive.
  'finish_task',
  // Session mode (D-0.10-3): choose default or bypass mode before the task begins. Additive.
  'set_mode',
]);

const VALID_MESSAGE_TYPES = new Set([
  'action', 'cancel', 'ping', 'pong',
  'session_start', 'session_end', 'session_update',
  'result', 'event',
  // Side panel → bridge workflow requests (Phase 9). Accepted from the extension only.
  'panel_request',
  // Multi-profile (protocol 4): an extension renames its profile; an agent lists or chooses one.
  'profile_update', 'profiles_list', 'profile_select',
  // Per-profile reads (0.9.1, B4/B6): an agent asks the bridge, the bridge asks one extension
  // (profile_action) and that extension answers (profile_reply). Both extension-only where they go to a
  // browser; an older extension never sees them, it is answered UNSUPPORTED instead.
  'profile_info', 'profile_probe', 'profile_action', 'profile_reply',
]);

/** The requests an agent makes of the bridge itself, answered with { type: 'bridge_reply' }. */
const BRIDGE_REQUEST_TYPES = new Set(['profiles_list', 'profile_select', 'profile_info', 'profile_probe']);

/**
 * Click variants (perf wave 1: `button`, `clickCount`, `modifiers` on element_click). An extension that predates them
 * ignores the fields and would do a plain left click instead — a different action from the one asked for — so the
 * bridge answers UNSUPPORTED for a STORE build older than this (ADR-013: the store lags npm). A developer build runs
 * the checkout it was built from and is let through. The release that ships them must keep this number in step.
 */
const CLICK_VARIANTS_MIN_VERSION = '0.9.2';

/** Whether a click asks for anything but the plain single left click every build performs. */
function clickVariantRequested(params) {
  if (!params || typeof params !== 'object') return false;
  return (params.button !== undefined && params.button !== 'left')
    || (params.clickCount !== undefined && params.clickCount !== 1)
    || (Array.isArray(params.modifiers) && params.modifiers.length > 0);
}

const PROFILE_ACTIONS = new Set(['profile_info', 'profile_probe']);

// Agent-chosen session ids end up in extension UI and in action ids.
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const CLOSE_UNAUTHORIZED = 4003;
const CLOSE_PROTOCOL = 4004;
const CLOSE_VERSION = 4005;

// ─── Message Validation ──────────────────────────────────────────────────────

/**
 * F18 (perf wave 1): a result frame from the extension is `JSON.stringify({ type: 'result', id, …, session })`
 * (src/actions/results.ts builds `type` and `id` first; src/background/calls.ts `reply` appends `session` last). For a large
 * one — a screenshot is up to 6 MB of base64 — the bridge needs only those two strings to route it, so it reads the
 * first and last bytes instead of parsing and re-serialising the whole frame.
 *
 * Exact on purpose: the head must be the first two keys and the tail the last key, with plain id characters. A
 * `"session":"…"}` at the very end can only be a top-level key (a nested object would end in `}}`, and quotes inside a
 * string value are escaped). Any other shape returns null and the frame is parsed in full, as before.
 */
const FAST_RELAY_MIN_BYTES = 64 * 1024;
const RESULT_HEAD_RE = /^\{"type":"result","id":"([A-Za-z0-9_-]{1,128})"/;
const RESULT_TAIL_RE = /,"session":"([A-Za-z0-9_-]{1,64})"\}$/;

/** { id, session } of a large result frame, or null when it is not exactly that shape. */
function resultRoute(buf) {
  const head = RESULT_HEAD_RE.exec(buf.toString('latin1', 0, 160));
  if (!head) return null;
  const tail = RESULT_TAIL_RE.exec(buf.toString('latin1', Math.max(0, buf.length - 96)));
  return tail ? { id: head[1], session: tail[1] } : null;
}

function isValidMessage(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
  if (!VALID_MESSAGE_TYPES.has(msg.type)) return false;
  if (msg.type === 'action') {
    if (typeof msg.id !== 'string' || !msg.id) return false;
    if (!VALID_AGENT_ACTIONS.has(msg.action)) return false;
  }
  if (msg.type === 'cancel' && (typeof msg.id !== 'string' || !msg.id)) return false;
  if (msg.type === 'session_start' && typeof msg.name !== 'string') return false;
  if (msg.type === 'session_update' && typeof msg.name !== 'string' && typeof msg.listening !== 'boolean' && !Number.isInteger(msg.chatTabId)) return false;
  // A per-profile request the bridge forwards (0.9.1): a known action and an id to match the answer with.
  if (msg.type === 'profile_action' && (typeof msg.id !== 'string' || !msg.id || !PROFILE_ACTIONS.has(msg.action))) return false;
  if (msg.type === 'profile_reply' && (typeof msg.id !== 'string' || !msg.id || typeof msg.ok !== 'boolean')) return false;
  return true;
}

/**
 * Is this the `Host` header of a request aimed at our own loopback listener? A web page can reach 127.0.0.1 from the
 * browser (and a rebinding name can resolve to it), but it cannot make the browser send any other Host than its own
 * name, so a request for "evil.example:9334" is never ours. Any port: tests, `--port` and E2E use their own.
 */
function isLoopbackHost(host) {
  if (typeof host !== 'string' || host.length === 0 || host.length > 100) return false;
  const m = /^(\[[0-9a-f:.]+\]|[^:\[\]]+)(?::\d{1,5})?$/i.exec(host);
  if (!m) return false;
  const name = m[1].toLowerCase();
  if (name === 'localhost' || name === '[::1]') return true;
  return net.isIPv4(name) && name.startsWith('127.');
}

/**
 * An `Origin` we accept: none (every Node client: MCP server, native host, probe, CLI) or the origin of an extension
 * page (`chrome-extension://<32 letters a-p>`, also Edge/Brave). Never a web origin: a page that the person merely
 * visits must not open this socket, let alone pair on a fresh install. Ids are not pinned (dev and E2E builds differ).
 */
function isAllowedOrigin(origin) {
  if (origin === undefined) return true;
  return typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
}

function isLoopbackAddress(address) {
  if (!address) return false;
  if (address === '::1' || address === '::ffff:127.0.0.1') return true;
  const bare = address.startsWith('::ffff:') ? address.slice(7) : address;
  return net.isIPv4(bare) ? bare.startsWith('127.') : false;
}

// ─── Server Factory ──────────────────────────────────────────────────────────

/**
 * Create the bridge server.
 *
 * @param {object} [options]
 * @param {number} [options.port]   Port to bind (default 9334). Use 0 for a random port in tests.
 * @param {string} [options.host]   Bind address (default 127.0.0.1). Changing this is a security
 *                                  decision, not a convenience.
 * @param {string} [options.secret] Expected pairing secret. Defaults to the on-disk secret.
 * @param {(msg: string) => void} [options.log]
 * @param {object} [options.limits] Test seam only: timer values to use instead of `limits.js`. The E2E
 *                                  harness shortens the session grace period; no shipped build passes this.
 */
function createBridgeServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? BIND_HOST;
  const limits = options.limits ?? LIMITS;
  const expectedSecret = options.secret ?? getOrCreateSecret();
  const log = options.log ?? ((msg) => process.stderr.write(`[browserzap-bridge] ${msg}\n`));

  const wss = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_EXTENSION_FRAME_BYTES,
    verifyClient: ({ req }) => isLoopbackAddress(req.socket.remoteAddress) && isLoopbackHost(req.headers.host) &&
      isAllowedOrigin(req.headers.origin),
  });

  // ─── State ─────────────────────────────────────────────────────────────────

  /**
   * Agent sessions. `profile` is the browser profile the session acts in: set
   * by browser_select_profile, or automatically on the first action while
   * exactly one profile is connected. It never changes by itself, so a session
   * cannot drift into another account.
   * `ws` is null while a dropped session waits out its grace period (`graceTimer`).
   * @type {Map<string, { ws: WebSocket | null, name: string, profile: string | null, builtIn?: boolean, graceTimer?: NodeJS.Timeout }>}
   */
  const agentSessions = new Map();
  /** @type {Map<WebSocket, string>} */
  const socketToSession = new Map();

  // The profile side (docs/MULTI_PROFILE.md, bridge-server/profile-router.js): the connected profiles, their names,
  // which session acts in which profile, per-profile probes. It shares `agentSessions` and is handed the socket helpers
  // below. The connection checks, the token and the SEC-M1 routing rule stay in this file.
  const router = createProfileRouter({
    agentSessions,
    // Names per install id, kept on disk so a restart never renumbers profiles (B-05, 0.8 public).
    // Tests that pass their own secret keep names in memory unless they name a file.
    labelsFile: options.profileLabelsFile !== undefined
      ? options.profileLabelsFile
      : (options.secret ? null : path.join(configDir(), 'profiles.json')),
    log,
    sendTo,
    safeSend,
    failAction,
    flushPending,
    validAgentActions: VALID_AGENT_ACTIONS,
  });
  const {
    profileSocket, profileOfSocket, profileIdOf, isProfileSocket, profileCount, firstProfileId,
    bindSession, routeFor, failAmbiguous, handleBridgeRequest,
    acceptExtension, updateProfile, acceptReply, failWaitersOf, socketClosed,
  } = router;

  // The side panel's workflow runner: a built-in session that drives the
  // extension like an agent would, so every step gets the same checks. A run
  // acts in the profile whose side panel started it.
  const panel = options.panel === false ? null : createPanelRunner({
    deliver: (msg, socket, profile) => {
      const ext = profileSocket(profile);
      if (!ext) return false;
      deliverTo(ext, msg, socket);
      return true;
    },
    toExtension: (msg, profile) => sendTo(profileSocket(profile), msg),
    // Whether a named session still has a live socket: a message addressed to an agent that has gone is stored
    // as "any agent" instead of being unreadable for ever (feedback.releaseOrphans).
    isSessionLive: (id) => {
      const session = agentSessions.get(id);
      return Boolean(session && (session.builtIn || session.ws));
    },
    // A message was stored: tell the agent it is for (or every agent, when unaddressed) so a feedback_wait returns at
    // once. Only a nudge; the agent still reads the batch from the folder, and an older MCP server ignores the event.
    onFeedback: (session) => {
      for (const [id, s] of agentSessions) {
        if (!s.builtIn && s.ws && (!session || id === session)) safeSend(s.ws, { type: 'event', event: 'feedback_new' });
      }
    },
    log: (event, fields) => log(`panel ${event}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  });
  if (panel) agentSessions.set(panel.session, { ws: panel.socket, name: panel.sessionName, profile: null, builtIn: true });
  /** @type {Array<{ msg: object, agentWs: WebSocket, deadline: number }>} */
  const pendingForExtension = [];
  /**
   * Actions delivered to an extension and not yet answered. If that extension
   * connection drops, they can never be answered: fail them at once instead of
   * leaving the agent to its own deadline.
   * @type {Map<string, { agentWs: WebSocket, session: string, extension: WebSocket }>}
   */
  const inflight = new Map();

  /** True when this call id is already used, in flight or waiting for the extension, by a session other than `sessionId`. */
  function idOfAnotherSession(id, sessionId) {
    const flying = inflight.get(id);
    if (flying) return flying.session !== sessionId;
    return pendingForExtension.some((p) => p.msg.id === id && p.msg.session !== sessionId);
  }

  function failAction(agentWs, id, session, message, code = 'BRIDGE_DISCONNECTED', data) {
    safeSend(agentWs, { type: 'result', id, session, success: false, code, error: message, ...(data ? { data } : {}) });
  }

  /**
   * The actions 0.9.1 added to the extension. A 0.9.0 build answers them with "Unknown action", which reads like a
   * bad call rather than an old build, so the bridge answers with the fix instead of forwarding (protocol 4, additive).
   */
  const NEEDS_0_9_1 = new Set(['request_detail', 'streams', 'har', 'dialogs', 'emulate', 'styles', 'storage']);

  function deliverTo(ext, msg, agentWs) {
    if (msg.type === 'action' && NEEDS_0_9_1.has(msg.action)) {
      // The socket tells us the profile even when the session has not chosen one yet.
      const profile = profileOfSocket(ext);
      if (profile && !supportsProfileActions(profile.extensionVersion)) {
        failAction(agentWs, msg.id, msg.session,
          `${msg.action} needs BrowserZap 0.9.1 in Chrome. Update BrowserZap in that Chrome profile (chrome://extensions → Update), then try again.`,
          'UNSUPPORTED');
        return;
      }
    }
    if (msg.type === 'action') {
      // An action that build does not accept is never forwarded: it would be dropped unanswered (F7).
      const profile = profileOfSocket(ext);
      if (profile && !extensionAccepts(profile, msg.action)) {
        const build = profile.extensionVersion ? `BrowserZap ${profile.extensionVersion}` : 'The BrowserZap build';
        failAction(agentWs, msg.id, msg.session,
          `${build} in "${profile.label}" does not support ${msg.action}; nothing was done. Update BrowserZap in that Chrome profile (chrome://extensions → Update), then try again.`,
          'UNSUPPORTED',
          { state: 'needs_user', evidence: { unsupportedAction: msg.action, extensionVersion: profile.extensionVersion ?? null } });
        return;
      }
    }
    if (msg.type === 'action' && msg.action === 'click' && clickVariantRequested(msg.params)) {
      const profile = profileOfSocket(ext);
      const storeBuild = profile?.extensionId === STORE_EXTENSION_ID || !profile?.extensionId;
      const recent = typeof profile?.extensionVersion === 'string' && compareVersions(profile.extensionVersion, CLICK_VARIANTS_MIN_VERSION) >= 0;
      if (profile && storeBuild && !recent) {
        failAction(agentWs, msg.id, msg.session,
          `A right, middle, double or modifier click needs BrowserZap ${CLICK_VARIANTS_MIN_VERSION} in Chrome; this build would do a plain left click instead, so nothing was done. Update BrowserZap in that Chrome profile (chrome://extensions → Update), or use a plain click.`,
          'UNSUPPORTED');
        return;
      }
    }
    inflight.set(msg.id, { agentWs, session: msg.session, extension: ext });
    // This session has really worked in its profile: moving it elsewhere now closes tabs (B5).
    const session = agentSessions.get(msg.session);
    if (session && !session.acted) {
      session.acted = true;
      if (session.trackProfile) safeSend(agentWs, { type: 'session_profile', profile: session.profile });
    }
    // Tracing (BROWSERZAP_TRACE): ask the extension to report when it received the call.
    if (traceEnabled) msg.trace = true;
    trace('bridge.to_ext', msg.id);
    ext.send(JSON.stringify(msg));
  }

  function flushPending() {
    for (let i = 0; i < pendingForExtension.length;) {
      const { msg, agentWs } = pendingForExtension[i];
      // The agent may have gone while its request was queued.
      if (agentWs.readyState !== WebSocket.OPEN) {
        pendingForExtension.splice(i, 1);
        continue;
      }
      const route = routeFor(msg.session);
      if (route === null) {
        i++;
        continue;
      }
      pendingForExtension.splice(i, 1);
      if (route === 'ambiguous') failAmbiguous(agentWs, msg);
      else deliverTo(route, msg, agentWs);
    }
  }

  function reapExpiredPending() {
    if (!pendingForExtension.length) return;
    const now = Date.now();
    for (let i = pendingForExtension.length - 1; i >= 0; i--) {
      const p = pendingForExtension[i];
      if (p.deadline > now) continue;
      pendingForExtension.splice(i, 1);
      if (p.msg.id) {
        failAction(p.agentWs, p.msg.id, p.msg.session,
          'The browser extension did not reconnect in time. The browser may be closed, or the extension disabled.');
      }
    }
  }

  const reaper = setInterval(reapExpiredPending, 1000);
  if (typeof reaper.unref === 'function') reaper.unref();

  // ─── Connections ───────────────────────────────────────────────────────────

  let unauthenticatedSockets = 0;
  wss.on('connection', (ws, req) => {
    const remote = req?.socket?.remoteAddress ?? '';

    // Defence in depth: verifyClient already rejects non-loopback, but the
    // control channel never relies on a single check.
    if (!isLoopbackAddress(remote)) {
      log(`Rejected non-loopback connection from ${remote}`);
      ws.close(CLOSE_UNAUTHORIZED, 'loopback-only');
      return;
    }

    if (unauthenticatedSockets >= MAX_UNAUTHENTICATED_SOCKETS) {
      log(`Rejected a connection: ${unauthenticatedSockets} sockets are still waiting to identify themselves`);
      ws.close(CLOSE_TRY_AGAIN_LATER, 'too-many-connections');
      return;
    }
    unauthenticatedSockets += 1;
    let counted = true;
    /** Leave the "has not identified yet" count once, whether by saying hello or by closing. */
    const leaveUnauthenticated = () => {
      if (counted) {
        counted = false;
        unauthenticatedSockets -= 1;
      }
    };

    let identified = false;
    let role = null;
    let rateWindowStart = Date.now();
    let rateCount = 0;

    /** Close a misbehaving socket with its code, then force-terminate if the peer ignores the Close frame (SEC M-2). */
    const rejectSocket = (code, reason) => {
      try { ws.close(code, reason); } catch { /* already closed */ }
      const killer = setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
      }, 500);
      if (typeof killer.unref === 'function') killer.unref();
      ws.once('close', () => clearTimeout(killer));
    };

    const handshakeTimer = setTimeout(() => {
      if (!identified) {
        log('Closing connection: no handshake within timeout');
        rejectSocket(CLOSE_UNAUTHORIZED, 'handshake-timeout');
      }
    }, HANDSHAKE_TIMEOUT_MS);

    ws.on('message', (data) => {
      const now = Date.now();
      if (now - rateWindowStart >= 1000) {
        rateWindowStart = now;
        rateCount = 0;
      }
      if (++rateCount > (role === 'extension' ? MAX_EXTENSION_MESSAGES_PER_SECOND : MAX_MESSAGES_PER_SECOND)) {
        log('Closing connection: rate limit exceeded');
        rejectSocket(CLOSE_PROTOCOL, 'rate-limit');
        return;
      }

      const cap = !identified ? MAX_PRE_AUTH_FRAME_BYTES : role === 'extension' ? MAX_EXTENSION_FRAME_BYTES : MAX_FRAME_BYTES;
      if (data.length > cap) {
        log(`Closing connection: ${data.length}-byte frame exceeds the ${cap}-byte cap`);
        rejectSocket(1009, 'frame-too-large');
        return;
      }

      // A large result from an authenticated extension (a screenshot, a HAR) is routed by its header and tail only and
      // relayed as it came (F18). Anything else, or anything whose shape is not exactly that, takes the full path.
      // Checked without parsing (R1-10): the id must be a call this bridge sent to this very extension socket for that
      // same session, and the session's agent must be the one that sent it. Anything else takes the full path.
      if (identified && role === 'extension' && data.length >= FAST_RELAY_MIN_BYTES && isProfileSocket(ws)) {
        const head = resultRoute(data);
        const pending = head ? inflight.get(head.id) : undefined;
        const agent = head ? agentSessions.get(head.session) : undefined;
        if (head && pending && pending.extension === ws && pending.session === head.session && agent && !agent.builtIn &&
          agent.ws === pending.agentWs) {
          inflight.delete(head.id);
          trace('bridge.from_ext', head.id);
          if (agent.ws && agent.ws.readyState === WebSocket.OPEN) {
            trace('bridge.to_agent', head.id);
            agent.ws.send(data, { binary: false });
          }
          return;
        }
      }

      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }

      // ── Handshake ──
      if (!identified) {
        if (!msg || msg.type !== 'hello') {
          log('Closing connection: first frame was not a hello');
          rejectSocket(CLOSE_UNAUTHORIZED, 'handshake-required');
          return;
        }
        // Two ways in: the install token the user pasted, or — on a fresh
        // install only — the extension asking to pair itself (pairing.js).
        const tokenOk = secretMatches(msg.token, expectedSecret);
        const pairInstanceId = typeof msg.instanceId === 'string' && msg.instanceId ? msg.instanceId.slice(0, 64) : null;
        const wantsPairing = msg.pair === true && msg.role === 'extension';
        const mayPair = !tokenOk && wantsPairing && pairInstanceId !== null && pairing.canAutoPair(pairInstanceId);
        if (!tokenOk && !mayPair) {
          log(wantsPairing ? 'Closing connection: pairing is closed on this install' : 'Closing connection: bad pairing token');
          rejectSocket(CLOSE_UNAUTHORIZED, 'unauthorized');
          return;
        }
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          log(`Closing connection: protocol version ${msg.protocolVersion} (bridge speaks ${PROTOCOL_VERSION})`);
          const reason = `Version mismatch: this bridge speaks protocol ${PROTOCOL_VERSION}, the client sent ${msg.protocolVersion}. Rebuild and reload.`;
          rejectSocket(CLOSE_VERSION, reason.slice(0, 120));
          return;
        }
        clearTimeout(handshakeTimer);
        identified = true;
        leaveUnauthenticated();
        role = msg.role;

        // Hand the install token to the extension so it never has to be pasted.
        if (mayPair) {
          pairing.recordPairing(pairInstanceId);
          safeSend(ws, { type: 'event', event: 'paired', data: { token: expectedSecret } });
          log(`Paired browser profile ${pairInstanceId.slice(0, 8)} automatically; pairing is now closed to new profiles without --pair`);
        }

        if (role === 'extension') {
          acceptExtension(ws, msg);
        } else if (role === 'agent') {
          acceptAgent(ws, msg);
        } else {
          rejectSocket(CLOSE_PROTOCOL, 'unknown-role');
        }
        return;
      }

      if (!isValidMessage(msg)) {
        log(`Rejected invalid message: type=${msg?.type}, action=${msg?.action}`);
        // An agent asked for an action this bridge does not know: it is older than the companion that sent it (the
        // bridge outlives an npm update). Answer at once, instead of leaving the call to time out (E-21).
        if (!isProfileSocket(ws) && msg?.type === 'action' && typeof msg.id === 'string' && typeof msg.action === 'string') {
          failAction(ws, msg.id, typeof msg.session === 'string' ? msg.session : '',
            `The running BrowserZap bridge (${BRIDGE_VERSION}) does not know "${String(msg.action).slice(0, 32)}": it is older than this companion. Restart your agent app; the new companion replaces the old bridge when it starts.`,
            'INVALID_ARGUMENT');
        }
        return;
      }

      // ── Route: from an extension ──
      const fromProfile = profileIdOf(ws);
      if (fromProfile) {
        if (msg.type === 'panel_request') {
          if (!panel || typeof msg.id !== 'string') return;
          panel.handle(msg.op, msg.args, { profile: fromProfile }).then((reply) => safeSend(ws, { type: 'panel_response', id: msg.id, ...reply }));
          return;
        }
        if (msg.type === 'profile_update') {
          updateProfile(fromProfile, msg);
          return;
        }
        // A per-profile read answered by the extension the request went to (0.9.1, B4/B6): only that socket
        // may answer, so one profile can never speak for another.
        if (msg.type === 'profile_reply') {
          acceptReply(ws, msg);
          return;
        }
        // A profile speaks only for its own sessions (SEC-M1), as the fast path above already requires: a result is
        // accepted for a call this very socket was sent, or for a session that is bound to this profile (a late result
        // after a cancel, an event such as user_handoff). Another profile's extension can neither answer nor end a call.
        // The side panel's built-in session is bound to no profile (its run picks one), so it keeps receiving the events
        // of whichever profile ran it, but a result for it must still be one this socket was asked for.
        const targetSession = typeof msg.session === 'string' ? msg.session : null;
        const agent = targetSession ? agentSessions.get(targetSession) : undefined;
        const flying = msg.type === 'result' && typeof msg.id === 'string' ? inflight.get(msg.id) : undefined;
        const ownCall = flying?.extension === ws && flying.session === targetSession;
        if (!agent) return;
        if (!ownCall && (agent.builtIn ? msg.type === 'result' : agent.profile !== fromProfile)) return;
        if (ownCall) {
          inflight.delete(msg.id);
          trace('bridge.from_ext', msg.id);
        }
        if (agent.ws && agent.ws.readyState === WebSocket.OPEN) {
          if (msg.type === 'result') trace('bridge.to_agent', msg.id);
          // Forward the validated UTF-8 buffer directly without decoding a second time (perf audit P-18).
          agent.ws.send(data, { binary: false });
        }
        return;
      }

      // ── Route: from an agent ──
      const sessionId = socketToSession.get(ws);
      if (!sessionId) return;
      // Only an extension may talk to the panel runner, rename a profile, or answer a per-profile request.
      if (msg.type === 'panel_request' || msg.type === 'profile_update' || msg.type === 'profile_action' || msg.type === 'profile_reply') return;
      if (BRIDGE_REQUEST_TYPES.has(msg.type)) {
        if (typeof msg.id === 'string') handleBridgeRequest(ws, sessionId, msg);
        return;
      }

      // A clean exit: end the session now rather than after the grace period.
      if (msg.type === 'session_end') {
        endAgentSession(sessionId);
        return;
      }

      if (msg.type === 'session_update') {
        const session = agentSessions.get(sessionId);
        const name = sanitizeSessionName(msg.name);
        const listening = typeof msg.listening === 'boolean' ? msg.listening : undefined;
        // The tab a reply belongs to when the agent read a message from a tab no session owned (updateChatTab).
        const chatTabId = Number.isInteger(msg.chatTabId) && msg.chatTabId >= 0 ? msg.chatTabId : undefined;
        if (!session || (!name && listening === undefined && chatTabId === undefined)) return;
        if (name) {
          session.name = name;
          log(`Agent "${session.name}" renamed (session: ${sessionId})`);
        }
        // Only these fields reach the extension.
        for (const key of Object.keys(msg)) if (!['type', 'session'].includes(key)) delete msg[key];
        if (name) msg.name = name;
        if (listening !== undefined) msg.listening = listening;
        if (chatTabId !== undefined) msg.chatTabId = chatTabId;
      }
      // The bridge, not the agent, decides which session a message belongs to.
      msg.session = sessionId;
      if (msg.type === 'action' && !msg.id.startsWith(`${sessionId}-`)) {
        msg.id = `${sessionId}-${msg.id}`.slice(0, 128);
      }
      // Session ids may contain "-" and an agent picks its own call ids, so two sessions can build the same id (`a` + `b-1`
      // and `a-b` + `1` are both `a-b-1`). One id can only mean one call: the later one is refused (C5).
      if (msg.type === 'action' && idOfAnotherSession(msg.id, sessionId)) {
        failAction(ws, msg.id, sessionId, 'That call id is already in use by another session. Use a different id.', 'INVALID_ARGUMENT');
        return;
      }
      if (msg.type === 'action') trace('bridge.in', msg.id, { action: msg.action });

      if (msg.type !== 'action') {
        // A cancel only ever ends the sender's own call. Naming another session's id must not drop that call's in-flight
        // entry (it would then no longer be failed at once if the extension drops). msg.session is stamped above.
        if (msg.type === 'cancel') {
          // ... and it is only forwarded for a call that is the sender's: the extension matches on the id's prefix, and
          // session `a` is a prefix of session `a-b`'s ids (C5).
          if (!msg.id.startsWith(`${sessionId}-`) || idOfAnotherSession(msg.id, sessionId)) return;
          if (inflight.get(msg.id)?.session === msg.session) inflight.delete(msg.id);
          // A call still waiting for the extension is cancelled too, not delivered later (S-3).
          for (let i = pendingForExtension.length - 1; i >= 0; i--) {
            const queued = pendingForExtension[i].msg;
            if (queued.id === msg.id && queued.session === sessionId) pendingForExtension.splice(i, 1);
          }
        }
        const session = agentSessions.get(sessionId);
        sendTo(profileSocket(session?.profile), msg);
        return;
      }

      const route = routeFor(sessionId);
      if (route === 'ambiguous') {
        failAmbiguous(ws, msg);
        return;
      }
      if (route === null) {
        if (pendingForExtension.length >= MAX_PENDING_REQUESTS) {
          failAction(ws, msg.id, sessionId, 'Too many requests are already queued waiting for the browser extension.');
          return;
        }
        pendingForExtension.push({ msg, agentWs: ws, deadline: Date.now() + PENDING_TIMEOUT_MS });
        return;
      }
      deliverTo(route, msg, ws);
    });

    ws.on('close', () => {
      clearTimeout(handshakeTimer);
      leaveUnauthenticated();
      // A per-profile request that socket never answered can never be answered now (0.9.1).
      failWaitersOf(ws);
      // A replaced extension connection is no longer its profile's socket, but
      // whatever was sent to it is lost all the same.
      for (const [id, entry] of inflight) {
        if (entry.extension === ws) {
          inflight.delete(id);
          failAction(entry.agentWs, id, entry.session,
            'The browser extension disconnected before it answered. The action may or may not have run; inspect the page before repeating it.');
        } else if (entry.agentWs === ws) {
          inflight.delete(id);
          // Nobody is left to hear the answer: a call that waits for the person's OK must not go ahead without its agent.
          if (entry.extension) sendTo(entry.extension, { type: 'cancel', id, session: entry.session });
        }
      }
      // Queued requests from an agent that has gone can never be delivered: drop them here rather than leaving them
      // for the one-second reaper (which would fail them to a closed socket).
      for (let i = pendingForExtension.length - 1; i >= 0; i--) {
        if (pendingForExtension[i].agentWs === ws) pendingForExtension.splice(i, 1);
      }
      if (socketClosed(ws)) return;
      const sessionId = socketToSession.get(ws);
      if (sessionId) {
        socketToSession.delete(ws);
        const session = agentSessions.get(sessionId);
        if (!session) return;
        // The connection dropped without a goodbye: the agent may come back with
        // the same session id (a restart, a blip), so its tabs wait
        // SESSION_GRACE_MS before the session ends (D-38).
        log(`Agent "${session.name}" disconnected (session: ${sessionId}); ending it in ${limits.SESSION_GRACE_MS / 1000} s unless it reconnects`);
        session.ws = null;
        session.graceTimer = setTimeout(() => {
          if (agentSessions.get(sessionId) === session && !session.ws) endAgentSession(sessionId);
        }, limits.SESSION_GRACE_MS);
      }
    });

    ws.on('error', () => {});
  });

  /** The agent said goodbye, or its grace period ran out: end the session, and with it its tabs. */
  function endAgentSession(sessionId) {
    const session = agentSessions.get(sessionId);
    if (!session) return;
    clearTimeout(session.graceTimer);
    agentSessions.delete(sessionId);
    if (session.ws) socketToSession.delete(session.ws);
    log(`Agent "${session.name}" ended (session: ${sessionId})`);
    // Anything the person sent to this agent and it never read is given back to "any agent" (feedback.releaseOrphans).
    const released = feedback.releaseOrphans({ session: sessionId, liveSessionIds: new Set(agentSessions.keys()) });
    if (released) {
      log(`Released ${released} unread message(s) from "${session.name}"`);
      // They are now readable by any agent: nudge the live ones, as a newly stored unaddressed message would.
      for (const s of agentSessions.values()) if (!s.builtIn && s.ws) safeSend(s.ws, { type: 'event', event: 'feedback_new' });
    }
    sendTo(profileSocket(session.profile), { type: 'session_end', session: sessionId });
  }

  function acceptAgent(ws, hello) {
    // The same session reconnecting within its grace period keeps its profile and tabs.
    const orphan = typeof hello.session === 'string' ? agentSessions.get(hello.session) : undefined;
    if (orphan && !orphan.builtIn && orphan.ws === null) {
      clearTimeout(orphan.graceTimer);
      orphan.ws = ws;
      socketToSession.set(ws, hello.session);
      log(`Agent "${orphan.name}" reconnected (session: ${hello.session})`);
      if (!orphan.profile && profileCount() === 1) bindSession(hello.session, firstProfileId());
      safeSend(ws, { type: 'session_started', session: hello.session, name: orphan.name, bridgeVersion: BRIDGE_VERSION, profiles: profileCount(), events: true });
      return;
    }
    const requested = typeof hello.session === 'string' && SESSION_ID_RE.test(hello.session) && !agentSessions.has(hello.session)
      ? hello.session
      : null;
    const sessionId = requested ?? crypto.randomUUID().slice(0, 8);
    const name = sanitizeSessionName(hello.name) ?? 'Agent';

    // A restarted bridge may see the agent before its extension. Reserve the exact
    // previous profile, even when a different one is the only one connected.
    const trackProfile = hello.trackProfile === true;
    const resume = requested && trackProfile && typeof hello.resumeProfile === 'string'
      && SESSION_ID_RE.test(hello.resumeProfile) ? hello.resumeProfile : null;
    agentSessions.set(sessionId, { ws, name, profile: null, trackProfile, acted: Boolean(resume) });
    socketToSession.set(ws, sessionId);
    log(`Agent "${name}" connected (session: ${sessionId})`);

    // With exactly one profile connected, the session acts there (as before multi-profile).
    if (resume) bindSession(sessionId, resume);
    else if (profileCount() === 1) bindSession(sessionId, firstProfileId());
    // `events: true` (additive, perf wave 1): this bridge pushes `profiles_changed` and `feedback_new` (also when unread
    // messages are released to "any agent"), so the MCP server may skip its per-call checks.
    safeSend(ws, { type: 'session_started', session: sessionId, name, bridgeVersion: BRIDGE_VERSION, profiles: profileCount(), events: true });
  }

  function sendTo(ext, msg) {
    if (ext && ext.readyState === WebSocket.OPEN) ext.send(JSON.stringify(msg));
  }

  function safeSend(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  // A killed bridge leaves messages addressed to sessions that no longer exist. No agent is live at start, so
  // every undelivered stamp is released and the next agent to ask can read it (feedback.releaseOrphans).
  try {
    const swept = feedback.releaseOrphans({ liveSessionIds: new Set() });
    if (swept) log(`Released ${swept} unread message(s) left by a previous run`);
  } catch (err) {
    log(`Could not release old messages: ${err.message}`);
  }

  // Resolves once the listener is bound (or fails), so callers/tests do not race.
  const ready = new Promise((resolve, reject) => {
    wss.once('listening', () => {
      const addr = wss.address();
      const boundAddress = typeof addr === 'object' && addr ? addr.address : String(addr);

      // BROWSERZAP: SEC-01 — fail closed. If we are somehow not on loopback, stop.
      if (!isLoopbackAddress(boundAddress)) {
        log(`FATAL: bridge bound to ${boundAddress}, which is not loopback. Refusing to run.`);
        try { wss.close(); } catch { /* already closing */ }
        reject(new Error(`Bridge refused to start: bound to non-loopback address ${boundAddress}`));
        return;
      }

      log(`Bridge listening on ws://${boundAddress}:${addr.port} (loopback only, authenticated)`);
      resolve({ address: boundAddress, port: addr.port });
    });

    wss.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        log(`Port ${port} already in use. Another bridge is running — that's fine.`);
        log('MCP servers should connect to the existing bridge as clients.');
      } else {
        log(`Server error: ${err.message}`);
      }
      reject(err);
    });
  });

  // Avoid unhandled rejections when nothing awaits `ready`.
  ready.catch(() => {});

  async function close() {
    clearInterval(reaper);
    for (const session of agentSessions.values()) clearTimeout(session.graceTimer);
    // Every pending per-profile question gets its answer before the bridge goes (profile-router.js).
    router.close();
    pendingForExtension.length = 0;
    inflight.clear();
    panel?.close();
    for (const client of wss.clients) {
      try { client.close(1001, 'server-shutdown'); } catch { /* best effort */ }
    }
    // Nothing outlives the bridge: no session is left waiting for an agent that will not come. Without this, each socket
    // closed above would find its session and start a ref'd SESSION_GRACE_MS timer that keeps the process alive 30 s
    // (D-38's grace is for a bridge that keeps running).
    agentSessions.clear();
    await new Promise((resolve) => wss.close(resolve));
  }

  return { wss, ready, close, port, host };
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

if (require.main === module) {
  const args = process.argv.slice(2);

  if (args.includes('--print-token')) {
    // Explicit, user-initiated print for the pairing flow. Never automatic and
    // never written to a log file.
    process.stdout.write(`${getOrCreateSecret()}\n`);
    process.stdout.write('Paste this into the BrowserZap extension side panel to pair it.\n');
    process.stderr.write(`[browserzap-bridge] token file: ${secretPath()}\n`);
    process.exit(0);
  }

  if (args.includes('--pair')) {
    // The normal path pairs the first browser profile automatically. This opens
    // the door for an extra Chrome profile (work + personal) without pasting a
    // token: run it, then open the side panel in that profile.
    const until = pairing.openWindow();
    process.stdout.write(`Pairing window open for ${Math.round(pairing.PAIR_WINDOW_MS / 60000)} minutes (until ${new Date(until).toLocaleTimeString()}).\n`);
    process.stdout.write('Open the BrowserZap side panel in the Chrome profile you want to add.\n');
    process.exit(0);
  }

  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 && args[portIdx + 1] ? parseInt(args[portIdx + 1], 10) : DEFAULT_PORT;

  // Started in the background by an MCP client (--log-file): nobody sees stderr,
  // so write the log to <config dir>/logs/bridge-YYYY-MM-DD.log (audit AU-13).
  // It holds connection events and codes only; never the token or tool arguments.
  const log = args.includes('--log-file') ? fileLogger() : undefined;
  const server = createBridgeServer({ port, log });

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createBridgeServer,
  isLoopbackAddress,
  isLoopbackHost,
  isAllowedOrigin,
  isValidMessage,
  resultRoute,
  FAST_RELAY_MIN_BYTES,
  CLICK_VARIANTS_MIN_VERSION,
  clickVariantRequested,
  sanitizeSessionName,
  VALID_AGENT_ACTIONS,
  VALID_MESSAGE_TYPES,
  BRIDGE_REQUEST_TYPES,
  PROFILE_ACTION_MIN_VERSION,
  PROTOCOL_VERSION,
  BIND_HOST,
  DEFAULT_PORT,
  fileLogger,
  MAX_FRAME_BYTES,
  MAX_EXTENSION_FRAME_BYTES,
  MAX_PRE_AUTH_FRAME_BYTES,
  MAX_UNAUTHENTICATED_SOCKETS,
  MAX_PENDING_REQUESTS,
  MAX_MESSAGES_PER_SECOND,
  MAX_EXTENSION_MESSAGES_PER_SECOND,
};
