'use strict';
/**
 * `browserzap profiles` (docs/MULTI_PROFILE.md): the Chrome profiles the bridge
 * can act in now and the ones it knew before and cannot see. Asks the running
 * bridge over one short WebSocket session; `--forget` clears the remembered
 * profile choices without a bridge.
 */

const path = require('path');

const { getOrCreateSecret, configDir } = require('./secret');
const { BIND_HOST, DEFAULT_PORT, PROTOCOL_VERSION } = require('./constants');
const { EXTENSION_ID, STORE_EXTENSION_ID } = require('./extension-id');

// ─── Profiles (docs/MULTI_PROFILE.md) ────────────────────────────────────────

/** What a profile that set BrowserZap up before has to do to be visible again (A2). */
const MISSING_PROFILE_HINT = 'open Chrome with that profile, then open its BrowserZap side panel once to pair';

/** `2026-02-03 14:02`, or 'never' when the bridge had no value for it. */
function whenText(value) {
  const text = String(value ?? '').replace('T', ' ');
  if (!text) return 'never';
  return text.length >= 16 ? text.slice(0, 16) : text;
}

/** Which build a connected profile runs (A6): what it said, else the id it paired with. */
function buildLabel(profile) {
  if (profile.buildId) return String(profile.buildId);
  if (profile.extensionId === STORE_EXTENSION_ID) return 'store';
  if (profile.extensionId === EXTENSION_ID) return 'dev';
  return null;
}

/** The one action for a bridge that closed the connection, from its close code (probe.js). */
function closeHint(code) {
  if (code === 4003) return ' The bridge holds a different pairing token: run browserzap restart-bridge.';
  if (code === 4005) return ' The bridge speaks another protocol version: update BrowserZap, then run browserzap restart-bridge.';
  return '';
}

/**
 * One `profiles_list` to the bridge, sent the way the MCP server sends it
 * (`bridgeRequest` in mcp-bridge-link.js): a hello with this install's pairing
 * secret, then the request, then `session_end` on the way out so no session is
 * left behind (D-38). Resolves `{ ok, data }` or `{ ok: false, reason }`; the
 * secret never reaches a message.
 */
function profilesFromBridge({ port, secret, timeoutMs = 4000 }) {
  const { WebSocket } = require('ws');
  const requestId = `profiles-${Date.now()}`;
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${BIND_HOST}:${port}`);
    let settled = false;
    const finish = (result, { gracefully = false } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (gracefully) socket.close();
        else socket.terminate();
      } catch { /* already closed */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'the bridge did not answer in time' }), timeoutMs);
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'hello', role: 'agent', token: secret ?? '', protocolVersion: PROTOCOL_VERSION, session: 'profiles', name: 'browserzap profiles' }));
    });
    socket.on('message', (data) => {
      let msg = null;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg.type === 'session_started') {
        // A one-shot session ends with its socket, so it says goodbye first:
        // the bridge then closes the tab group this session owned.
        const close = socket.close.bind(socket);
        socket.close = (...closeArgs) => {
          try { socket.send(JSON.stringify({ type: 'session_end', session: msg.session })); } catch { /* closing anyway */ }
          close(...closeArgs);
        };
        socket.send(JSON.stringify({ type: 'profiles_list', id: requestId }));
        return;
      }
      if (msg.type === 'bridge_reply' && msg.id === requestId) {
        finish({ ok: msg.ok !== false, data: msg.data ?? {}, reason: msg.error }, { gracefully: true });
      }
    });
    socket.on('close', (code, reason) => finish({ ok: false, reason: `the bridge closed the connection (${code}${reason ? `: ${String(reason)}` : ''}).${closeHint(code)}` }));
    socket.on('error', (err) => finish({ ok: false, reason: err.code || err.message }));
  });
}

/** The human answer: the profiles connected now, then the ones known and absent, each with its fix. */
function printProfiles(data = {}, { port = null, out = (line = '') => process.stdout.write(`${line}\n`) } = {}) {
  const profiles = Array.isArray(data.profiles) ? data.profiles : [];
  const known = Array.isArray(data.known) ? data.known : [];
  const absent = known.filter((entry) => !profiles.some((profile) => profile.id === entry.id));
  const width = Math.max(0, ...[...profiles, ...absent].map((entry) => String(entry.label ?? entry.id ?? '?').length));

  out(port ? `BrowserZap profiles (bridge 127.0.0.1:${port})` : 'BrowserZap profiles');
  out('');
  out(`  Connected (${profiles.length})`);
  if (profiles.length === 0) out('    none. Open the BrowserZap side panel in your Chrome; it connects on its own.');
  for (const profile of profiles) {
    const build = buildLabel(profile);
    const version = profile.extensionVersion ? `BrowserZap ${profile.extensionVersion}` : 'BrowserZap version not reported';
    out(`    ${String(profile.label ?? profile.id).padEnd(width)}  id ${profile.id}  ${version}${build ? ` (${build})` : ''}  since ${whenText(profile.connectedAt)}`);
  }
  out('');
  out(`  Known, not connected (${absent.length})`);
  if (absent.length === 0) out('    none');
  for (const entry of absent) {
    const aliases = Array.isArray(entry.aliases) && entry.aliases.length
      ? `  also ${entry.aliases.map((alias) => `"${alias}"`).join(', ')}`
      : '';
    out(`    ${String(entry.label ?? entry.id).padEnd(width)}${aliases}  last seen ${whenText(entry.lastSeenAt)}`);
    out(`      → ${entry.hint ?? entry.nextAction ?? MISSING_PROFILE_HINT}`);
  }
  out('');
}

/**
 * `browserzap profiles`: the Chrome profiles the bridge can act in now, and the
 * ones it knew before and cannot see (A3).
 *
 * Finds or starts the bridge the way the MCP server does (`ensure-bridge` with
 * the same pairing secret), asks the bridge itself, and ends its session at
 * once: no tab group is left behind and Chrome is never opened. A bridge that
 * already runs answers in about a second.
 */
async function profilesCommand(rest = [], { out = (line = '') => process.stdout.write(`${line}\n`) } = {}) {
  // --forget: drop every remembered "site → profile" answer of browser_profile_probe { find } (no bridge needed).
  if (rest.includes('--forget')) {
    const { createHintStore } = require('./profile-find');
    const hints = createHintStore({ file: path.join(configDir(), 'profile-hints.json') });
    const count = hints.list().length;
    hints.clear();
    out(`Forgot ${count} remembered site(s); the next search looks in every profile.`);
    // The profile each MCP client chose last from a folder (perf wave 1, B7) is a remembered choice too.
    const last = createHintStore({ file: path.join(configDir(), 'last-profile.json') });
    const chosen = last.list().length;
    last.clear();
    if (chosen) out(`Forgot the last profile chosen by ${chosen} client and folder pair(s); their next session asks again.`);
    return 0;
  }
  const portIdx = rest.indexOf('--port');
  const envPort = parseInt(process.env.BROWSERZAP_BRIDGE_PORT ?? process.env.BRIDGE_PORT ?? '', 10);
  const port = portIdx !== -1 && rest[portIdx + 1] ? parseInt(rest[portIdx + 1], 10) : (Number.isFinite(envPort) ? envPort : DEFAULT_PORT);
  const secret = getOrCreateSecret();
  await require('./ensure-bridge').ensureBridge({ port, token: secret, session: 'profiles' });
  const answer = await profilesFromBridge({ port, secret });
  if (!answer.ok) {
    process.stderr.write(`[browserzap] no BrowserZap bridge answered on 127.0.0.1:${port}: ${answer.reason}\n`);
    process.stderr.write('[browserzap] open the BrowserZap side panel in Chrome; the extension starts the bridge.\n');
    return 1;
  }
  if (rest.includes('--json')) {
    out(JSON.stringify(answer.data, null, 2));
    return 0;
  }
  printProfiles(answer.data, { port, out });
  return 0;
}

module.exports = { profilesCommand };
