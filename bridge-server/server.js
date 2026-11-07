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
const { createProfileLabels } = require('./profile-labels');
const { LIMITS } = require('./limits');

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_PORT = 9334;

// BROWSERZAP: SEC-01 — loopback only. Never 0.0.0.0.
const BIND_HOST = '127.0.0.1';

// 2: the task-level tool contract (docs/TOOL_CONTRACT.md). 3: side-panel workflow
// requests (panel_request / panel_response / panel_event, ADR-008). 4: several
// Chrome profiles at once (profile_update, profiles_list, profile_select;
// docs/MULTI_PROFILE.md). The
// extension must speak the same version; a mismatch closes with 4005.
const PROTOCOL_VERSION = 4;

// BROWSERZAP: SEC-05 — bounds. Agent frames are small (tool arguments). The
// extension's frames carry screenshots, so it gets a larger cap — but only once
// it has authenticated as the extension. ws enforces the outer cap before
// application code sees the frame.
const MAX_FRAME_BYTES = 512 * 1024;
const MAX_EXTENSION_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 64;
const PENDING_TIMEOUT_MS = 25_000;
const HANDSHAKE_TIMEOUT_MS = 5_000;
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
]);

const VALID_MESSAGE_TYPES = new Set([
  'action', 'cancel', 'ping', 'pong',
  'session_start', 'session_end', 'session_update',
  'result', 'event',
  // Side panel → bridge workflow requests (Phase 9). Accepted from the extension only.
  'panel_request',
  // Multi-profile (protocol 4): an extension renames its profile; an agent lists or chooses one.
  'profile_update', 'profiles_list', 'profile_select',
]);

// Agent-chosen session ids end up in extension UI and in action ids.
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SESSION_NAME = 80;

const CLOSE_UNAUTHORIZED = 4003;
const CLOSE_PROTOCOL = 4004;
const CLOSE_CONFLICT = 4002;
const CLOSE_REPLACED = 4001;
const CLOSE_VERSION = 4005;

// ─── Message Validation ──────────────────────────────────────────────────────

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
  return true;
}

function sanitizeSessionName(name) {
  if (typeof name !== 'string') return null;
  // Strip control characters; the name is shown in Chrome's tab-group title.
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_SESSION_NAME);
  return cleaned || null;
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
    verifyClient: ({ req }) => isLoopbackAddress(req.socket.remoteAddress),
  });

  // ─── State ─────────────────────────────────────────────────────────────────

  /**
   * Connected browser profiles. Every Chrome profile has its own copy of the
   * extension (its own instance id, tabs and logins), and each may connect
   * once (multi-profile, docs/MULTI_PROFILE.md). The same install reconnecting
   * replaces its own socket. `extensionVersion` is what the extension reported
   * in its hello (WP5); null when it is older and reports nothing.
   * `extensionId` is the Chrome extension id: two different ids connected at
   * once mean two different builds (store + developer), not one profile each (B-05).
   * @type {Map<string, { ws: WebSocket, browser: string, label: string, connectedAt: number, extensionVersion: string | null, extensionId: string | null }>}
   */
  const profiles = new Map();
  /** @type {Map<WebSocket, string>} */
  const socketToProfile = new Map();
  let anonymousProfiles = 0;
  // Names per install id, kept on disk so a restart never renumbers profiles (B-05, 0.8 public).
  // Tests that pass their own secret keep names in memory unless they name a file.
  const labels = createProfileLabels(options.profileLabelsFile !== undefined
    ? options.profileLabelsFile
    : (options.secret ? null : path.join(configDir(), 'profiles.json')));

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

  const profileSocket = (id) => {
    const p = id ? profiles.get(id) : undefined;
    return p && p.ws.readyState === WebSocket.OPEN ? p.ws : null;
  };
  const profileList = (selected) => [...profiles.entries()].map(([id, p]) => ({
    id, label: p.label, browser: p.browser, connectedAt: new Date(p.connectedAt).toISOString(), selected: id === selected,
    // What the build said in its hello; null for a build older than 0.7.0 / 0.8.0.
    extensionVersion: p.extensionVersion ?? null,
    extensionId: p.extensionId ?? null,
  }));

  /**
   * The extension view of the connected profiles, sent on every change so each
   * side panel can warn when two different builds run at once (B-05). An older
   * extension ignores the event, which is why it is additive.
   */
  function broadcastProfiles() {
    const data = { profiles: profileList(null) };
    for (const p of profiles.values()) safeSend(p.ws, { type: 'event', event: 'profiles', data });
  }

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

  function failAction(agentWs, id, session, message, code = 'BRIDGE_DISCONNECTED', data) {
    safeSend(agentWs, { type: 'result', id, session, success: false, code, error: message, ...(data ? { data } : {}) });
  }

  function deliverTo(ext, msg, agentWs) {
    inflight.set(msg.id, { agentWs, session: msg.session, extension: ext });
    ext.send(JSON.stringify(msg));
  }

  /**
   * Bind a session to a profile and tell that profile's extension about it
   * (session_start), ending it in the profile it was bound to before.
   */
  function bindSession(sessionId, profileId) {
    const session = agentSessions.get(sessionId);
    if (!session || session.profile === profileId) return;
    if (session.profile) sendTo(profileSocket(session.profile), { type: 'session_end', session: sessionId });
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
    const names = [...profiles.values()].map((p) => `"${p.label}"`).join(', ');
    failAction(agentWs, msg.id, msg.session,
      `More than one Chrome profile is connected (${names}). BrowserZap will not guess which account to act in.`,
      'PROFILE_REQUIRED',
      { state: 'failed', nextAction: 'Call browser_list_profiles, then browser_select_profile with the one the user means.', profiles: profileList(null) });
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

  /** Requests an agent makes of the bridge itself (profiles). Answered with { type: 'bridge_reply', id, ok, data | error }. */
  function handleBridgeRequest(ws, sessionId, msg) {
    const reply = (body) => safeSend(ws, { type: 'bridge_reply', id: msg.id, ...body });
    const session = agentSessions.get(sessionId);
    if (msg.type === 'profiles_list') {
      reply({ ok: true, data: { profiles: profileList(session?.profile ?? null), selected: session?.profile ?? null } });
      return;
    }
    // profile_select: by id or by label (exact, case-insensitive)
    const wanted = typeof msg.profile === 'string' ? msg.profile.trim() : '';
    const match = [...profiles.entries()].filter(([id, p]) => id === wanted || p.label.toLowerCase() === wanted.toLowerCase());
    if (match.length !== 1) {
      reply({
        ok: false,
        error: {
          code: match.length ? 'TARGET_AMBIGUOUS' : 'INVALID_ARGUMENT',
          message: match.length
            ? `More than one profile is called "${wanted}". Use its id.`
            : `No connected profile is called "${wanted}". Connected: ${[...profiles.values()].map((p) => `"${p.label}"`).join(', ') || 'none'}.`,
        },
        data: { profiles: profileList(session?.profile ?? null) },
      });
      return;
    }
    bindSession(sessionId, match[0][0]);
    reply({ ok: true, data: { profiles: profileList(match[0][0]), selected: match[0][0] } });
  }

  // ─── Connections ───────────────────────────────────────────────────────────

  wss.on('connection', (ws, req) => {
    const remote = req?.socket?.remoteAddress ?? '';

    // Defence in depth: verifyClient already rejects non-loopback, but the
    // control channel never relies on a single check.
    if (!isLoopbackAddress(remote)) {
      log(`Rejected non-loopback connection from ${remote}`);
      ws.close(CLOSE_UNAUTHORIZED, 'loopback-only');
      return;
    }

    let identified = false;
    let role = null;
    let rateWindowStart = Date.now();
    let rateCount = 0;

    const handshakeTimer = setTimeout(() => {
      if (!identified) {
        log('Closing connection: no handshake within timeout');
        ws.close(CLOSE_UNAUTHORIZED, 'handshake-timeout');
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
        ws.close(CLOSE_PROTOCOL, 'rate-limit');
        return;
      }

      const cap = role === 'extension' ? MAX_EXTENSION_FRAME_BYTES : MAX_FRAME_BYTES;
      if (data.length > cap) {
        log(`Closing connection: ${data.length}-byte frame exceeds the ${cap}-byte cap`);
        ws.close(1009, 'frame-too-large');
        return;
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
          ws.close(CLOSE_UNAUTHORIZED, 'handshake-required');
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
          ws.close(CLOSE_UNAUTHORIZED, 'unauthorized');
          return;
        }
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          log(`Closing connection: protocol version ${msg.protocolVersion} (bridge speaks ${PROTOCOL_VERSION})`);
          const reason = `Version mismatch: this bridge speaks protocol ${PROTOCOL_VERSION}, the client sent ${msg.protocolVersion}. Rebuild and reload.`;
          ws.close(CLOSE_VERSION, reason.slice(0, 120));
          return;
        }
        clearTimeout(handshakeTimer);
        identified = true;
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
          ws.close(CLOSE_PROTOCOL, 'unknown-role');
        }
        return;
      }

      if (!isValidMessage(msg)) {
        log(`Rejected invalid message: type=${msg?.type}, action=${msg?.action}`);
        // An agent asked for an action this bridge does not know: it is older than the companion that sent it (the
        // bridge outlives an npm update). Answer at once, instead of leaving the call to time out (E-21).
        if (!socketToProfile.has(ws) && msg?.type === 'action' && typeof msg.id === 'string' && typeof msg.action === 'string') {
          failAction(ws, msg.id, typeof msg.session === 'string' ? msg.session : '',
            `The running BrowserZap bridge (${BRIDGE_VERSION}) does not know "${String(msg.action).slice(0, 32)}": it is older than this companion. Restart your agent app; the new companion replaces the old bridge when it starts.`,
            'INVALID_ARGUMENT');
        }
        return;
      }

      // ── Route: from an extension ──
      const fromProfile = socketToProfile.get(ws);
      if (fromProfile) {
        if (msg.type === 'panel_request') {
          if (!panel || typeof msg.id !== 'string') return;
          panel.handle(msg.op, msg.args, { profile: fromProfile }).then((reply) => safeSend(ws, { type: 'panel_response', id: msg.id, ...reply }));
          return;
        }
        if (msg.type === 'profile_update') {
          const label = sanitizeSessionName(msg.label);
          const p = profiles.get(fromProfile);
          if (p) {
            // An empty name gives this install back its own "Profile N"; no other profile changes.
            p.label = label ? labels.rename(fromProfile, label) : labels.reset(fromProfile);
            log(`Profile renamed to "${p.label}"`);
            broadcastProfiles();
          }
          return;
        }
        if (msg.type === 'result' && typeof msg.id === 'string') inflight.delete(msg.id);
        const targetSession = msg.session;
        if (targetSession && agentSessions.has(targetSession)) {
          const agent = agentSessions.get(targetSession);
          if (agent.ws && agent.ws.readyState === WebSocket.OPEN) {
            agent.ws.send(data.toString());
          }
        }
        return;
      }

      // ── Route: from an agent ──
      const sessionId = socketToSession.get(ws);
      if (!sessionId) return;
      // Only an extension may talk to the panel runner or rename a profile.
      if (msg.type === 'panel_request' || msg.type === 'profile_update') return;
      if (msg.type === 'profiles_list' || msg.type === 'profile_select') {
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

      if (msg.type !== 'action') {
        if (msg.type === 'cancel') inflight.delete(msg.id);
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
      // A replaced extension connection is no longer its profile's socket, but
      // whatever was sent to it is lost all the same.
      for (const [id, entry] of inflight) {
        if (entry.extension === ws) {
          inflight.delete(id);
          failAction(entry.agentWs, id, entry.session,
            'The browser extension disconnected before it answered. The action may or may not have run; inspect the page before repeating it.');
        } else if (entry.agentWs === ws) {
          inflight.delete(id);
        }
      }
      const profileId = socketToProfile.get(ws);
      if (profileId) {
        socketToProfile.delete(ws);
        // Sessions stay bound to the profile: their actions wait for it to come back.
        if (profiles.get(profileId)?.ws === ws) {
          log(`Browser profile "${profiles.get(profileId).label}" disconnected`);
          profiles.delete(profileId);
          broadcastProfiles();
        }
        return;
      }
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
    if (released) log(`Released ${released} unread message(s) from "${session.name}"`);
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
      if (!orphan.profile && profiles.size === 1) bindSession(hello.session, [...profiles.keys()][0]);
      safeSend(ws, { type: 'session_started', session: hello.session, name: orphan.name, bridgeVersion: BRIDGE_VERSION, profiles: profiles.size });
      return;
    }
    const requested = typeof hello.session === 'string' && SESSION_ID_RE.test(hello.session) && !agentSessions.has(hello.session)
      ? hello.session
      : null;
    const sessionId = requested ?? crypto.randomUUID().slice(0, 8);
    const name = sanitizeSessionName(hello.name) ?? 'Agent';

    agentSessions.set(sessionId, { ws, name, profile: null });
    socketToSession.set(ws, sessionId);
    log(`Agent "${name}" connected (session: ${sessionId})`);

    // With exactly one profile connected, the session acts there (as before multi-profile).
    if (profiles.size === 1) bindSession(sessionId, [...profiles.keys()][0]);
    safeSend(ws, { type: 'session_started', session: sessionId, name, bridgeVersion: BRIDGE_VERSION, profiles: profiles.size });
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
    panel?.close();
    for (const client of wss.clients) {
      try { client.close(1001, 'server-shutdown'); } catch { /* best effort */ }
    }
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

/** Append-only daily log file for a background bridge; files older than 14 days are removed. */
function fileLogger() {
  const dir = path.join(configDir(), 'logs');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const cutoff = Date.now() - 14 * 86_400_000;
    for (const f of fs.readdirSync(dir)) {
      const m = /^bridge-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && Date.parse(m[1]) < cutoff) fs.unlinkSync(path.join(dir, f));
    }
  } catch { /* logging must never stop the bridge */ }
  return (msg) => {
    const now = new Date();
    try {
      fs.appendFileSync(path.join(dir, `bridge-${now.toISOString().slice(0, 10)}.log`), `${now.toISOString()} ${msg}\n`, { mode: 0o600 });
    } catch { /* best effort */ }
  };
}

module.exports = {
  createBridgeServer,
  isLoopbackAddress,
  isValidMessage,
  sanitizeSessionName,
  VALID_AGENT_ACTIONS,
  VALID_MESSAGE_TYPES,
  PROTOCOL_VERSION,
  BIND_HOST,
  DEFAULT_PORT,
  fileLogger,
  MAX_FRAME_BYTES,
  MAX_EXTENSION_FRAME_BYTES,
  MAX_PENDING_REQUESTS,
  MAX_MESSAGES_PER_SECOND,
  MAX_EXTENSION_MESSAGES_PER_SECOND,
};
