'use strict';

/**
 * A hop-by-hop call trace for finding where time goes outside the action itself (perf wave 2, B1). Off unless
 * BROWSERZAP_TRACE names a file; then every process that loads this appends one JSON line per hop:
 *   { t: epoch ms, pid, hop, id, ...extra }
 * The hops of one call, in order: exec.start and exec.send (MCP server), bridge.in, bridge.to_ext, sw.received (the
 * service worker, reported in the result's timings), bridge.from_ext, bridge.to_agent, exec.result. Nothing here changes
 * what a call does; with the variable unset `trace()` returns at once.
 */

const fs = require('fs');

const FILE = process.env.BROWSERZAP_TRACE || '';
const enabled = FILE !== '';

function trace(hop, id, extra) {
  if (!enabled) return;
  try {
    fs.appendFileSync(FILE, `${JSON.stringify({ t: Date.now(), pid: process.pid, hop, id, ...extra })}\n`);
  } catch {
    // A trace must never break a call.
  }
}

module.exports = { trace, enabled };
