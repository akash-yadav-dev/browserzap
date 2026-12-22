'use strict';
/**
 * `browserzap doctor`: every check setup can make, with the next action for a
 * failure, as text or as one JSON object (E4). Writes nothing. The one thing it
 * starts is each MCP client's own server, for the two-second handshake in
 * "MCP clients" (mcp-client-check.js).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { configDir, readSecret } = require('./secret');
const { isListening, helloProbe, listProfiles } = require('./probe');
const { DEFAULT_PORT } = require('./constants');
const { agentGuideStatus } = require('./agent-guide');
const {
  EXTENSION_ID,
  STORE_EXTENSION_ID,
  allowedOrigins,
  allowedExtensionIds,
  extensionIdFromKey,
} = require('./extension-id');
const {
  REGISTRY_KEY,
  EDGE_REGISTRY_KEY,
  manifestTargets,
  launcherTargets,
  blockingPolicy,
  readRegisteredManifest,
  defaultRegistryRunner,
} = require('./host-install');
const { mcpClientFiles } = require('./mcp-clients');
const { checkMcpClients } = require('./mcp-client-check');

function write(line = '') {
  process.stdout.write(`${line}\n`);
}

/**
 * A file the extension may be loaded from, for the doctor's id check, or null.
 *
 * An npm install ships no extension at all (D3), so "no manifest" is a normal
 * answer and never a path to a file that is not there (F1).
 */
function extensionManifestPath(root = path.join(__dirname, '..')) {
  const built = path.join(root, 'extension', 'manifest.json');
  if (fs.existsSync(built)) return built;
  const source = path.join(root, 'src', 'manifest.json');
  return fs.existsSync(source) ? source : null;
}

/** The last line of setup and doctor: a client reads its config when its session starts (E3). */
const RESTART_NOTICE = 'Restart your client (or start a new session): a session that started before setup never sees a new server.';
const DOWNLOAD_NOTE = 'Chrome asks where to save each download: a download an agent starts opens a "Save as" dialog it cannot answer.';
const DOWNLOAD_FIX = 'Turn off "Ask where to save each file before downloading" in chrome://settings/downloads';

/** A stable id for a check in `doctor --json` (E4): "Launcher finds Node" → "launcher-finds-node". */
function checkId(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * `browserzap doctor`: every check setup can make, with the next action for a
 * failure. This file writes nothing. The one thing it starts is each MCP
 * client's own server, for the two-second handshake in "MCP clients" (E1), and
 * that server then does what it does on any client start.
 */
async function doctor({
  dir = configDir(),
  platform = process.platform,
  home = os.homedir(),
  run = defaultRegistryRunner,
  register = true,
  port = DEFAULT_PORT,
  extensionManifest = extensionManifestPath(),
  cwd = process.cwd(),
  spawnProcess = spawn,
  json = false,
  out = write,
} = {}) {
  const results = [];
  const record = (name, ok, detail, nextAction, extra = {}) => results.push({ name, ok, detail, nextAction, ...extra });

  // Windows registers a manifest from the config folder; macOS and Linux
  // register the file placed in Chrome's own user-level directory.
  const manifestCandidates = manifestTargets({ platform, dir, home });
  const manifestFile = manifestCandidates.find((file) => fs.existsSync(file)) ?? manifestCandidates[0];
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch { /* missing or unreadable */ }
  record(
    'Native host manifest',
    Boolean(manifest),
    manifest ? manifestFile : `missing: ${manifestFile}`,
    'Run: browserzap setup',
  );

  const allowed = Array.isArray(manifest?.allowed_origins) ? manifest.allowed_origins : [];
  const expectedIds = allowedExtensionIds({ dir });
  const expected = allowedOrigins(expectedIds);
  const mode = expectedIds.length > 1
    ? 'store + developer build (setup --dev)'
    : `store only (${STORE_EXTENSION_ID})`;
  record(
    'Allowed extensions',
    expected.every((origin) => allowed.includes(origin)),
    `${mode}: ${allowed.length ? allowed.join(', ') : 'no allowed_origins'}`,
    'Run: browserzap setup',
  );

  const launcher = manifest?.path;
  const launcherOk = typeof launcher === 'string' && fs.existsSync(launcher);
  record(
    'Host launcher exists',
    launcherOk,
    launcher ?? 'the manifest has no path',
    'Run: browserzap setup',
  );
  if (launcherOk) {
    // The launcher names Node and the host script by full path. A Node version
    // switch (fnm, Volta, nvm) or a reinstall elsewhere leaves it pointing at
    // nothing, and the side panel stays grey.
    let text = '';
    try { text = fs.readFileSync(launcher, 'utf8'); } catch { /* unreadable: reported below */ }
    const targets = launcherTargets(text);
    const missing = [targets.node, targets.script].filter((p) => !p || !fs.existsSync(p));
    record(
      'Launcher finds Node and the helper',
      missing.length === 0,
      missing.length === 0 ? targets.node : `missing: ${missing.map((p) => p ?? '(no path)').join(', ')}`,
      'Node or BrowserZap moved (a Node version switch with fnm, Volta or nvm, or a reinstall). Run: browserzap setup',
    );
  }

  if (platform === 'win32' && register) {
    const policy = blockingPolicy(run);
    record(
      'Not blocked by Chrome policy',
      policy === null,
      policy ?? 'no blocking policy found',
      'This computer is managed. Ask IT to allow the native helper com.browserzap.bridge and the BrowserZap extension.',
    );
    const registered = readRegisteredManifest({ run });
    record(
      'Registered with Chrome (HKCU)',
      registered !== null,
      registered ?? `nothing at ${REGISTRY_KEY}`,
      'Run: browserzap setup',
    );
    const edge = readRegisteredManifest({ run, key: EDGE_REGISTRY_KEY });
    record(
      'Registered with Edge (HKCU)',
      edge !== null,
      edge ?? `nothing at ${EDGE_REGISTRY_KEY}`,
      'Run: browserzap setup (adds Microsoft Edge next to Chrome)',
    );
    if (registered && path.resolve(registered) !== path.resolve(manifestFile)) {
      record(
        'Registry points at this manifest',
        false,
        `registry has ${registered}`,
        'Run: browserzap setup to rewrite the key',
      );
    }
  }

  const extManifestFile = extensionManifest;
  if (!extManifestFile) {
    // An npm install ships no extension: the store build is the one users have,
    // and the host manifest already allows it. Nothing to derive.
    record('Store extension id', true, `${STORE_EXTENSION_ID} (allowed by the native host)`);
  } else {
    let extKey = null;
    try {
      extKey = JSON.parse(fs.readFileSync(extManifestFile, 'utf8')).key ?? null;
    } catch { /* no manifest yet */ }
    const derivedId = extensionIdFromKey(extKey);
    record(
      'Extension id matches its manifest key',
      derivedId === EXTENSION_ID,
      derivedId ? `${derivedId} (${extManifestFile})` : `no key in ${extManifestFile}`,
      'The key in src/manifest.json changed. The native host manifest must be updated and setup re-run.',
    );
  }

  const secret = readSecret();
  const listening = await isListening(port);
  let probe = { ok: false, reason: 'no pairing secret yet' };
  if (listening && secret) {
    probe = await helloProbe({ port, token: secret, session: 'doctor', name: 'doctor', timeoutMs: 3000 });
    if (probe.ok) probe.ws.close();
  }
  // 4003: something on the port speaks our protocol but holds a different
  // secret: a bridge from another install, another BROWSERZAP_HOME, or a
  // leftover test. The extension cannot pair until it is replaced.
  const foreign = listening && !probe.ok && probe.code === 4003;
  record(
    'Bridge reachable',
    listening && probe.ok,
    listening
      ? (probe.ok
        ? `authenticated handshake accepted on 127.0.0.1:${port}`
        : foreign
          ? `a bridge with a different pairing secret holds 127.0.0.1:${port}`
          : `listening, but ${probe.reason ?? 'the handshake failed'}`)
      : `nothing listening on 127.0.0.1:${port} (the native host starts it on demand)`,
    foreign
      ? 'Replace it: browserzap restart-bridge (stops the BrowserZap bridge on that port; the side panel starts the right one).'
      : 'Open the BrowserZap side panel; the background service starts the bridge through the native host.',
  );

  // The version the connected extension reports (F4). Informational: an older
  // store build still works, and Chrome updates it on its own.
  let extensionVersion = 'not available';
  if (probe.ok) {
    try {
      const listed = await listProfiles({
        port,
        token: secret,
        session: 'doctor-profiles',
        name: 'doctor',
        timeoutMs: 2000,
      });
      const profile = listed.ok ? (listed.profiles.find((p) => p.selected) ?? listed.profiles[0]) : null;
      extensionVersion = profile ? (profile.extensionVersion ?? 'not reported (older than 0.7.0)') : 'not available';
    } catch { /* informational only */ }
  }
  record('Extension version', true, extensionVersion);

  // The agent guide is advice, not a requirement: never a FAIL, but a missing or older copy is named, because
  // without it an agent with Playwright installed tends to pick Playwright (agent-guide.js).
  const guide = agentGuideStatus({ home });
  const guideMissing = guide.filter((g) => g.missing || g.outdated).map((g) => `${g.label}${g.outdated ? ' (older copy)' : ''}`);
  record(
    'Agent guide',
    true,
    guide.length === 0
      ? 'no agent with skills or a global rules file detected'
      : guideMissing.length === 0
        ? `installed for ${guide.map((g) => g.label).join(', ')}`
        : `not installed for ${guideMissing.join(', ')} — run \`browserzap setup\` to add it`,
  );

  // Every client setup knows about, read the way that client reads it: the
  // file parses, the entry is there, its command is on this computer, and a
  // two-second `initialize` is answered (E1). A client whose config a session
  // started before setup cannot see is the one that says "MCP is not
  // registered"; this section names it and its file.
  const clientChecks = await checkMcpClients({ home, platform, cwd, spawnProcess });
  const mcpChecks = clientChecks.map((check) => ({
    id: `mcp-client:${check.id}`,
    name: check.label,
    ok: check.pass,
    // A client BrowserZap is simply not configured in is not "PASS": it prints
    // "—" (see `line` below) so the output never claims a registration that is
    // not there. `configured` is what tells the two apart.
    configured: check.configured,
    detail: `${check.file} — ${check.detail}`,
    nextAction: check.nextAction,
    file: check.file,
  }));

  const checks = [...results, ...mcpChecks];
  const failed = checks.filter((check) => !check.ok);
  const asks = require('./downloads').asksWhereToSave({ dataDir: require('./chrome-launcher').userDataDir({ platform, home }) });
  const notes = asks ? [DOWNLOAD_NOTE, DOWNLOAD_FIX] : [];

  if (json) {
    // The same checks as one object, so an agent can report which client lacks
    // the entry instead of describing text (E4).
    out(JSON.stringify({
      ok: failed.length === 0,
      checks: checks.map((check) => ({
        id: check.id ?? checkId(check.name),
        label: check.name,
        pass: check.ok,
        ...(check.configured === undefined ? {} : { configured: check.configured }),
        detail: check.detail,
        ...(check.file ? { file: check.file } : {}),
        ...(check.nextAction ? { nextAction: check.nextAction } : {}),
      })),
      notes,
    }, null, 2));
    return failed.length === 0 ? 0 : 1;
  }

  let width = 0;
  for (const check of checks) width = Math.max(width, check.name.length);
  const line = (check) => {
    // A client that was never configured is neither PASS nor FAIL: it prints
    // "—" so a reader never mistakes "not set up" for "registered and healthy".
    const mark = check.configured === false ? '—   ' : (check.ok ? 'PASS' : 'FAIL');
    out(`  ${mark}  ${check.name.padEnd(width)}  ${check.detail}`);
    if (!check.ok && check.nextAction) out(`        ${' '.repeat(width)}  → ${check.nextAction}`);
  };
  out('BrowserZap doctor');
  for (const check of results) line(check);
  out('');
  out('MCP clients');
  if (mcpChecks.length === 0) {
    out(`  none found (${mcpClientFiles({ home, platform, cwd }).map((client) => client.label).join(', ')})`);
  }
  for (const check of mcpChecks) line(check);
  if (asks) {
    out(`  NOTE  ${DOWNLOAD_NOTE}`);
    out(`        → ${DOWNLOAD_FIX}`);
  }
  out('');
  out(failed.length === 0 ? 'All checks passed.' : `${failed.length} check(s) failed.`);
  out(RESTART_NOTICE);
  return failed.length === 0 ? 0 : 1;
}

module.exports = {
  RESTART_NOTICE,
  extensionManifestPath,
  doctor,
};
