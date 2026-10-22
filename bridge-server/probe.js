/**
 * BrowserZap — "is a bridge there, and which one?"
 *
 * Shared by the MCP server (start a bridge only if none listens), the health
 * check and `npm run bridge:restart`. Never prints or logs the token.
 */

'use strict';

const net = require('net');
const { WebSocket } = require('ws');

const { BIND_HOST, PROTOCOL_VERSION } = require('./server');

/** Whether anything accepts TCP connections on host:port. */
function isListening(port, host = BIND_HOST, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (reachable) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

/**
 * Say hello as an agent with the current protocol.
 *
 * Resolves { ok: true, ws, session } when the bridge accepts (the socket stays
 * open for the caller, who must close it), or { ok: false, code, reason } with
 * the WebSocket close code (4003 bad token, 4005 other protocol version) or
 * code 0 when nothing answered as a bridge in time.
 */
function helloProbe({ port, token, session, name, timeoutMs = 3000 }) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${BIND_HOST}:${port}`);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!result.ok) {
        try { ws.terminate(); } catch { /* already closed */ }
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, code: 0, reason: 'no answer in time' }), timeoutMs);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: token ?? '', protocolVersion: PROTOCOL_VERSION, session, name }));
    });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === 'session_started') finish({ ok: true, ws, session: msg.session });
        else if (msg.type === 'event' && msg.event === 'rejected') finish({ ok: false, code: 4002, reason: 'bridge rejected the client' });
      } catch { /* ignore unparseable frames; the timer covers a stuck handshake */ }
    });
    ws.on('close', (code, reason) => finish({ ok: false, code, reason: String(reason || '') }));
    ws.on('error', (err) => finish({ ok: false, code: 0, reason: err.code || err.message }));
  });
}

module.exports = { isListening, helloProbe };
