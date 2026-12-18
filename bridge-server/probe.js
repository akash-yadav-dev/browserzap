/**
 * BrowserZap — "is a bridge there, and which one?"
 *
 * Shared by the MCP server (start a bridge only if none listens), the health
 * check and `npm run bridge:restart`. Never prints or logs the token.
 */

'use strict';

const net = require('net');
const { execFileSync } = require('child_process');
const { systemExecutable } = require('./system-bin');
const { WebSocket } = require('ws');

const { BIND_HOST, PROTOCOL_VERSION } = require('./constants');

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
        if (msg.type === 'session_started') {
          // A probe's session ends with its socket: say goodbye on close, so the
          // bridge does not keep it for the reconnect grace period (D-38).
          const close = ws.close.bind(ws);
          ws.close = (...args) => {
            try { ws.send(JSON.stringify({ type: 'session_end', session: msg.session })); } catch { /* closing anyway */ }
            close(...args);
          };
          finish({ ok: true, ws, session: msg.session, bridgeVersion: typeof msg.bridgeVersion === 'string' ? msg.bridgeVersion : null });
        }
        else if (msg.type === 'event' && msg.event === 'rejected') finish({ ok: false, code: 4002, reason: 'bridge rejected the client' });
      } catch { /* ignore unparseable frames; the timer covers a stuck handshake */ }
    });
    ws.on('close', (code, reason) => finish({ ok: false, code, reason: String(reason || '') }));
    ws.on('error', (err) => finish({ ok: false, code: 0, reason: err.code || err.message }));
  });
}

/**
 * Ask the bridge which Chrome profiles are connected (`browserzap doctor`).
 *
 * Connects like helloProbe, then sends the bridge's own `profiles_list`
 * request (answered by server.js with `{ type: 'bridge_reply', id, ok, data }`)
 * and ends its session on close as helloProbe does, so no session lingers.
 * Resolves { ok: true, profiles } or { ok: false, profiles: [] }. Never logs
 * the token.
 */
function listProfiles({ port, token, session, name, timeoutMs = 2000 }) {
  const requestId = 'doctor-profiles';
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${BIND_HOST}:${port}`);
    let settled = false;
    const finish = (result, { gracefully = false } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (gracefully) ws.close();
        else ws.terminate();
      } catch { /* already closed */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, profiles: [] }), timeoutMs);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', role: 'agent', token: token ?? '', protocolVersion: PROTOCOL_VERSION, session, name }));
    });
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return; // the timer covers a stuck handshake
      }
      if (msg.type === 'session_started') {
        // Same rule as helloProbe: a probe's session ends with its socket.
        const close = ws.close.bind(ws);
        ws.close = (...closeArgs) => {
          try { ws.send(JSON.stringify({ type: 'session_end', session: msg.session })); } catch { /* closing anyway */ }
          close(...closeArgs);
        };
        ws.send(JSON.stringify({ type: 'profiles_list', id: requestId }));
        return;
      }
      if (msg.type === 'bridge_reply' && msg.id === requestId) {
        const profiles = msg.data?.profiles ?? msg.evidence?.profiles;
        finish(Array.isArray(profiles) ? { ok: true, profiles } : { ok: false, profiles: [] }, { gracefully: true });
      }
    });
    ws.on('close', () => finish({ ok: false, profiles: [] }));
    ws.on('error', () => finish({ ok: false, profiles: [] }));
  });
}

/** The protocol a refusing bridge says it speaks ("Version mismatch: this bridge speaks protocol 2, …"), or null. */
function bridgeProtocolFrom(reason) {
  const m = /speaks protocol (\d+)/.exec(String(reason || ''));
  return m ? Number(m[1]) : null;
}

/** PIDs of node processes listening on 127.0.0.1:<port>. Never anything that is not node. */
function nodePidsOnPort(port) {
  const pids = new Set();
  try {
    if (process.platform === 'win32') {
      const lines = execFileSync(systemExecutable('netstat'), ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/);
      for (const line of lines) {
        const cols = line.trim().split(/\s+/);
        if (cols[1] === `${BIND_HOST}:${port}` && cols[3] === 'LISTENING') pids.add(cols[4]);
      }
      return [...pids].filter((pid) => /node\.exe/i.test(execFileSync(systemExecutable('tasklist'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })));
    }
    for (const pid of execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split(/\s+/).filter(Boolean)) {
      // `comm` can be Node's thread name ("MainThread") on Linux; the command line names node.
      if (/(^|\/)node(\.exe)?(\s|$)/i.test(execFileSync('ps', ['-p', pid, '-o', 'args='], { encoding: 'utf8' }).trim())) pids.add(pid);
    }
  } catch { /* netstat/lsof missing or nothing found */ }
  return [...pids];
}

/**
 * Is what listens on `port` a BrowserZap bridge, whatever its secret or version? A bridge answers a hello with a token it
 * does not know by closing with one of its own codes (4001 to 4005: replaced, conflict, unauthorized, protocol, version),
 * which an old or differently-keyed bridge does too. Another node program on the port never does.
 */
async function isBrowserZapBridge(port) {
  const hello = await helloProbe({ port, token: '', session: 'identify', name: 'identify', timeoutMs: PROBE_IDENTIFY_MS });
  if (hello.ok) {
    hello.ws.close();
    return true;
  }
  // A bridge at its unauthenticated-socket cap still answers, with 1013 (try again later).
  return (hello.code >= 4001 && hello.code <= 4005) || (hello.code === 1013 && hello.reason === 'too-many-connections');
}
const PROBE_IDENTIFY_MS = 3000;

/** Stop the node processes holding the port and wait (bounded) until it is free. Only a BrowserZap bridge is ever stopped. */
async function stopBridgeOnPort(port) {
  if (!(await isBrowserZapBridge(port))) return [];
  const pids = nodePidsOnPort(port);
  for (const pid of pids) {
    try {
      if (process.platform === 'win32') execFileSync(systemExecutable('taskkill'), ['/PID', pid, '/F'], { stdio: 'ignore', windowsHide: true });
      else process.kill(Number(pid), 'SIGTERM');
    } catch { /* already gone */ }
  }
  for (let i = 0; i < 20 && (await isListening(port)); i++) await new Promise((resolve) => setTimeout(resolve, 150));
  return pids;
}

module.exports = { isListening, helloProbe, listProfiles, bridgeProtocolFrom, nodePidsOnPort, stopBridgeOnPort, isBrowserZapBridge };
