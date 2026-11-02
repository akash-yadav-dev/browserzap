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
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws');

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
const EXTENSION_DIR = path.join(ROOT, 'extension');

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

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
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
    timings.push({ tool: name, ms: Date.now() - started, ok: envelope.ok, code: envelope.error?.code });
    return Object.assign(envelope, { _content: content });
  }

  async function stop() {
    child.stdin.end();
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(); }, 3000);
    });
  }

  return { child, request, call, stop, timings, stderr: () => stderr };
}

// ─── The whole stack ─────────────────────────────────────────────────────────

export async function startStack() {
  const cleanup = [];
  try {
    return await launch(cleanup);
  } catch (err) {
    // Never leave a browser, fixture server or bridge behind after a failed start.
    for (const fn of cleanup.reverse()) await Promise.resolve().then(fn).catch(() => {});
    throw err;
  }
}

async function launch(cleanup) {
  const chromium = findChromium();
  if (!chromium) return { skip: 'No Chromium with --load-extension support found (set BROWSERZAP_E2E_CHROME).' };
  if (!fs.existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    return { skip: 'extension/ is not built. Run "npm run build" first.' };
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
  cleanup.push(() => fixtures.child.kill());
  const bridgePort = await freePort();

  process.env.BROWSERZAP_HOME = home;
  const { createBridgeServer } = require(path.join(ROOT, 'bridge-server', 'server.js'));
  let bridge = createBridgeServer({ port: bridgePort, secret, log: process.env.BROWSERZAP_E2E_DEBUG ? (m) => process.stderr.write(`[bridge] ${m}
`) : () => {} });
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
    '--window-size=1280,900',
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
  cleanup.push(() => browser.kill());

  const portFile = path.join(profile, 'DevToolsActivePort');
  const [cdpPort, browserPath] = await until(() => {
    if (!fs.existsSync(portFile)) return null;
    const lines = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    return lines.length >= 2 ? lines : null;
  }, { timeout: 20000, what: 'Chromium DevTools port' });
  const cdp = await Cdp.connect(`ws://127.0.0.1:${cdpPort}${browserPath}`);

  cleanup.push(() => cdp.close());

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
    ({ sessionId: panelSession } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    const ready = await until(() => panelEval(`location.protocol === 'chrome-extension:' && !!document.getElementById('save-token-btn')`), {
      timeout: 4000, what: 'side panel UI',
    }).catch(() => false);
    if (ready) break;
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    if (attempt === 5) throw new Error('The BrowserZap side panel page never loaded.');
    await sleep(1000);
  }

  // The page's script attaches the button handlers and then renders state; the
  // static HTML says "offline" until it has run. Clicking earlier does nothing.
  await until(() => panelEval(`document.getElementById('status-badge').textContent.trim() !== 'offline'`), {
    what: 'side panel script to initialise',
  });
  await panelEval(`(async () => {
    document.getElementById('port-input').value = '${bridgePort}';
    document.getElementById('save-port-btn').click();
    await new Promise((r) => setTimeout(r, 300));
    document.getElementById('token-input').value = '${secret}';
    document.getElementById('save-token-btn').click();
  })()`);
  await until(() => panelEval(
    `chrome.storage.local.get(['bridgeToken', 'bridgePort']).then((s) => s.bridgeToken === '${secret}' && s.bridgePort === ${bridgePort})`,
  ), { what: 'pairing token and port to be saved' });
  // Auto-pairing can satisfy the storage check before the pasted token's
  // reconnect has run, so a "connected" read now could be the socket that is
  // about to be replaced. The panel clears the token box only after the
  // background has handled set_token (and started its reconnect).
  await until(() => panelEval(`document.getElementById('token-input').value === ''`), {
    what: 'pasted token to be handed to the background',
  });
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
   * Put a page back in the background by bringing the side panel's tab forward,
   * the way a person switching windows would. A hand-off brings the session tab
   * to the front on purpose, so tests of the background-tab path ask for this.
   */
  async function background(fragment) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const panelTarget = targetInfos.find((t) => t.url.startsWith(panelUrl));
    if (!panelTarget) throw new Error('the side panel tab is gone');
    await cdp.send('Target.activateTarget', { targetId: panelTarget.targetId });
    await until(() => pageEval(fragment, `document.visibilityState === 'hidden'`), {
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
    bridge = createBridgeServer({ port: bridgePort, secret, log: process.env.BROWSERZAP_E2E_DEBUG ? (m) => process.stderr.write(`[bridge] ${m}
`) : () => {} });
    await bridge.ready;
  }

  async function stopBridge() {
    await bridge.close();
  }

  async function stop() {
    try { cdp.close(); } catch { /* gone */ }
    try { browser.kill(); } catch { /* gone */ }
    try { fixtures.child.kill(); } catch { /* gone */ }
    await bridge.close().catch(() => {});
    await sleep(500);
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows file locks */ }
  }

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
    background,
    userInput,
    overlays,
    clickAt,
    restartBridge,
    stopBridge,
    stop,
  };
}
