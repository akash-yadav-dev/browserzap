/**
 * End-to-end harness: real Chromium + the built extension + the real bridge +
 * the real MCP server + the fixture site.
 *
 * Nothing here is mocked. The extension is loaded unpacked into a throwaway
 * profile, paired through its own side panel exactly as a user would, and
 * driven only through MCP tools/call. The harness talks CDP to the browser
 * solely to (a) operate the side panel the way a person would — paste the
 * token, press Approve, press "Hand back to AI" — and (b) read fixture pages
 * independently, so results are checked against the page, not just against
 * what BrowserZap claims.
 *
 * Needs a Chromium that still honours --load-extension (Chrome-branded builds
 * removed it). Resolution order: $BROWSERZAP_E2E_CHROME, then Playwright's cached
 * Chromium. If none is found the suite is skipped with a message.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');

export const ROOT = path.resolve(import.meta.dirname, '..', '..');

// ─── Killing a whole process tree ────────────────────────────────────────────
/**
 * Kill a process AND its children.
 *
 * `child.kill()` signals one process. Chromium is a tree (browser, GPU, renderer, utility), and on Windows the
 * children are re-parented rather than dying with their parent, so a plain `kill()` leaves most of a browser behind.
 * Measured on this machine: a run whose shell was stopped left a node child holding 1.28 GB and its Chromium still
 * alive, because `stop()` is never reached when the run is interrupted.
 */
export function killTree(child, signal = 'SIGTERM') {
  if (!child || typeof child.pid !== 'number') return;
  if (process.platform === 'win32') {
    // /T kills the tree, /F forces it: a headless Chromium ignores a plain taskkill otherwise.
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
    try { child.kill(); } catch { /* gone */ }
    return;
  }
  // POSIX: the children are not in a group of their own, so every descendant is found (pgrep -P, deepest first)
  // and signalled, then the process itself. A group signal is still sent for a child that does lead one.
  for (const pid of descendantsOf(child.pid).reverse()) {
    try { process.kill(pid, signal); } catch { /* gone */ }
  }
  try { process.kill(-child.pid, signal); } catch { /* not a group leader, or gone */ }
  try { child.kill(signal); } catch { /* gone */ }
}

/** Every descendant pid of a process, parents before their children (POSIX, via pgrep). */
function descendantsOf(pid) {
  const out = [];
  const queue = [pid];
  while (queue.length && out.length < 500) {
    const parent = queue.shift();
    let listed = '';
    try { listed = spawnSync('pgrep', ['-P', String(parent)], { encoding: 'utf8' }).stdout ?? ''; } catch { /* no pgrep */ }
    for (const line of listed.split('\n')) {
      const kid = Number(line.trim());
      if (Number.isInteger(kid) && kid > 0) { out.push(kid); queue.push(kid); }
    }
  }
  return out;
}

/** Whether a pid is still alive. */
export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * Which build the lanes run (T2): the normal build keeps production timers;
 * `extension-e2e/` is the same code compiled with four long timers at
 * 2.5–8 s (`npm run build:e2e`). The runner sets this from `--e2e-limits` /
 * `--real-timers`; nothing in a shipped build can switch it at runtime.
 */
export const E2E_LIMITS = process.env.BROWSERZAP_E2E_LIMITS === '1';
const EXTENSION_DIR = E2E_LIMITS ? path.join(ROOT, 'extension-e2e') : path.join(ROOT, 'extension');

/** The timer values this lane actually runs with (the E2E build's overrides, else production). */
export const E2E_LIMIT_OVERRIDES = Object.freeze({
  DEBUGGER_IDLE_MS: 2_500,
  TAB_TRIM_IDLE_MS: 3_000,
  // Allow the 2 s bridge poll and session handshake to complete before orphan cleanup.
  SESSION_GRACE_MS: 8_000,
  APPROVAL_HOLD_MS: 5_000,
});

const { LIMITS: PRODUCTION_LIMITS } = require('../../bridge-server/limits.js');
export const EFFECTIVE_LIMITS = E2E_LIMITS ? { ...PRODUCTION_LIMITS, ...E2E_LIMIT_OVERRIDES } : PRODUCTION_LIMITS;
/** What to hand `createBridgeServer` in this lane: production values, or only the grace period shortened. */
const bridgeLimits = () => (E2E_LIMITS ? { ...PRODUCTION_LIMITS, SESSION_GRACE_MS: E2E_LIMIT_OVERRIDES.SESSION_GRACE_MS } : undefined);

// ─── Chromium discovery ──────────────────────────────────────────────────────

export function findChromium() {
  if (process.env.BROWSERZAP_E2E_CHROME) return process.env.BROWSERZAP_E2E_CHROME;
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);
  const binaries = [
    ['chrome-win64', 'chrome.exe'],
    ['chrome-win', 'chrome.exe'],
    ['chrome-linux64', 'chrome'],
    ['chrome-linux', 'chrome'],
    ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  ];
  for (const cache of cacheRoots) {
    if (!fs.existsSync(cache)) continue;
    const builds = fs.readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const build of builds) {
      for (const parts of binaries) {
        const candidate = path.join(cache, build, ...parts);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(fn, { timeout = 10000, interval = 100, what = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

// ─── Minimal CDP client (flattened sessions over one socket) ────────────────

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
    ws.once('close', () => this.rejectPending('Browser socket closed'));
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
        return;
      }
      // A popup can close on mouse release before Chrome acknowledges the command.
      if (msg.method === 'Target.detachedFromTarget' && msg.params?.sessionId) {
        this.rejectPending('Target detached', msg.params.sessionId);
      }
      if (msg.method) for (const handler of this.eventHandlers) handler(msg);
    });
  }

  rejectPending(reason, sessionId) {
    for (const [id, call] of this.pending) {
      if (sessionId && sessionId !== call.sessionId) continue;
      clearTimeout(call.timer);
      this.pending.delete(id);
      call.reject(new Error(reason + ' during ' + call.method));
    }
  }

  /** Listen to protocol events (console, exceptions, target attach/detach). */
  onEvent(handler) {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  static async connect(url) {
    const ws = new WebSocket(url, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) return reject(new Error('Browser socket closed'));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Timed out waiting for ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, sessionId, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    this.ws.close();
  }
}

// ─── Fixture server ──────────────────────────────────────────────────────────

async function startFixtures() {
  const port = await freePort();
  let altPort = await freePort();
  while (altPort === port) altPort = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'fixtures', 'server.mjs'), '--port', String(port), '--alt-port', String(altPort)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  await until(async () => (await fetch(`http://127.0.0.1:${port}/__health`)).ok, { what: 'fixture server' });
  await until(async () => (await fetch(`http://127.0.0.1:${altPort}/__health`)).ok, { what: 'fixture alt origin' });
  return { child, base: `http://127.0.0.1:${port}`, altBase: `http://127.0.0.1:${altPort}` };
}

// ─── MCP client over stdio ───────────────────────────────────────────────────

export function startMcp({ home, port, env = {}, nodeArgs = [] }) {
  const child = spawn(process.execPath, [...nodeArgs, path.join(ROOT, 'bridge-server', 'index.js')], {
    env: {
      ...process.env,
      // Tests use a throwaway Chromium; never let a call open the user's real Chrome (docs/AUTO_LAUNCH.md).
      BROWSERZAP_AUTO_LAUNCH: '0',
      // A test answers for the person itself, after it has looked at what was asked: calls come back at once. The wait
      // people get has its own file (person-wait.e2e.mjs).
      BROWSERZAP_PERSON_WAIT_MS: '0',
      BROWSERZAP_HOME: home,
      BROWSERZAP_BRIDGE_PORT: String(port),
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const pending = new Map();
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });

  const timings = [];
  /** The last 25 result envelopes, for a failure bundle. */
  const history = [];
  /** Values that must never appear in this client's stderr (T7 redaction scan). */
  const redactions = new Set();
  try {
    const secret = fs.readFileSync(path.join(home, 'bridge-secret'), 'utf8').trim();
    if (secret) redactions.add(secret);
  } catch { /* the secret is written before this client starts; absent only in unit tests */ }

  function request(method, params, timeout = 60000) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP ${method} timed out`)); }, timeout);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    });
  }

  async function call(name, args = {}, { timeoutMs = 60000 } = {}) {
    const started = Date.now();
    const response = await request('tools/call', { name, arguments: args }, timeoutMs);
    if (response.error) throw new Error(`${name}: ${response.error.message}`);
    const content = response.result.content;
    const envelope = JSON.parse(content.at(-1).text);
    const timing = { tool: name, ms: Date.now() - started, ok: envelope.ok, code: envelope.error?.code };
    timings.push(timing);
    history.push({ tool: name, at: new Date().toISOString(), ...timing, envelope });
    if (history.length > 25) history.shift();
    return Object.assign(envelope, { _content: content });
  }

  /** Register a value a test typed or paired with, so the log scan can prove it never leaked. */
  function noLeak(value) {
    if (typeof value === 'string' && value) redactions.add(value);
  }

  function redactionFailures() {
    return [...redactions].filter((value) => stderr.includes(value));
  }

  async function stop() {
    child.stdin.end();
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(); }, 3000);
    });
    const leaks = redactionFailures();
    if (leaks.length) {
      try {
        fs.mkdirSync(path.join(ROOT, 'artifacts'), { recursive: true });
        fs.appendFileSync(path.join(ROOT, 'artifacts', 'e2e-redactions.json'),
          `${JSON.stringify({ at: new Date().toISOString(), leaks: leaks.map((v) => `<${v.length} chars>`) })}\n`);
      } catch { /* report is best effort */ }
      process.stderr.write(`[e2e] MCP stderr contained ${leaks.length} value(s) that must never be logged\n`);
    }
  }

  return { child, request, call, stop, timings, history, noLeak, redactionFailures, stderr: () => stderr };
}

// ─── The whole stack ─────────────────────────────────────────────────────────

export async function startStack() {
  const cleanup = [];
  // An interrupted run must tear its stack down too: `stop()` is only reached on the happy path, and a killed run used
  // to leave its Chromium and node children alive (measured: 1.28 GB held for a minute after the shell was stopped).
  const uninterrupt = onInterrupt(() => {
    for (const fn of cleanup.reverse()) try { fn(); } catch { /* best effort */ }
  });
  try {
    const stack = await launch(cleanup);
    if (stack && typeof stack.stop === 'function') {
      const stop = stack.stop;
      stack.stop = async () => { uninterrupt(); return stop(); };
    }
    return stack;
  } catch (err) {
    // Never leave a browser, fixture server or bridge behind after a failed start.
    for (const fn of cleanup.reverse()) await Promise.resolve().then(fn).catch(() => {});
    uninterrupt();
    throw err;
  }
}

/**
 * Run `fn` when this process is interrupted, so a stopped run still tears its stack down.
 *
 * This is the defect that cost the most: `stop()` is only reached on the happy path, so killing a run left a node child
 * holding 1.28 GB and its Chromium alive. The handler runs the same cleanup, then lets the signal through.
 * Returns an unregister function.
 */
export function onInterrupt(fn) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handler = () => {
    for (const signal of signals) process.off(signal, handler);
    try { fn(); } catch { /* best effort */ }
  };
  for (const signal of signals) process.once(signal, handler);
  return () => { for (const signal of signals) process.off(signal, handler); };
}

async function launch(cleanup) {
  const chromium = findChromium();
  if (!chromium) return { skip: 'No Chromium with --load-extension support found (set BROWSERZAP_E2E_CHROME).' };
  if (!fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    return {
      skip: E2E_LIMITS
        ? 'extension-e2e/ is not built. Run "npm run build:e2e" first (or use npm run test:e2e:real-timers).'
        : 'extension/ is not built. Run "npm run build" first.',
    };
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-e2e-'));
  const home = path.join(work, 'home');
  const profile = path.join(work, 'profile');
  fs.mkdirSync(home);
  fs.mkdirSync(profile);
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  fs.writeFileSync(path.join(home, 'bridge-secret'), secret, { mode: 0o600 });

  // Load a private, absolute-path copy: the test browser never touches the
  // extension/ folder a developer has loaded in their own Chrome, and a build
  // running alongside cannot pull files out from under the test.
  const extensionCopy = path.join(work, 'extension');
  fs.cpSync(EXTENSION_DIR, extensionCopy, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionCopy, 'manifest.json'), 'utf8'));
  cleanup.push(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const fixtures = await startFixtures();
  cleanup.push(() => killTree(fixtures.child));
  const bridgePort = await freePort();

  process.env.BROWSERZAP_HOME = home;
  const { createBridgeServer } = require(path.join(ROOT, 'bridge-server', 'server.js'));
  // Value-free ring buffer: a failure bundle carries the last 500 bridge lines.
  const bridgeLog = [];
  const bridgeLogger = (message) => {
    bridgeLog.push(message);
    if (bridgeLog.length > 500) bridgeLog.shift();
    if (process.env.BROWSERZAP_E2E_DEBUG) process.stderr.write(`[bridge] ${message}\n`);
  };
  let bridge = createBridgeServer({ port: bridgePort, secret, log: bridgeLogger, limits: bridgeLimits() });
  await bridge.ready;
  cleanup.push(() => bridge.close());

  // Headless by default: a headed browser can raise modal dialogs (e.g. "Error
  // Loading Extension") that block the run until someone clicks OK.
  const headless = process.env.BROWSERZAP_E2E_HEADED ? [] : ['--headless=new'];
  const browser = spawn(chromium, [
    `--user-data-dir=${profile}`,
    `--load-extension=${extensionCopy}`,
    `--disable-extensions-except=${extensionCopy}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    `--window-size=${process.env.BROWSERZAP_E2E_WINDOW ?? '1280,900'}`,
    // A made-up domain for a picture (scripts/store-screenshots.mjs); unset in every test run.
    ...(process.env.BROWSERZAP_E2E_HOST_RULES ? [`--host-resolver-rules=${process.env.BROWSERZAP_E2E_HOST_RULES}`] : []),
    ...headless,
    'about:blank',
  ], {
    stdio: 'ignore',
    windowsHide: true,
    // The test extension has the real extension id, so this Chromium finds the
    // native helper registered on the developer's machine and starts it with
    // this environment. Without the port, that helper (on the sandbox secret)
    // started a bridge on the real default port 9334 and left it running, and
    // the owner's own Chrome could no longer pair (D-45).
    env: { ...process.env, BROWSERZAP_HOME: home, BROWSERZAP_BRIDGE_PORT: String(bridgePort) },
  });
  cleanup.push(() => killTree(browser));

  const portFile = path.join(profile, 'DevToolsActivePort');
  const [cdpPort, browserPath] = await until(() => {
    if (!fs.existsSync(portFile)) return null;
    const lines = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    return lines.length >= 2 ? lines : null;
  }, { timeout: 20000, what: 'Chromium DevTools port' });
  const cdp = await Cdp.connect(`ws://127.0.0.1:${cdpPort}${browserPath}`);

  cleanup.push(() => cdp.close());

  // ─── Console / exception guard (T7) ───────────────────────────────────────
  // Every target the stack owns is watched. An error from an extension target
  // (service worker or side panel) is a defect; errors inside fixture pages are
  // opt-in, because some fixtures log them on purpose.
  const consoleEntries = [];
  /** @type {Map<string, string>} CDP session id → target URL. */
  const watched = new Map();
  const describeTarget = (sessionId) => watched.get(sessionId) ?? '';
  async function watchSession(sessionId, url) {
    watched.set(sessionId, url);
    await cdp.send('Runtime.enable', {}, sessionId).catch(() => {});
    await cdp.send('Log.enable', {}, sessionId).catch(() => {});
  }
  async function watchTarget(targetId, url) {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await watchSession(sessionId, url);
    return sessionId;
  }
  cdp.onEvent((msg) => {
    if (msg.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = msg.params;
      if (watched.has(sessionId)) return;
      watchSession(sessionId, targetInfo?.url ?? '').catch(() => {});
    } else if (msg.method === 'Target.detachedFromTarget') {
      watched.delete(msg.params.sessionId);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails ?? {};
      consoleEntries.push({
        kind: 'exception',
        level: 'error',
        target: describeTarget(msg.sessionId),
        text: details.exception?.description ?? details.text ?? 'uncaught exception',
      });
    } else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'assert')) {
      consoleEntries.push({
        kind: 'console',
        level: msg.params.type,
        target: describeTarget(msg.sessionId),
        text: (msg.params.args ?? []).map((arg) => arg.value ?? arg.description ?? '').join(' '),
      });
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry?.level === 'error') {
      consoleEntries.push({
        kind: 'log',
        level: 'error',
        target: msg.params.entry.url ?? describeTarget(msg.sessionId),
        text: msg.params.entry.text ?? '',
      });
    }
  });
  // Auto-attach to service workers only. Staying attached to web pages would
  // make chrome.debugger report them as attached for good, so the tests that
  // prove BrowserZap lets go of a tab could never pass. The side panel page is
  // watched explicitly once the harness opens it.
  // No Target.setAutoAttach: even filtered, it held up tabs a page opened and
  // kept web pages "attached", so the tests proving BrowserZap lets go of a tab
  // could never pass. Instead, new targets are discovered, and only BrowserZap's
  // own (chrome-extension:// pages and its service worker, also after a restart)
  // are attached to and watched. Web pages are never attached by the guard.
  const isOurs = (info) => (info.type === 'page' || info.type === 'service_worker') && info.url.startsWith('chrome-extension://');
  const watchedTargets = new Set();
  cdp.onEvent((msg) => {
    if (msg.method !== 'Target.targetCreated' && msg.method !== 'Target.targetInfoChanged') return;
    const info = msg.params.targetInfo;
    if (!info || !isOurs(info) || watchedTargets.has(info.targetId)) return;
    watchedTargets.add(info.targetId);
    watchTarget(info.targetId, info.url).catch(() => watchedTargets.delete(info.targetId));
  });
  await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (isOurs(target) && !watchedTargets.has(target.targetId)) {
      watchedTargets.add(target.targetId);
      watchTarget(target.targetId, target.url).catch(() => {});
    }
  }

  // Identify BrowserZap by asking each extension service worker for its manifest
  // name. Chromium ships component extensions with service workers of its own,
  // so "the first service worker" is not necessarily ours.
  const extensionId = await until(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const t of targetInfos) {
      if (t.type !== 'service_worker' || !t.url.startsWith('chrome-extension://')) continue;
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      try {
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: 'chrome.runtime.getManifest().name', returnByValue: true,
        }, sessionId);
        if (result?.value === manifest.name) return new URL(t.url).host;
      } finally {
        await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      }
    }
    return null;
  }, { timeout: 15000, what: `the ${manifest.name} extension to load (is extension/manifest.json valid?)` });

  // Watch the extension's service worker from here on: its errors are defects.
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.type === 'service_worker' && target.url.startsWith(`chrome-extension://${extensionId}`)) {
      await watchTarget(target.targetId, target.url).catch(() => {});
    }
  }

  // Open the side panel page as a tab and pair through its UI.
  const panelUrl = `chrome-extension://${extensionId}/sidepanel.html`;
  let panelSession = null;

  async function panelEval(expression) {
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    }, panelSession);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  // Right after startup the extension can still be registering, and the first
  // load of its page lands on chrome-error://. Retry a few times.
  for (let attempt = 1; ; attempt++) {
    const { targetId } = await cdp.send('Target.createTarget', { url: panelUrl });
    watchedTargets.add(targetId); // watched through panelSession below, not a second session
    ({ sessionId: panelSession } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    const ready = await until(() => panelEval(`location.protocol === 'chrome-extension:' && !!document.getElementById('status-badge')`), {
      timeout: 4000, what: 'side panel UI',
    }).catch(() => false);
    if (ready) break;
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    if (attempt === 5) throw new Error('The BrowserZap side panel page never loaded.');
    await sleep(1000);
  }
  await watchSession(panelSession, panelUrl);

  // The page's script attaches the button handlers and then renders state; the
  // static HTML says "offline" until it has run. Clicking earlier does nothing.
  await until(() => panelEval(`document.getElementById('status-badge').textContent.trim() !== 'offline'`), {
    what: 'side panel script to initialise',
  });
  // Pair the way Settings → Advanced does (settings.html), straight through the
  // background: the side panel no longer holds those fields.
  await panelEval(`(async () => {
    const send = (type, data) => chrome.runtime.sendMessage({ source: 'sidepanel', type, ...data });
    await chrome.storage.local.set({ bridgePort: ${bridgePort} });
    await send('disconnect');
    await send('connect', { port: ${bridgePort} });
    await new Promise((r) => setTimeout(r, 300));
    await send('set_token', { token: '${secret}' });
  })()`);
  await until(() => panelEval(
    `chrome.storage.local.get(['bridgeToken', 'bridgePort']).then((s) => s.bridgeToken === '${secret}' && s.bridgePort === ${bridgePort})`,
  ), { what: 'pairing token and port to be saved' });
  // set_token resolved above only after the background handled it (and started
  // its reconnect), so a "connected" read from here on is the new socket.
  await until(() => panelEval(`chrome.runtime.sendMessage({ source: 'sidepanel', type: 'get_state' }).then((s) => s.connected === true)`), {
    timeout: 15000, what: 'extension connected to bridge',
  }).catch(async (err) => {
    const panel = await panelEval(`document.getElementById('status-badge').textContent + ' | ' +
      document.getElementById('status-message').textContent + ' | ' + document.getElementById('conflict-banner').textContent`).catch((e) => e.message);
    throw new Error(`${err.message}; side panel says: ${panel}`);
  });

  /** Evaluate in the first page whose URL contains `fragment` (independent check). */
  async function pageEval(fragment, expression) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /**
   * Screenshot a page (first URL containing `fragment`) or the side panel
   * (`fragment === 'sidepanel'`) at a fixed viewport, for the demo report.
   */
  async function screenshot(fragment, { width = 1280, height = 800, scale = 1 } = {}) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = fragment === 'sidepanel'
      ? targetInfos.find((t) => t.url.startsWith(panelUrl))
      : targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    await cdp.send('Target.activateTarget', { targetId: target.targetId });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }, sessionId);
      await sleep(250);
      // Clip to the emulated size: when it exceeds the real window, an unclipped 2x capture tiles.
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } }, sessionId);
      await cdp.send('Emulation.clearDeviceMetricsOverride', {}, sessionId).catch(() => {});
      return Buffer.from(data, 'base64');
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /**
   * Act as the person at the keyboard on the first page whose URL contains
   * `fragment`: real (isTrusted) input through Chrome's input pipeline.
   *   { click: 'css selector' } · { type: 'text' } (into the focused field) · { key: 'Tab' | 'Enter' }
   */
  async function userInput(fragment, steps) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const KEYS = { Tab: 9, Enter: 13, Escape: 27 };
    try {
      for (const step of steps) {
        if (step.click) {
          const { result } = await cdp.send('Runtime.evaluate', {
            expression: `(() => { const el = document.querySelector(${JSON.stringify(step.click)}); if (!el) return null;
              el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
            returnByValue: true,
          }, sessionId);
          if (!result.value) throw new Error(`userInput: nothing matches ${step.click}`);
          const { x, y } = result.value;
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
        } else if (step.type !== undefined) {
          await cdp.send('Input.insertText', { text: step.type }, sessionId);
        } else if (step.key) {
          const code = KEYS[step.key];
          // modifiers is CDP's bit field: { key: 'Enter', modifiers: 2 } is Ctrl+Enter.
          const modifiers = step.modifiers ?? 0;
          await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: step.key, code: step.key, windowsVirtualKeyCode: code, modifiers }, sessionId);
          if (step.key === 'Enter' && !modifiers) await cdp.send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', text: '\r' }, sessionId);
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: step.key, code: step.key, windowsVirtualKeyCode: code, modifiers }, sessionId);
        }
        await sleep(120);
      }
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /** Close the first page whose URL contains `fragment`, the way a user closes a tab. */
  async function closePage(fragment) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }

  /**
   * Whether a page's tab is the active one. Chrome's own answer, not
   * `document.visibilityState`: the extension's focus emulation (D-0.8-10)
   * makes a background tab report "visible" on purpose.
   */
  async function tabActive(fragment) {
    return panelEval(`chrome.tabs.query({}).then((tabs) => {
      const tab = tabs.find((t) => (t.url || '').includes(${JSON.stringify(fragment)}));
      return tab ? tab.active : null;
    })`);
  }

  /** Bring a page's tab to the front, the way the person clicking it would. */
  async function activate(fragment) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    await cdp.send('Target.activateTarget', { targetId: target.targetId });
    await until(() => tabActive(fragment), {
      what: `the ${fragment} tab in the foreground`,
    });
  }

  /**
   * Put a page back in the background by bringing the side panel's tab forward,
   * the way a person switching windows would. A hand-off brings the session tab
   * to the front on purpose, so tests of the background-tab path ask for this.
   */
  async function background(fragment) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const panelTarget = targetInfos.find((t) => t.url.startsWith(panelUrl));
    if (!panelTarget) throw new Error('the side panel tab is gone');
    await cdp.send('Target.activateTarget', { targetId: panelTarget.targetId });
    await until(async () => (await tabActive(fragment)) === false, {
      what: `the ${fragment} tab in the background`,
    });
  }

  /**
   * Read and act inside BrowserZap's in-page overlays. Their shadow roots are
   * closed, so neither the page nor Runtime.evaluate can see inside them; the
   * DevTools protocol can, which is the only honest way for a test to check
   * what the overlays actually draw.
   *
   * `run` receives the pierced tree and `call(backendNodeId, fn)`, which
   * resolves a node and calls `fn` on it in the page — so `this.click()` is an
   * untrusted click, exactly what a page script could do.
   */
  async function overlays(fragment, run) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
      const simplify = (node) => {
        const out = {
          nodeType: node.nodeType,
          nodeName: node.nodeName,
          value: node.nodeValue ?? '',
          backendNodeId: node.backendNodeId,
          attrs: {},
          children: [],
        };
        const list = node.attributes ?? [];
        for (let i = 0; i < list.length; i += 2) out.attrs[list[i]] = list[i + 1];
        for (const child of node.children ?? []) out.children.push(simplify(child));
        // With pierce: true the tree carries shadow roots, closed ones included.
        for (const shadow of node.shadowRoots ?? []) out.children.push(simplify(shadow));
        return out;
      };
      const call = async (backendNodeId, functionDeclaration) => {
        const { object } = await cdp.send('DOM.resolveNode', { backendNodeId }, sessionId);
        const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
          objectId: object.objectId, functionDeclaration, returnByValue: true,
        }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      };
      return await run({ tree: simplify(root), call });
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /** Real (isTrusted) mouse events in order: [{ type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x, y }]. */
  async function mouseEvents(fragment, events) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      for (const event of events) {
        const pressed = event.type !== 'mouseMoved';
        await cdp.send('Input.dispatchMouseEvent', { button: pressed ? 'left' : 'none', clickCount: pressed ? 1 : 0, ...event }, sessionId);
      }
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /** A real (isTrusted) click at a viewport point, through Chrome's input pipeline. */
  async function clickAt(fragment, x, y) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
    } finally {
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  async function restartBridge() {
    await bridge.close();
    await sleep(300);
    bridge = createBridgeServer({ port: bridgePort, secret, log: bridgeLogger, limits: bridgeLimits() });
    await bridge.ready;
  }

  async function stopBridge() {
    await bridge.close();
  }

  /** Errors logged by extension targets (opt-in for fixture pages, which log on purpose). */
  function consoleErrors({ includePages = false } = {}) {
    if (includePages) return [...consoleEntries];
    return consoleEntries.filter((entry) => String(entry.target).startsWith('chrome-extension://'));
  }
  const clearConsoleErrors = () => { consoleEntries.length = 0; };

  /** Suspend the MV3 service worker the way Chrome does after 30 s idle (T7). */
  async function suspendServiceWorker() {
    // The ServiceWorker domain lives on a page session, not on the browser one.
    await cdp.send('ServiceWorker.enable', {}, panelSession).catch(() => {});
    await cdp.send('ServiceWorker.stopAllWorkers', {}, panelSession);
  }

  /** Run a page or panel read at one viewport width, restoring the default afterwards. */
  async function withViewport(fragment, width, height, run) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = fragment === 'sidepanel'
      ? targetInfos.find((t) => t.url.startsWith(panelUrl))
      : targetInfos.find((t) => t.type === 'page' && t.url.includes(fragment));
    if (!target) throw new Error(`no page matching ${fragment}`);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
      await sleep(200);
      return await run(sessionId);
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride', {}, sessionId).catch(() => {});
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  /** Evaluate an expression in a page/panel at one viewport width. */
  async function layout(fragment, width, expression, height = 900) {
    return withViewport(fragment, width, height, async (sessionId) => {
      const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    });
  }

  /**
   * Everything a failed test needs to be understood without a re-run, in one
   * folder (T1): MCP stderr, the bridge ring buffer, both screenshots, the
   * overlay tree, the result envelopes and the timings.
   */
  async function dumpFailure({ mcp, fragment = '', name = 'failure' } = {}) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = String(name).replace(/[^a-z0-9._-]+/gi, '-').slice(0, 60) || 'failure';
    const dir = path.join(ROOT, 'artifacts', 'e2e-failures', `${stamp}-${slug}`);
    fs.mkdirSync(dir, { recursive: true });
    const write = (file, body) => {
      try {
        if (Buffer.isBuffer(body)) fs.writeFileSync(path.join(dir, file), body);
        else fs.writeFileSync(path.join(dir, file), typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`);
      } catch { /* a bundle must never hide the failure */ }
    };
    write('test.json', {
      name, fragment, when: new Date().toISOString(),
      build: E2E_LIMITS ? 'extension-e2e' : 'extension',
      limits: E2E_LIMITS ? E2E_LIMIT_OVERRIDES : 'production',
      chromium, extensionId, bridgePort,
    });
    write('mcp-stderr.log', mcp?.stderr?.() ?? '');
    write('bridge.log', `${bridgeLog.join('\n')}\n`);
    write('envelopes.json', mcp?.history ?? []);
    write('timings.json', mcp?.timings ?? []);
    write('console.json', consoleEntries);
    if (fragment) {
      try { write('page.png', await screenshot(fragment, { width: 1280, height: 900 })); } catch { /* page gone */ }
      try { write('overlays.json', await overlays(fragment, ({ tree }) => tree)); } catch { /* no overlays */ }
    }
    try { write('panel.png', await screenshot('sidepanel', { width: 420, height: 900 })); } catch { /* panel gone */ }
    const panelText = await panelEval('document.body.innerText').catch(() => null);
    const pageUrl = fragment ? await pageEval(fragment, 'location.href').catch(() => null) : null;
    write('state.json', { pageUrl, panelText });
    return dir;
  }

  async function stop() {
    try { cdp.close(); } catch { /* gone */ }
    // Whole tree: a plain kill() leaves Chromium's children behind on Windows (measured: 1.28 GB stranded).
    killTree(browser);
    killTree(fixtures.child);
    await bridge.close().catch(() => {});

    // Orphan scan (T7): a process this stack started must be gone; a temp folder
    // Windows still holds open is reported but cannot fail an otherwise good run.
    // (This used to sleep 500 ms first; the poll below waits for the thing the sleep stood for, the processes being gone.)
    const leftovers = [];
    for (const [label, pid] of [['chromium', browser.pid], ['fixtures', fixtures.child.pid]]) {
      if (isAlive(pid)) {
        await until(() => !isAlive(pid), { timeout: 5000, interval: 25, what: `${label} to exit` })
          .catch(async () => {
            // One more attempt, then report the pid so it can be closed rather than leaking silently.
            killTree({ pid });
            await sleep(500);
            if (isAlive(pid)) leftovers.push(`${label}:${pid}`);
          });
      }
    }
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { leftovers.push('temp-dir'); }
    if (leftovers.length) {
      try {
        fs.mkdirSync(path.join(ROOT, 'artifacts'), { recursive: true });
        fs.appendFileSync(path.join(ROOT, 'artifacts', 'e2e-cleanup.json'), `${JSON.stringify({ at: new Date().toISOString(), leftovers })}\n`);
      } catch { /* report is best effort */ }
      if (leftovers.some((item) => item !== 'temp-dir')) process.stderr.write(`[e2e] leftovers after stop: ${leftovers.join(', ')}\n`);
    }
    stackLeftovers = leftovers;
  }
  let stackLeftovers = [];

  return {
    chromium,
    extensionId,
    home,
    secret,
    bridgePort,
    fixtures,
    panelEval,
    pageEval,
    screenshot,
    closePage,
    activate,
    tabActive,
    background,
    userInput,
    overlays,
    clickAt,
    mouseEvents,
    restartBridge,
    stopBridge,
    stop,
    consoleErrors,
    clearConsoleErrors,
    suspendServiceWorker,
    withViewport,
    layout,
    dumpFailure,
    leftovers: () => stackLeftovers,
  };
}
