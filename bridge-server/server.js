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
 * docs/PHASE_1_REPORT.md:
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
const { version: BRIDGE_VERSION } = require('../package.json');
const { createPanelRunner } = require('./panel');

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_PORT = 9334;

// BROWSERZAP: SEC-01 — loopback only. Never 0.0.0.0.
const BIND_HOST = '127.0.0.1';

// 2: the task-level tool contract (docs/TOOL_CONTRACT.md). 3: side-panel workflow
// requests (panel_request / panel_response / panel_event, ADR-008). The
// extension must speak the same version; a mismatch closes with 4005.
const PROTOCOL_VERSION = 3;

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
  'status', 'inspect', 'navigate', 'click', 'fill', 'select_option', 'wait_for',
  'screenshot', 'press_key', 'scroll', 'pause', 'resume',
  'new_tab', 'list_tabs', 'switch_tab',
]);

const VALID_MESSAGE_TYPES = new Set([
  'action', 'cancel', 'ping', 'pong',
  'session_start', 'session_end', 'session_update',
  'result', 'event',
  // Side panel → bridge workflow requests (Phase 9). Accepted from the extension only.
  'panel_request',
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
 */
function createBridgeServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? BIND_HOST;
  const expectedSecret = options.secret ?? getOrCreateSecret();
  const log = options.log ?? ((msg) => process.stderr.write(`[browserzap-bridge] ${msg}\n`));

  const wss = new WebSocketServer({
    port,
    host,
    maxPayload: MAX_EXTENSION_FRAME_BYTES,
    verifyClient: ({ req }) => isLoopbackAddress(req.socket.remoteAddress),
  });

  // ─── State ─────────────────────────────────────────────────────────────────

  /** @type {WebSocket | null} */
  let extensionSocket = null;
  let extensionInstanceId = null;
  let extensionBrowser = null;

  /** @type {Map<string, { ws: WebSocket, name: string }>} */
  const agentSessions = new Map();
  /** @type {Map<WebSocket, string>} */
  const socketToSession = new Map();

  // The side panel's workflow runner: a built-in session that drives the
  // extension like an agent would, so every step gets the same checks.
  const panel = options.panel === false ? null : createPanelRunner({
    deliver: (msg, socket) => {
      if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) return false;
      deliverAction(msg, socket);
      return true;
    },
    toExtension: (msg) => sendToExtension(msg),
    log: (event, fields) => log(`panel ${event}${fields ? ` ${JSON.stringify(fields)}` : ''}`),
  });
  if (panel) agentSessions.set(panel.session, { ws: panel.socket, name: panel.sessionName });
  /** @type {Array<{ msg: object, agentWs: WebSocket, deadline: number }>} */
  const pendingForExtension = [];
  /**
   * Actions delivered to the extension and not yet answered. If that extension
   * connection drops, they can never be answered: fail them at once instead of
   * leaving the agent to its own 45 s deadline.
   * @type {Map<string, { agentWs: WebSocket, session: string, extension: WebSocket }>}
   */
  const inflight = new Map();

  function failAction(agentWs, id, session, message) {
    safeSend(agentWs, {
      type: 'result',
      id,
      session,
      success: false,
      code: 'BRIDGE_DISCONNECTED',
      error: message,
    });
  }

  function deliverAction(msg, agentWs) {
    if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) return;
    inflight.set(msg.id, { agentWs, session: msg.session, extension: extensionSocket });
    extensionSocket.send(JSON.stringify(msg));
  }

  function flushPendingToExtension() {
    while (pendingForExtension.length) {
      const { msg, agentWs } = pendingForExtension.shift();
      // The agent may have gone while its request was queued.
      if (agentWs.readyState !== WebSocket.OPEN) continue;
      deliverAction(msg, agentWs);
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
        if (!secretMatches(msg.token, expectedSecret)) {
          log('Closing connection: bad pairing token');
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
        return;
      }

      // ── Route ──
      if (ws === extensionSocket) {
        if (msg.type === 'panel_request') {
          if (!panel || typeof msg.id !== 'string') return;
          panel.handle(msg.op, msg.args).then((reply) => safeSend(ws, { type: 'panel_response', id: msg.id, ...reply }));
          return;
        }
        if (msg.type === 'result' && typeof msg.id === 'string') inflight.delete(msg.id);
        const targetSession = msg.session;
        if (targetSession && agentSessions.has(targetSession)) {
          const agent = agentSessions.get(targetSession);
          if (agent.ws.readyState === WebSocket.OPEN) {
            agent.ws.send(data.toString());
          }
        }
        return;
      }

      const sessionId = socketToSession.get(ws);
      if (!sessionId) return;
      // Only the extension may talk to the panel runner.
      if (msg.type === 'panel_request') return;

      if (msg.type === 'session_update') {
        const session = agentSessions.get(sessionId);
        const name = sanitizeSessionName(msg.name);
        if (session && name) {
          session.name = name;
          msg.name = name;
          log(`Agent "${session.name}" renamed (session: ${sessionId})`);
        } else {
          return;
        }
      }
      // The bridge, not the agent, decides which session a message belongs to.
      msg.session = sessionId;
      if (msg.type === 'action' && !msg.id.startsWith(`${sessionId}-`)) {
        msg.id = `${sessionId}-${msg.id}`.slice(0, 128);
      }

      if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
        if (msg.type === 'action') {
          if (pendingForExtension.length >= MAX_PENDING_REQUESTS) {
            failAction(ws, msg.id, sessionId,
              'Too many requests are already queued waiting for the browser extension.');
            return;
          }
          pendingForExtension.push({ msg, agentWs: ws, deadline: Date.now() + PENDING_TIMEOUT_MS });
          return;
        }
      }

      if (msg.type === 'cancel') inflight.delete(msg.id);
      if (msg.type === 'action') deliverAction(msg, ws);
      else sendToExtension(msg);
    });

    ws.on('close', () => {
      clearTimeout(handshakeTimer);
      // A replaced extension connection is no longer `extensionSocket`, but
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
      if (ws === extensionSocket) {
        log('Browser extension disconnected');
        extensionSocket = null;
        extensionInstanceId = null;
        extensionBrowser = null;
      } else {
        const sessionId = socketToSession.get(ws);
        if (sessionId) {
          const session = agentSessions.get(sessionId);
          log(`Agent "${session?.name}" disconnected (session: ${sessionId})`);
          agentSessions.delete(sessionId);
          socketToSession.delete(ws);
          sendToExtension({ type: 'session_end', session: sessionId });
        }
      }
    });

    ws.on('error', () => {});
  });

  function acceptExtension(ws, hello) {
    const incomingId = typeof hello.instanceId === 'string' ? hello.instanceId : null;
    const incomingBrowser = typeof hello.browser === 'string' ? hello.browser : 'unknown';

    if (extensionSocket && extensionSocket.readyState === WebSocket.OPEN) {
      const bothIdentified = Boolean(incomingId && extensionInstanceId);
      const differentInstalls = bothIdentified && incomingId !== extensionInstanceId;

      if (differentInstalls) {
        // Two different installs want the slot. Fails closed — no silent eviction.
        const detail =
          `${extensionBrowser === 'chrome' ? 'Chrome' : extensionBrowser === 'firefox' ? 'Firefox' : 'Another browser'} ` +
          `is already connected to this bridge. Only one browser can attach at a time.`;
        log(`Rejecting extension connection — bridge held by ${extensionBrowser || 'unknown'}`);
        safeSend(ws, { type: 'event', event: 'rejected', data: { reason: detail } });
        ws.close(CLOSE_CONFLICT, `extension-already-attached-${extensionBrowser || 'unknown'}`);
        return false;
      }

      log('Browser extension reconnected (replacing old connection)');
      extensionSocket.close(CLOSE_REPLACED, 'Replaced by new extension connection');
    }

    extensionSocket = ws;
    extensionInstanceId = incomingId;
    extensionBrowser = incomingBrowser;
    log(`Browser extension connected (${incomingBrowser}, ${incomingId ? incomingId.slice(0, 8) : 'no-id'})`);

    safeSend(ws, {
      type: 'event',
      event: 'connected',
      data: { protocolVersion: PROTOCOL_VERSION },
    });

    for (const [sessionId, session] of agentSessions) {
      sendToExtension({ type: 'session_start', session: sessionId, name: session.name });
    }

    flushPendingToExtension();
    return true;
  }

  function acceptAgent(ws, hello) {
    const requested = typeof hello.session === 'string' && SESSION_ID_RE.test(hello.session) && !agentSessions.has(hello.session)
      ? hello.session
      : null;
    const sessionId = requested ?? crypto.randomUUID().slice(0, 8);
    const name = sanitizeSessionName(hello.name) ?? 'Agent';

    agentSessions.set(sessionId, { ws, name });
    socketToSession.set(ws, sessionId);
    log(`Agent "${name}" connected (session: ${sessionId})`);

    sendToExtension({ type: 'session_start', session: sessionId, name });
    safeSend(ws, { type: 'session_started', session: sessionId, name, bridgeVersion: BRIDGE_VERSION });
  }

  function sendToExtension(msg) {
    if (extensionSocket && extensionSocket.readyState === WebSocket.OPEN) {
      extensionSocket.send(JSON.stringify(msg));
    }
  }

  function safeSend(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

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
  MAX_FRAME_BYTES,
  MAX_EXTENSION_FRAME_BYTES,
  MAX_PENDING_REQUESTS,
  MAX_MESSAGES_PER_SECOND,
  MAX_EXTENSION_MESSAGES_PER_SECOND,
};
