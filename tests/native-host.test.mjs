/**
 * Native messaging host: framing, the hello reply, and the extension id that
 * ties the manifest to src/manifest.json.
 *
 * The host child processes run with a sandbox BROWSERZAP_HOME, so the real
 * config folder, secret and log are never read or written. The bridge they
 * talk to is an in-process createBridgeServer on port 0.
 *
 * Since 0.7.0 the origin check accepts the Chrome Web Store build only; the
 * unpacked build needs the saved `setup --dev` flag (D4), which the sandboxes
 * here write with setDevExtensionAllowed rather than hand-crafting the file.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, '..');
// handleRequest runs in this process and logs: keep that out of the real config folder.
const logHome = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-native-host-log-'));
process.env.BROWSERZAP_HOME = logHome;
test.after(() => fs.rmSync(logHome, { recursive: true, force: true }));
const {
  MAX_MESSAGE_BYTES,
  FramingError,
  encodeMessage,
  decodeMessage,
  handleRequest,
  configuredPort,
} = require('../bridge-server/native-host.js');
const { EXTENSION_ID, STORE_EXTENSION_ID, HOST_NAME, extensionOrigin, extensionIdFromKey, setDevExtensionAllowed } = require('../bridge-server/extension-id.js');
const { createBridgeServer, PROTOCOL_VERSION } = require('../bridge-server/server.js');

const HOST_SCRIPT = path.join(repo, 'bridge-server', 'native-host.js');

// ─── Framing ─────────────────────────────────────────────────────────────────

test('encodeMessage writes a 4-byte little-endian length followed by UTF-8 JSON', () => {
  const frame = encodeMessage({ type: 'hello', port: 9334 });
  const body = JSON.stringify({ type: 'hello', port: 9334 });
  assert.equal(frame.readUInt32LE(0), Buffer.byteLength(body));
  assert.equal(frame.subarray(4).toString('utf8'), body);
  assert.deepEqual(decodeMessage(frame), { message: { type: 'hello', port: 9334 }, rest: Buffer.alloc(0) });
});

test('decodeMessage waits for the rest of an incomplete frame', () => {
  const frame = encodeMessage({ type: 'hello' });
  assert.equal(decodeMessage(Buffer.alloc(0)), null);
  assert.equal(decodeMessage(frame.subarray(0, 3)), null);
  assert.equal(decodeMessage(frame.subarray(0, 6)), null);
});

test('decodeMessage reads one frame at a time from a coalesced stream', () => {
  const first = encodeMessage({ n: 1 });
  const second = encodeMessage({ n: 2 });
  const joined = Buffer.concat([first, second]);
  const one = decodeMessage(joined);
  assert.deepEqual(one.message, { n: 1 });
  const two = decodeMessage(one.rest);
  assert.deepEqual(two.message, { n: 2 });
  assert.equal(two.rest.length, 0);
});

test('an oversized frame is rejected before its body is read', () => {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(MAX_MESSAGE_BYTES + 1, 0);
  assert.throws(() => decodeMessage(header), FramingError);
  assert.throws(() => decodeMessage(header), /exceeds the .* limit/);

  const body = 'x'.repeat(MAX_MESSAGE_BYTES + 1);
  assert.throws(() => encodeMessage(body), FramingError);
});

test('garbage input is rejected: invalid JSON, an empty frame and a non-buffer', () => {
  const garbage = Buffer.from('{not json', 'utf8');
  const framed = Buffer.alloc(4 + garbage.length);
  framed.writeUInt32LE(garbage.length, 0);
  garbage.copy(framed, 4);
  assert.throws(() => decodeMessage(framed), /not valid JSON/);

  const empty = Buffer.alloc(4);
  assert.throws(() => decodeMessage(empty), /empty message/);

  assert.throws(() => decodeMessage('nope'), /Buffer/);
});

test('the configured port accepts an override and falls back to 9334', () => {
  const before = process.env.BROWSERZAP_BRIDGE_PORT;
  try {
    process.env.BROWSERZAP_BRIDGE_PORT = '9444';
    assert.equal(configuredPort(), 9444);
    process.env.BROWSERZAP_BRIDGE_PORT = 'not-a-port';
    assert.equal(configuredPort(), 9334);
    delete process.env.BROWSERZAP_BRIDGE_PORT;
    assert.equal(configuredPort(), 9334);
  } finally {
    if (before === undefined) delete process.env.BROWSERZAP_BRIDGE_PORT;
    else process.env.BROWSERZAP_BRIDGE_PORT = before;
  }
});

// ─── Extension id ────────────────────────────────────────────────────────────

test('the extension id is derived from the public key in src/manifest.json', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'src', 'manifest.json'), 'utf8'));
  assert.equal(manifest.permissions.includes('nativeMessaging'), true, 'the extension needs the nativeMessaging permission');
  assert.equal(extensionIdFromKey(manifest.key), EXTENSION_ID);
  assert.equal(extensionOrigin(), `chrome-extension://${EXTENSION_ID}/`);
  assert.equal(HOST_NAME, 'com.browserzap.bridge');
});

test('an invalid manifest key does not produce an id', () => {
  assert.equal(extensionIdFromKey('not-base64-key'), null);
  assert.equal(extensionIdFromKey(''), null);
  assert.equal(extensionIdFromKey(undefined), null);
});

// ─── Reply logic (no process) ────────────────────────────────────────────────

function fakeProbe(result) {
  return async () => result;
}

test('a hello ensures the bridge, verifies it, and returns port, token and protocol', async () => {
  const token = 'a'.repeat(64);
  let ensured = null;
  const probeCalls = [];
  const reply = await handleRequest({ type: 'hello' }, {
    port: 9555,
    getSecret: () => token,
    ensureBridge: async (options) => { ensured = options; return true; },
    helloProbe: async (options) => {
      probeCalls.push(options);
      return { ok: true, ws: { close() {} } };
    },
  });
  assert.deepEqual(reply, { type: 'hello', port: 9555, token, protocolVersion: PROTOCOL_VERSION });
  assert.equal(ensured.port, 9555);
  assert.equal(ensured.token, token);
  assert.equal(ensured.session, 'native-host');

  // The verifier is called with the same token, so a port held by anything
  // else never yields credentials.
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].token, token);
});

test('when no bridge can be started the host reports an error instead of a token', async () => {
  const reply = await handleRequest({ type: 'hello' }, {
    port: 9555,
    getSecret: () => 'b'.repeat(64),
    ensureBridge: async () => false,
    helloProbe: fakeProbe({ ok: true, ws: { close() {} } }),
  });
  assert.deepEqual(reply, { type: 'error', error: 'bridge_unavailable' });
});

test('when the port is held by something that is not this bridge, no token is handed over', async () => {
  const reply = await handleRequest({ type: 'hello' }, {
    port: 9555,
    getSecret: () => 'c'.repeat(64),
    ensureBridge: async () => true,
    helloProbe: fakeProbe({ ok: false, code: 4003, reason: 'unauthorized' }),
  });
  // A bridge with another secret is named, so the side panel can show the fix (restart-bridge).
  assert.deepEqual(reply, { type: 'error', error: 'bridge_foreign' });
});

test('the host only answers a hello request', async () => {
  const reply = await handleRequest({ type: 'give-me-the-token' }, {
    port: 9555,
    getSecret: () => 'd'.repeat(64),
    ensureBridge: async () => true,
    helloProbe: fakeProbe({ ok: true, ws: { close() {} } }),
  });
  assert.deepEqual(reply, { type: 'error', error: 'unsupported_request' });
});

test('the host builds its file logger once per config folder, not once per log line (perf 3a)', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-native-host-logger-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-native-host-logger2-'));
  const realReaddir = fs.readdirSync;
  const listed = [];
  fs.readdirSync = function patched(target, ...rest) {
    listed.push(String(target));
    return realReaddir.call(this, target, ...rest);
  };
  const ask = () => handleRequest({ type: 'nope' }, { port: 9555, getSecret: () => 'e'.repeat(64) });
  try {
    process.env.BROWSERZAP_HOME = home;
    for (let i = 0; i < 5; i++) await ask();
    const logs = path.join(home, 'logs');
    assert.equal(listed.filter((d) => d === logs).length, 1, 'the log folder is read (to prune old files) once for five lines');
    const lines = fs.readdirSync(logs).map((f) => fs.readFileSync(path.join(logs, f), 'utf8')).join('');
    assert.equal(lines.split('\n').filter((l) => l.includes('request_rejected')).length, 5, 'every line is still written');

    // Another config folder gets its own logger and its own lines.
    process.env.BROWSERZAP_HOME = other;
    await ask();
    const otherLogs = path.join(other, 'logs');
    assert.equal(listed.filter((d) => d === otherLogs).length, 1);
    assert.match(fs.readdirSync(otherLogs).map((f) => fs.readFileSync(path.join(otherLogs, f), 'utf8')).join(''), /request_rejected/);
  } finally {
    fs.readdirSync = realReaddir;
    process.env.BROWSERZAP_HOME = logHome;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

// ─── Real child process against a real bridge on port 0 ─────────────────────

/**
 * A sandbox profile. `dev` writes the saved `setup --dev` flag, which is what
 * lets the unpacked build in (D4): a developer's machine has it, a user's does
 * not.
 */
function makeSandbox({ dev = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-native-host-'));
  const config = path.join(root, 'config');
  fs.mkdirSync(config, { recursive: true });
  if (dev) setDevExtensionAllowed(config, true);
  return { root, config };
}

function sandboxEnv(box, extra = {}) {
  return {
    ...process.env,
    HOME: path.join(box.root, 'home'),
    USERPROFILE: path.join(box.root, 'home'),
    LOCALAPPDATA: path.join(box.root, 'local'),
    XDG_CONFIG_HOME: path.join(box.root, 'local'),
    // Empty, so configDir() uses the sandbox LOCALAPPDATA rather than an inherited override.
    BROWSERZAP_HOME: box.config,
    BROWSERZAP_LOG: 'standard',
    ...extra,
  };
}

function startHost(box, port, origin = extensionOrigin()) {
  const child = spawn(process.execPath, [HOST_SCRIPT, origin], {
    env: sandboxEnv(box, { BROWSERZAP_BRIDGE_PORT: String(port) }),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = Buffer.alloc(0);
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout = Buffer.concat([stdout, chunk]); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  // A refused origin exits before it reads stdin; writing to it must not throw.
  child.stdin.on('error', () => {});
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    send(payload) {
      child.stdin.write(encodeMessage(payload));
    },
    exited: new Promise((resolve) => child.once('exit', (code) => resolve(code))),
  };
}

/** Everything the host logged for this sandbox, as one string. */
function hostLog(box) {
  const dir = path.join(box.config, 'logs');
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('') : '';
}

test('the host serves one hello over the real stdin/stdout protocol and exits', async () => {
  const box = makeSandbox();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(box.config, 'bridge-secret'), `${secret}\n`, { mode: 0o600 });
  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  try {
    const host = startHost(box, port);
    host.send({ type: 'hello' });
    const code = await host.exited;
    assert.equal(code, 0, `host exited ${code}: ${host.stderr()}`);

    const frame = decodeMessage(host.stdout());
    assert.ok(frame, 'the reply is one framed message');
    assert.deepEqual(frame.message, { type: 'hello', port, token: secret, protocolVersion: PROTOCOL_VERSION });
    assert.equal(frame.rest.length, 0, 'nothing follows the reply frame');
    assert.equal(host.stdout().toString('utf8').includes('Running'), false, 'no stray text on stdout');

    const logFile = path.join(box.config, 'logs', `bridge-${new Date().toISOString().slice(0, 10)}.log`);
    const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    assert.equal(logText.includes(secret), false, 'the token is never in the log');
  } finally {
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('without setup --dev the host lets the store build in and refuses the unpacked one', async () => {
  const box = makeSandbox({ dev: false });
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(box.config, 'bridge-secret'), `${secret}\n`, { mode: 0o600 });
  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  try {
    // The store build is what a user has: it is served the pairing token.
    const store = startHost(box, port, `chrome-extension://${STORE_EXTENSION_ID}/`);
    store.send({ type: 'hello' });
    assert.equal(await store.exited, 0, `the store build must be served: ${store.stderr()}`);
    const frame = decodeMessage(store.stdout());
    assert.equal(frame?.message.type, 'hello', 'the store build gets the handshake');
    assert.equal(frame.message.token, secret);

    // The unpacked build is the developer's, and is refused until it is asked for.
    const unpacked = startHost(box, port, extensionOrigin());
    unpacked.send({ type: 'hello' });
    assert.equal(await unpacked.exited, 1, 'no token for a build the person did not allow');
    assert.equal(unpacked.stdout().length, 0, 'a refused origin gets no reply at all');
    assert.match(hostLog(box), /wrong_origin/, 'and the refusal is in the log, where doctor and support can see it');
  } finally {
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('after setup --dev the same host serves the unpacked build', async () => {
  const box = makeSandbox({ dev: false });
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(box.config, 'bridge-secret'), `${secret}\n`, { mode: 0o600 });
  const bridge = createBridgeServer({ port: 0, secret, log: () => {} });
  await bridge.ready;
  const port = bridge.wss.address().port;
  try {
    const refused = startHost(box, port, extensionOrigin());
    refused.send({ type: 'hello' });
    assert.equal(await refused.exited, 1, 'before the flag: refused');

    setDevExtensionAllowed(box.config, true);

    const allowed = startHost(box, port, extensionOrigin());
    allowed.send({ type: 'hello' });
    assert.equal(await allowed.exited, 0, `after the flag: served (${allowed.stderr()})`);
    assert.equal(decodeMessage(allowed.stdout())?.message.type, 'hello');
  } finally {
    await bridge.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});

test('garbage on stdin exits non-zero with nothing on stdout', async () => {
  const box = makeSandbox();
  const garbage = Buffer.from('{this is not json', 'utf8');
  const frame = Buffer.alloc(4 + garbage.length);
  frame.writeUInt32LE(garbage.length, 0);
  garbage.copy(frame, 4);
  try {
    const host = startHost(box, 9555);
    host.child.stdin.write(frame);
    const code = await host.exited;
    assert.equal(code, 1);
    assert.equal(host.stdout().length, 0, 'a broken request never writes a reply');
    assert.equal(host.stderr(), '', 'stderr is not the log channel either');

    const logDir = path.join(box.config, 'logs');
    const logs = fs.existsSync(logDir) ? fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('') : '';
    assert.match(logs, /bad_frame/);
  } finally {
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});
