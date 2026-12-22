/**
 * BrowserZap — the few values every bridge-side module needs.
 *
 * They used to live in server.js, so a module that only wanted the port, the loopback address or the protocol number
 * (the MCP server, the native host, setup, probe, ensure-bridge, index) loaded the whole WebSocket bridge, its panel
 * runner and the workflow store to get them. This file requires only `./secret`; server.js imports these values and
 * still exports them, so `require('./server').PROTOCOL_VERSION` keeps working.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { configDir } = require('./secret');

const DEFAULT_PORT = 9334;

// BROWSERZAP: SEC-01 — loopback only. Never 0.0.0.0.
const BIND_HOST = '127.0.0.1';

// 2: the task-level tool contract (docs/TOOL_CONTRACT.md). 3: side-panel workflow
// requests (panel_request / panel_response / panel_event, ADR-008). 4: several
// Chrome profiles at once (profile_update, profiles_list, profile_select;
// docs/MULTI_PROFILE.md). The
// extension must speak the same version; a mismatch closes with 4005.
const PROTOCOL_VERSION = 4;

const MAX_SESSION_NAME = 80;

function sanitizeSessionName(name) {
  if (typeof name !== 'string') return null;
  // Strip control characters; the name is shown in Chrome's tab-group title.
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_SESSION_NAME);
  return cleaned || null;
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

module.exports = { DEFAULT_PORT, BIND_HOST, PROTOCOL_VERSION, MAX_SESSION_NAME, sanitizeSessionName, fileLogger };
