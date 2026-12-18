'use strict';
/**
 * "Make sure a bridge is listening on this port."
 *
 * Shared by the MCP server (which then connects to it as a client) and the
 * native messaging host (which only needs one to exist so it can hand the
 * extension a token). Extracted from mcp-server.js without changing what it
 * does: the same probes, the same log events, the same bounded start-up wait.
 *
 * Everything here is bounded (docs/ADR/ADR-007-waiting-and-timeouts.md): a
 * fixed number of short polls, never a fixed sleep and never an unbounded wait.
 */

const path = require('path');
const { spawn } = require('child_process');

const { BIND_HOST, DEFAULT_PORT, PROTOCOL_VERSION } = require('./constants');
const { isListening, helloProbe, bridgeProtocolFrom, stopBridgeOnPort } = require('./probe');

/** Attempts and spacing for the start-up wait: at most 2 s (20 × 100 ms). */
const START_ATTEMPTS = 20;
const START_INTERVAL_MS = 100;
const PROBE_TIMEOUT_MS = 3000;

/**
 * A bridge left running from before an update speaks an older protocol and
 * refuses this server and the updated extension ("Version mismatch"). It is a
 * BrowserZap bridge (it answered our hello with 4005 and its protocol), older
 * than us, and a node process on the loopback port: replace it, the same way
 * `npm run bridge:restart` does (audit AU-13). A newer bridge is never touched;
 * then this caller is the outdated one and says so.
 */
const { version: OUR_VERSION } = require('../package.json');

/** True when release `a` is older than `b` (numeric major.minor.patch; anything after a "-" is ignored). */
function olderVersion(a, b) {
  const parts = (v) => String(v).split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

async function replaceOutdatedBridge({ port, token, session, log = () => {} }) {
  const hello = await helloProbe({
    port,
    token,
    session: `${session}-probe`,
    name: 'version check',
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  if (hello.ok) {
    hello.ws.close();
    // Same protocol, older release: it would refuse the tools this companion added (an npm update while the bridge
    // kept running; backlog E-21). Replace it like an outdated protocol.
    if (hello.bridgeVersion && olderVersion(hello.bridgeVersion, OUR_VERSION)) {
      log('bridge_outdated', { theirs: hello.bridgeVersion, ours: OUR_VERSION });
      const stopped = await stopBridgeOnPort(port);
      log('bridge_replaced', { stopped: stopped.length });
    }
    return;
  }
  if (hello.code !== 4005) return;
  const theirs = bridgeProtocolFrom(hello.reason);
  if (theirs === null || theirs >= PROTOCOL_VERSION) {
    log('bridge_newer', { theirs, ours: PROTOCOL_VERSION });
    return;
  }
  log('bridge_outdated', { theirs, ours: PROTOCOL_VERSION });
  const stopped = await stopBridgeOnPort(port);
  log('bridge_replaced', { stopped: stopped.length });
}

/**
 * Ensure a bridge listens on `port`, starting a detached one if needed.
 *
 * Resolves true when something accepts connections on the loopback port
 * afterwards (which may still be an unrelated process — callers that need a
 * real BrowserZap bridge send a `hello` with probe.helloProbe afterwards).
 *
 * @param {object} options
 * @param {number} [options.port]
 * @param {string} options.token       install token, used only by the version probe
 * @param {string} options.session     short id for probe session names and logs
 * @param {(event: string, fields?: object) => void} [options.log]
 * @param {typeof spawn} [options.spawnProcess]  injected in tests
 */
async function ensureBridge({
  port = DEFAULT_PORT,
  token,
  session = 'ensure',
  log = () => {},
  spawnProcess = spawn,
}) {
  if (await isListening(port)) {
    log('bridge_found', { port });
    await replaceOutdatedBridge({ port, token, session, log }).catch((err) => {
      log('bridge_check_failed', { message: err.message });
    });
  }
  if (!(await isListening(port))) {
    log('bridge_starting', { port });
    try {
      const child = spawnProcess(
        process.execPath,
        [path.join(__dirname, 'server.js'), '--port', String(port), '--log-file'],
        { stdio: 'ignore', detached: true, windowsHide: true },
      );
      child.unref();
    } catch (err) {
      log('bridge_start_failed', { message: err.message });
    }
    for (let i = 0; i < START_ATTEMPTS && !(await isListening(port)); i++) {
      await new Promise((resolve) => setTimeout(resolve, START_INTERVAL_MS));
    }
  }
  return isListening(port);
}

module.exports = { ensureBridge, replaceOutdatedBridge, olderVersion, START_ATTEMPTS, START_INTERVAL_MS, BIND_HOST };
