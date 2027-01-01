'use strict';

/**
 * BrowserZap — the MCP server's connection to the bridge.
 *
 * One WebSocket to the loopback bridge (docs/ARCHITECTURE.md), opened as an agent with the pairing secret: the hello,
 * the session the bridge registers, requests the bridge answers itself (`bridge_reply`, the Chrome-profile calls),
 * the small session updates (name, "listening", the tab a chat reply belongs in), the reconnect after a drop and the
 * goodbye at exit. It was the "Bridge Connection" and "Start or Connect to Bridge" sections of mcp-server.js and moved
 * here unchanged.
 *
 * It knows nothing about what the frames mean. Result frames go to `actions` (the action client of executor.js), and
 * the four things the bridge pushes that other parts of the server care about are handed on through `hooks`
 * (session_started, profiles_changed, feedback_new, user_handoff), plus `disconnected`: whoever keeps a cache that
 * only a live connection keeps fresh (the profile count, the unread-feedback flag) resets it there.
 *
 * State, one set per `createBridgeLink` call: the socket, whether the bridge registered the session, its version, why
 * it last closed, the callers waiting for a session, the requests waiting for a `bridge_reply`, the pairing secret
 * (read once, never logged).
 */

const { WebSocket } = require('ws');
const { getOrCreateSecret } = require('./secret');
const { BIND_HOST, PROTOCOL_VERSION } = require('./constants');
const { ensureBridge: ensureBridgeListening } = require('./ensure-bridge');

/** The head of a result frame, the shape the bridge's fast relay checks (server.js RESULT_HEAD_RE). */
const UNREADABLE_RESULT_RE = /^\{"type":"result","id":"([A-Za-z0-9_-]{1,128})"/;

/**
 * @param {object} options
 * @param {number} options.port the bridge's loopback port
 * @param {string} options.session this MCP server's session id
 * @param {string} options.serverVersion this package's version (compared with the bridge's)
 * @param {string|null} options.preferredProfile BROWSERZAP_PROFILE: selected once the session is registered
 * @param {() => string} options.getSessionName the name the session carries now (it can be renamed)
 * @param {*} options.log (event, fields) -> void
 * @param {{ deliver: (msg: object) => void, failAll: (code: string, message: string, errorCode: string) => void }} options.actions
 * @param {{ sessionStarted: Function, profilesChanged: Function, feedbackNew: Function, userHandoff: Function, disconnected: Function }} options.hooks
 */
function createBridgeLink({
  port: BRIDGE_PORT, session: SESSION_ID, serverVersion: SERVER_VERSION, preferredProfile: PREFERRED_PROFILE,
  getSessionName, log, actions, hooks,
}) {
  // ─── Bridge Connection ───────────────────────────────────────────────────────

  let ws = null;
  let sessionStarted = false;
  // Only this live MCP process remembers where its actions ran. Never persist a binding across tasks.
  let resumeProfile;
  /** The bridge's package version (null from bridges before 0.3.1). */
  let bridgeVersion = null;
  let lastCloseCode = null;
  let lastCloseReason = '';
  const sessionWaiters = [];

  // Read once at startup. The bridge reads the same file, so both sides agree
  // without any secret ever crossing the wire in the clear or being logged.
  let PAIRING_TOKEN = null;
  function pairingToken() {
    if (PAIRING_TOKEN) return PAIRING_TOKEN;
    try {
      PAIRING_TOKEN = getOrCreateSecret();
    } catch (err) {
      log('secret_unreadable', { message: err.message });
      PAIRING_TOKEN = '';
    }
    return PAIRING_TOKEN;
  }

  function connectToBridge() {
    ws = new WebSocket(`ws://${BIND_HOST}:${BRIDGE_PORT}`);

    ws.on('open', () => {
      // Authenticate first. The bridge closes any connection that sends anything
      // other than a valid `hello` as its first frame.
      ws.send(JSON.stringify({
        type: 'hello',
        role: 'agent',
        token: pairingToken(),
        protocolVersion: PROTOCOL_VERSION,
        session: SESSION_ID,
        trackProfile: true,
        resumeProfile,
        name: getSessionName(),
      }));
    });

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        // A result the bridge relayed unparsed (a large one, F18) that is not valid JSON: its id is in the first bytes,
        // so the call fails now instead of waiting for its deadline (R1-10). Anything else unreadable is dropped.
        const id = UNREADABLE_RESULT_RE.exec(data.toString('latin1', 0, 160))?.[1];
        if (id) {
          actions.deliver({ type: 'result', id, success: false, code: 'INTERNAL',
            error: 'The browser sent a result that could not be read. The action may or may not have run; inspect the page before repeating it.' });
        }
        return;
      }
      if (msg.type === 'bridge_reply' && bridgeReplies.has(msg.id)) {
        const entry = bridgeReplies.get(msg.id);
        bridgeReplies.delete(msg.id);
        entry.resolve(msg);
        return;
      }
      if (msg.type === 'session_profile' && typeof msg.profile === 'string') {
        resumeProfile = msg.profile;
        return;
      }
      if (msg.type === 'session_started') {
        sessionStarted = true;
        bridgeVersion = typeof msg.bridgeVersion === 'string' ? msg.bridgeVersion : null;
        if (bridgeVersion !== SERVER_VERSION) log('bridge_version_differs', { bridge: bridgeVersion, server: SERVER_VERSION });
        lastCloseCode = null;
        log('session_registered');
        // A bridge that pushes profile and feedback changes (`events`, additive) lets every call skip the per-call
        // profiles_list round trip and the feedback folder read; an older bridge keeps the old checks (F17).
        const pushes = msg.events === true;
        hooks.sessionStarted(pushes, msg.profiles);
        sessionWaiters.splice(0).forEach((wake) => wake());
        if (PREFERRED_PROFILE) {
          bridgeRequest('profile_select', { profile: PREFERRED_PROFILE })
            .then((r) => log(r.ok ? 'profile_selected' : 'profile_select_failed', r.ok ? {} : { code: r.error?.code }))
            .catch(() => {});
        }
        return;
      }
      // The person sent a message or notes from the side panel: a waiting feedback_wait reads it now (feedbackWait).
      if (msg.type === 'event' && msg.event === 'profiles_changed') {
        hooks.profilesChanged(msg.data?.count);
        return;
      }
      if (msg.type === 'event' && msg.event === 'feedback_new') {
        hooks.feedbackNew();
        return;
      }
      // The person pressed Stop on the page (or took control in the side panel):
      // a background batch stops with the step in flight.
      if (msg.type === 'event' && msg.event === 'user_handoff') {
        hooks.userHandoff();
      }
      actions.deliver(msg);
    });

    ws.on('close', (code, reason) => {
      sessionStarted = false;
      // Nothing is pushed while disconnected: fall back to asking (profiles) and reading (feedback) until the next session.
      hooks.disconnected();
      lastCloseCode = code;
      lastCloseReason = reason ? reason.toString() : '';
      const fatal = code === 4003 || code === 4005;
      const errorCode = fatal ? 'BRIDGE_UNAUTHORIZED' : 'BRIDGE_DISCONNECTED';
      actions.failAll('BRIDGE_DISCONNECTED', describeBridgeProblem(), errorCode);
      // No bridge_reply can arrive for these any more: answer them now instead of waiting out their deadline.
      failBridgeReplies(describeBridgeProblem(), errorCode);
      if (fatal) {
        // Not transient: a wrong token or a version mismatch needs the user.
        log('bridge_rejected', { code });
        return;
      }
      log('bridge_disconnected', { code });
      setTimeout(connectToBridge, 2000);
    });

    ws.on('error', () => {});
  }

  function describeBridgeProblem() {
    if (lastCloseCode === 4003) {
      return 'The bridge rejected this server\'s pairing token. Run "browserzap doctor" for details; "browserzap restart-bridge" replaces a bridge from another install.';
    }
    if (lastCloseCode === 4005) {
      return `${lastCloseReason || 'The bridge speaks a different protocol version.'} Restart the bridge and this MCP server after rebuilding.`;
    }
    return 'The local BrowserZap bridge is not reachable. Run "browserzap doctor" and check that the extension is loaded in Chrome.';
  }

  function ensureSession(timeoutMs = 3000) {
    if (sessionStarted && ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = sessionWaiters.indexOf(wake);
        if (i >= 0) sessionWaiters.splice(i, 1);
        reject(Object.assign(new Error(describeBridgeProblem()), { code: 'BRIDGE_DISCONNECTED' }));
      }, timeoutMs);
      function wake() {
        clearTimeout(timer);
        resolve();
      }
      sessionWaiters.push(wake);
    });
  }

  function updateSessionName(name) {
    if (sessionStarted && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'session_update', session: SESSION_ID, name }));
    }
  }

  /** The side panel shows "listening" while feedback_wait runs. */
  function updateListening(listening) {
    if (sessionStarted && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'session_update', session: SESSION_ID, listening }));
    }
  }

  /**
   * The tab the last batch came from: the extension shows this session's replies there. Needed when the person
   * writes from a tab no agent owned — the batch is unaddressed, but the answer still belongs in that tab.
   */
  function updateChatTab(tabId) {
    if (sessionStarted && ws?.readyState === WebSocket.OPEN && Number.isInteger(tabId) && tabId >= 0) {
      ws.send(JSON.stringify({ type: 'session_update', session: SESSION_ID, chatTabId: tabId }));
    }
  }

  /**
   * Requests answered by the bridge itself (Chrome profiles), matched by id.
   * @type {Map<string, { resolve: (msg: object) => void, reject: (err: Error) => void, timer: NodeJS.Timeout }>}
   */
  const bridgeReplies = new Map();
  let bridgeSeq = 0;
  function bridgeRequest(type, payload = {}, timeoutMs = 3000) {
    return ensureSession().then(() => new Promise((resolve, reject) => {
      const id = `${SESSION_ID}-b${++bridgeSeq}`;
      const timer = setTimeout(() => {
        bridgeReplies.delete(id);
        reject(Object.assign(new Error('The bridge did not answer. It may be an older version: run "browserzap restart-bridge".'), { code: 'BRIDGE_DISCONNECTED' }));
      }, timeoutMs);
      bridgeReplies.set(id, {
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (err) => { clearTimeout(timer); reject(err); },
        timer,
      });
      ws.send(JSON.stringify({ type, id, ...payload }));
    }));
  }

  /**
   * The socket went away: no bridge_reply can arrive for the requests waiting on it. Failing them at once is what keeps
   * a per-profile request from sitting out its whole deadline (a four-profile probe waits 53 s) after a disconnect.
   */
  function failBridgeReplies(message, code = 'BRIDGE_DISCONNECTED') {
    for (const [id, entry] of bridgeReplies) {
      bridgeReplies.delete(id);
      entry.reject(Object.assign(new Error(message), { code }));
    }
  }

  async function ensureBridge() {
    await ensureBridgeListening({ port: BRIDGE_PORT, token: pairingToken(), session: SESSION_ID, log });
    connectToBridge();
  }

  /** Send one frame to the bridge; false when the socket is not open (the action client answers BRIDGE_DISCONNECTED). */
  function send(msg) {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  /** What browser_status reports about the connection. */
  function state() {
    return { sessionStarted, bridgeVersion, lastCloseCode };
  }

  /**
   * Say goodbye and call `exit`: the bridge then ends the session (and the extension closes its tabs) at once,
   * instead of waiting the grace period it gives a connection that merely dropped (D-38). The goodbye gets a moment
   * to be written, never more.
   */
  function leave(exit) {
    if (ws?.readyState === WebSocket.OPEN && sessionStarted) {
      setTimeout(exit, 1000);
      ws.send(JSON.stringify({ type: 'session_end', session: SESSION_ID }), () => {
        ws.close();
        exit();
      });
      return;
    }
    if (ws) ws.close();
    exit();
  }

  return {
    ensureBridge, ensureSession, bridgeRequest, updateSessionName, updateListening, updateChatTab,
    describeBridgeProblem, send, state, leave,
  };
}

module.exports = { createBridgeLink };
