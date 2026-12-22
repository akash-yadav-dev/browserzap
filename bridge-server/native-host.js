#!/usr/bin/env node

'use strict';
/**
 * BrowserZap — Chrome native messaging host `com.browserzap.bridge`.
 *
 * This process is deliberately small. It holds no authority and relays no
 * page data: Chrome starts it for one `hello`, it makes sure a bridge is
 * listening, and it answers with the install token and port. The extension
 * then connects over the existing authenticated loopback WebSocket, which
 * remains the only data channel (docs/ADR/ADR-002-transports.md,
 * docs/ADR/ADR-010-native-messaging-host.md).
 *
 * Wire format (Chrome's native messaging framing):
 *   4-byte little-endian length, then that many bytes of UTF-8 JSON.
 *   Host → Chrome messages are capped at 1 MiB by Chrome; ours is tiny.
 *   NOTHING except framed replies may ever be written to stdout — every log
 *   line goes to the bridge log file instead.
 *
 * Exit behaviour: handles one request, replies, exits. Chrome starts a new
 * process for each sendNativeMessage() call; a process also exits when stdin
 * closes or after a bounded wait with no request.
 */

const { getOrCreateSecret, configDir } = require('./secret');
const { DEFAULT_PORT, PROTOCOL_VERSION, fileLogger } = require('./constants');
const { ensureBridge } = require('./ensure-bridge');
const { helloProbe } = require('./probe');
const { HOST_NAME, allowedOrigins, allowedExtensionIds } = require('./extension-id');

/** Inbound frames above this are rejected before parsing. Chrome's own host→Chrome cap is 1 MiB. */
const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Give up on a request that never arrives; Chrome sends one immediately. */
const REQUEST_TIMEOUT_MS = 30_000;

/** How long the bridge may take to answer a verification hello. */
const VERIFY_TIMEOUT_MS = 2000;

class FramingError extends Error {}

/** One framed message: 4-byte little-endian length + UTF-8 JSON. */
function encodeMessage(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_MESSAGE_BYTES) {
    throw new FramingError(`message of ${body.length} bytes exceeds the ${MAX_MESSAGE_BYTES}-byte limit`);
  }
  const frame = Buffer.allocUnsafe(4 + body.length);
  frame.writeUInt32LE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

/**
 * Decode the first complete frame in `buffer`.
 *
 * Returns null when more bytes are needed, otherwise `{ message, rest }`.
 * Throws FramingError for an oversized length, an empty frame or invalid JSON.
 */
function decodeMessage(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new FramingError('decoder needs a Buffer');
  if (buffer.length < 4) return null;
  const length = buffer.readUInt32LE(0);
  if (length > MAX_MESSAGE_BYTES) {
    throw new FramingError(`message of ${length} bytes exceeds the ${MAX_MESSAGE_BYTES}-byte limit`);
  }
  if (length === 0) throw new FramingError('empty message');
  if (buffer.length < 4 + length) return null;
  const body = buffer.subarray(4, 4 + length);
  let message;
  try {
    message = JSON.parse(body.toString('utf8'));
  } catch {
    throw new FramingError('message is not valid JSON');
  }
  return { message, rest: buffer.subarray(4 + length) };
}

function configuredPort() {
  const raw = process.env.BROWSERZAP_BRIDGE_PORT || process.env.BRIDGE_PORT || '';
  const port = parseInt(raw, 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT;
}

/**
 * `fileLogger()` creates the log folder and prunes old files, so it is built once per config folder and not for every
 * line (a request writes several). It is rebuilt when the folder changes (tests point BROWSERZAP_HOME elsewhere).
 */
let logger = null;
let loggerDir = null;

function logLine(event, fields = {}) {
  try {
    const dir = configDir();
    if (!logger || loggerDir !== dir) {
      logger = fileLogger();
      loggerDir = dir;
    }
    logger(JSON.stringify({ ts: new Date().toISOString(), host: HOST_NAME, event, ...fields }));
  } catch {
    // Logging must never break the helper.
  }
}

/**
 * Answer one `hello`: ensure a real BrowserZap bridge is listening, then hand
 * back the port and the install token. The token is never logged.
 */
async function handleRequest(request, options = {}) {
  const ensure = options.ensureBridge ?? ensureBridge;
  const probe = options.helloProbe ?? helloProbe;
  const token = (options.getSecret ?? getOrCreateSecret)();
  const port = options.port ?? configuredPort();

  if (!request || typeof request !== 'object' || request.type !== 'hello') {
    logLine('request_rejected', { reason: 'expected a hello request' });
    return { type: 'error', error: 'unsupported_request' };
  }

  const listening = await ensure({
    port,
    token,
    session: 'native-host',
    log: logLine,
  }).catch((err) => {
    logLine('bridge_ensure_failed', { message: err.message });
    return false;
  });
  if (!listening) {
    logLine('bridge_unavailable', { port });
    return { type: 'error', error: 'bridge_unavailable' };
  }

  // "Something is listening" is not enough: confirm it is this install's
  // authenticated BrowserZap bridge before handing over the token.
  const verified = await probe({
    port,
    token,
    session: 'native-host-probe',
    name: 'native host',
    timeoutMs: VERIFY_TIMEOUT_MS,
  });
  if (!verified.ok) {
    logLine('bridge_not_verified', { port, code: verified.code });
    // 4003: a BrowserZap bridge is listening but holds another install's secret
    // (D-39). The extension shows the fix instead of staying grey.
    return { type: 'error', error: verified.code === 4003 ? 'bridge_foreign' : 'bridge_unavailable' };
  }
  verified.ws.close();
  logLine('hello_served', { port });
  return { type: 'hello', port, token, protocolVersion: PROTOCOL_VERSION };
}

/**
 * Whether Chrome's reported caller origin may start this helper.
 *
 * Defense in depth: allowed_origins in the host manifest is the real control.
 * Chrome may pass no origin at all, and anything that is not a
 * chrome-extension:// origin is not ours to judge here. The set of extension
 * ids comes from `dir` (store id only, plus the unpacked id after
 * `browserzap setup --dev`), so it is the same answer `setup` wrote.
 */
function isAllowedOrigin(origin, { dir } = {}) {
  if (typeof origin !== 'string' || !origin.startsWith('chrome-extension://')) return true;
  try {
    return allowedOrigins(allowedExtensionIds({ dir })).includes(origin);
  } catch {
    return false; // a config dir we cannot read allows nothing beyond the manifest
  }
}

function main() {
  // Defense in depth: allowed_origins is the real control, but refuse a caller
  // that is not the BrowserZap extension if Chrome tells us who it is.
  const origin = process.argv[2];
  if (!isAllowedOrigin(origin, { dir: configDir() })) {
    logLine('wrong_origin');
    process.exit(1);
  }

  let buffer = Buffer.alloc(0);
  let handled = false;
  const timer = setTimeout(() => {
    logLine('no_request');
    process.exit(1);
  }, REQUEST_TIMEOUT_MS);
  timer.unref();

  const fail = (reason) => {
    logLine('bad_frame', { reason });
    process.exit(1);
  };

  process.stdin.on('data', (chunk) => {
    if (handled) return;
    buffer = Buffer.concat([buffer, chunk]);
    let frame;
    try {
      frame = decodeMessage(buffer);
    } catch (err) {
      handled = true;
      fail(err.message);
      return;
    }
    if (!frame) return;
    handled = true;
    clearTimeout(timer);
    handleRequest(frame.message)
      .then((reply) => {
        // stdout carries framed replies only. The callback runs once flushed.
        process.stdout.write(encodeMessage(reply), () => process.exit(0));
      })
      .catch((err) => {
        logLine('request_failed', { message: err.message });
        process.exit(1);
      });
  });

  process.stdin.on('end', () => {
    if (!handled) {
      logLine('stdin_closed');
      process.exit(1);
    }
  });
}

if (require.main === module) main();

module.exports = {
  MAX_MESSAGE_BYTES,
  REQUEST_TIMEOUT_MS,
  FramingError,
  encodeMessage,
  decodeMessage,
  handleRequest,
  configuredPort,
  isAllowedOrigin,
};
