#!/usr/bin/env node

/**
 * MCP Server for Browsio
 *
 * Connects to the bridge server as an agent client with its own session.
 * If no bridge is running, starts one.
 *
 * Derived from Open Browser Control (MIT, Copyright (c) 2026 smankoo) at commit
 * 4e6c262. Browsio changes:
 *   - the bridge connection authenticates with the per-install pairing secret
 *   - `browser_execute_js` is removed: no arbitrary code execution tool exists
 *
 * MCP config (stdio):
 *   {"command": "node", "args": ["<path>/bridge-server/index.js"]}
 */

const { WebSocket } = require('ws');
const { spawn } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');

const { getOrCreateSecret } = require('./secret');
const { BIND_HOST, DEFAULT_PORT, PROTOCOL_VERSION } = require('./server');

const BRIDGE_PORT = parseInt(process.env.BROWSIO_BRIDGE_PORT || process.env.BRIDGE_PORT || String(DEFAULT_PORT), 10);
const SERVER_NAME = 'browsio';
const SERVER_VERSION = '0.1.0';
const SESSION_ID = crypto.randomUUID().slice(0, 8);
let sessionName = `MCP-${SESSION_ID}`;

// Screenshots saved to disk, paths returned to agent
const SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'browsio-screenshots-'));
fs.chmodSync(SCREENSHOT_DIR, 0o700);
let screenshotCounter = 0;

function saveScreenshot(base64Data) {
  const filename = `screenshot-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.png`;
  const filepath = path.join(SCREENSHOT_DIR, filename);
  fs.writeFileSync(filepath, Buffer.from(base64Data, 'base64'), { mode: 0o600 });
  return filepath;
}

// ─── Bridge Connection ───────────────────────────────────────────────────────

let ws = null;
let wsReady = false;
let wsConnected = false;   // WebSocket is open but session not yet started
let sessionStarted = false; // bridge confirmed our session
let bridgeProtocolVersion = null;
let actionId = 0;
const pendingActions = new Map();

// Read once at startup. The bridge reads the same file, so both sides agree
// without any secret ever crossing the wire in the clear or being logged.
let PAIRING_TOKEN = null;
function pairingToken() {
  if (PAIRING_TOKEN) return PAIRING_TOKEN;
  try {
    PAIRING_TOKEN = getOrCreateSecret();
  } catch (err) {
    log(`Could not read bridge secret: ${err.message}`);
    PAIRING_TOKEN = '';
  }
  return PAIRING_TOKEN;
}

function connectToBridge() {
  ws = new WebSocket(`ws://${BIND_HOST}:${BRIDGE_PORT}`);

  ws.on('open', () => {
    wsConnected = true;
    // Browsio: authenticate first. The bridge closes any connection that sends
    // anything other than a valid `hello` as its first frame.
    ws.send(JSON.stringify({
      type: 'hello',
      role: 'agent',
      token: pairingToken(),
      protocolVersion: PROTOCOL_VERSION,
      session: SESSION_ID,
      name: sessionName,
    }));
  });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      // Bridge confirms our session
      if (msg.type === 'session_started') {
        wsReady = true;
        sessionStarted = true;
        if (typeof msg.protocolVersion === 'number') bridgeProtocolVersion = msg.protocolVersion;
        log(`Session registered: ${msg.session} ("${msg.name}")`);
        return;
      }

      // Route results back to pending MCP requests
      if ((msg.type === 'result' || msg.type === 'tool_schema') && pendingActions.has(msg.id)) {
        const { resolve } = pendingActions.get(msg.id);
        pendingActions.delete(msg.id);
        resolve(msg);
      }
    } catch (err) {
      log(`Parse error: ${err.message}`);
    }
  });

  ws.on('close', (code) => {
    wsReady = false;
    wsConnected = false;
    sessionStarted = false;

    if (code === 4003) {
      log('Bridge rejected this client: invalid or missing pairing token.');
      log('Run "npm run bridge -- --print-token" and paste the token into the extension side panel.');
      // A bad token is not transient. Do not spin.
      for (const [id, { reject }] of pendingActions) {
        reject(new Error('BRIDGE_UNAUTHORIZED: pairing token rejected by the bridge.'));
        pendingActions.delete(id);
      }
      return;
    }

    log('Disconnected from bridge, reconnecting in 2s...');
    // Reject pending actions
    for (const [id, { reject }] of pendingActions) {
      reject(new Error('BRIDGE_DISCONNECTED: the local bridge connection dropped.'));
      pendingActions.delete(id);
    }
    setTimeout(connectToBridge, 2000);
  });

  ws.on('error', () => {});
}

function ensureSession() {
  return new Promise((resolve, reject) => {
    if (sessionStarted && wsReady) {
      resolve();
      return;
    }
    if (!wsConnected || !ws || ws.readyState !== WebSocket.OPEN) {
      reject(new Error(
        'BRIDGE_DISCONNECTED: the local bridge is not reachable.\n' +
        '1. Check that the bridge process is running (npm run health)\n' +
        '2. Check that the Browsio extension is loaded in Chrome'
      ));
      return;
    }
    // The bridge assigns our session during the handshake, so reaching here with
    // an open socket means the reply is still in flight.
    const check = setInterval(() => {
      if (sessionStarted && wsReady) {
        clearInterval(check);
        clearTimeout(timeout);
        resolve();
      }
    }, 50);
    const timeout = setTimeout(() => {
      clearInterval(check);
      reject(new Error('BRIDGE_UNAUTHORIZED: the bridge did not accept this session. Check the pairing token.'));
    }, 10000);
  });
}

function updateSessionName(name) {
  if (!sessionStarted) {
    // Session hasn't started yet — the name will be used when session_start is sent
    return;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: 'session_update',
      session: SESSION_ID,
      name,
    }));
  }
}

async function sendAction(action, params = {}) {
  await ensureSession();
  return new Promise((resolve, reject) => {

    const id = `${SESSION_ID}-${++actionId}`;
    const message = { type: 'action', action, id, session: SESSION_ID, params };

    pendingActions.set(id, { resolve, reject });
    ws.send(JSON.stringify(message));

    setTimeout(() => {
      if (pendingActions.has(id)) {
        pendingActions.delete(id);
        reject(new Error(`Timeout waiting for ${action} result (30s)`));
      }
    }, 30000);
  });
}

// ─── Start or Connect to Bridge ──────────────────────────────────────────────

function isPortInUse(port) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(500);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.connect(port, '127.0.0.1');
  });
}

async function ensureBridge() {
  const inUse = await isPortInUse(BRIDGE_PORT);

  if (inUse) {
    log(`Bridge already running on port ${BRIDGE_PORT}, connecting as client`);
  } else {
    log(`Starting bridge server on port ${BRIDGE_PORT}...`);
    const bridgePath = path.join(__dirname, 'server.js');
    const child = spawn(process.execPath, [bridgePath, '--port', String(BRIDGE_PORT)], {
      stdio: 'ignore',
      detached: true,
    });
    child.unref();

    // Wait briefly for it to start
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  connectToBridge();
}

// ─── MCP Tool Definitions ────────────────────────────────────────────────────

const MCP_TOOLS = [
  {
    name: 'browser_screenshot',
    description: 'Take a screenshot of the current browser page. Returns the file path to a saved PNG image. Screenshots are slow and heavy — prefer browser_get_dom and browser_get_page_info to understand page content and structure. Use screenshots only when you need to verify visual layout, debug rendering issues, or when DOM inspection is insufficient (e.g. canvas, images, charts). The response includes a `pageRect` describing which page-coordinate region the image depicts. To zoom into fine detail (especially after a full-page shot), call again with `rect:{x,y,width,height}` narrowed to a sub-region of that pageRect — coordinates are page CSS pixels.',
    inputSchema: {
      type: 'object',
      properties: {
        fullPage: { type: 'boolean', description: 'Capture full scrollable page instead of just viewport' },
        selector: { type: 'string', description: 'CSS selector to screenshot a specific element' },
        rect: {
          type: 'object',
          description: 'Page-coordinate rectangle to capture at full CSS resolution. Use this to zoom into a region returned in a prior screenshot\'s pageRect.',
          properties: {
            x: { type: 'number', description: 'Left edge in page CSS pixels' },
            y: { type: 'number', description: 'Top edge in page CSS pixels' },
            width: { type: 'number', description: 'Width in page CSS pixels' },
            height: { type: 'number', description: 'Height in page CSS pixels' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
      },
    },
  },
  {
    name: 'browser_click',
    description: 'Click on a page element. Specify by CSS selector, visible text, or x/y coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of element to click' },
        text: { type: 'string', description: 'Visible text of element to click' },
        x: { type: 'number', description: 'X coordinate to click' },
        y: { type: 'number', description: 'Y coordinate to click' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default: left)' },
      },
    },
  },
  {
    name: 'browser_type',
    description: 'Type text into the focused element or a specific element.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to type' },
        selector: { type: 'string', description: 'CSS selector to focus before typing' },
        clear: { type: 'boolean', description: 'Clear existing text before typing' },
        pressEnter: { type: 'boolean', description: 'Press Enter after typing' },
      },
      required: ['text'],
    },
  },
  {
    name: 'browser_navigate',
    description: 'Navigate to a URL in the current tab.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to navigate to' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page in a direction.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction' },
        amount: { type: 'number', description: 'Pixels to scroll (default: 500)' },
        selector: { type: 'string', description: 'Scroll within a specific element' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_get_dom',
    description: 'Get the page DOM structure. Returns interactive elements with their text, roles, and positions. This is the primary way to understand what is on the page — use it to find elements to click, read text content, and understand page layout. Faster and more detailed than screenshots.',
    inputSchema: {
      type: 'object',
      properties: {
        simplified: { type: 'boolean', description: 'Return simplified interactive elements (default: true)' },
        selector: { type: 'string', description: 'Scope to a CSS selector' },
      },
    },
  },
  {
    name: 'browser_get_page_info',
    description: 'Get current page metadata: URL, title, dimensions, scroll position. Use this to quickly check where you are and whether navigation succeeded — much faster than a screenshot.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_wait',
    description: 'Wait for a condition: element to appear, text to show, or fixed time.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'Wait for element matching selector' },
        text: { type: 'string', description: 'Wait for text to appear on page' },
        ms: { type: 'number', description: 'Wait fixed milliseconds' },
        timeout: { type: 'number', description: 'Max wait time in ms (default: 10000)' },
      },
    },
  },
  {
    name: 'browser_keypress',
    description: 'Press a keyboard key, optionally with modifiers.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key name (Enter, Tab, Escape, ArrowDown, etc.)' },
        modifiers: { type: 'array', items: { type: 'string', enum: ['ctrl', 'alt', 'shift', 'meta'] } },
      },
      required: ['key'],
    },
  },
  {
    name: 'browser_request_user',
    description: 'Ask the user to perform an action (e.g., sign in, solve CAPTCHA). AI pauses until user signals done.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Message explaining what the user needs to do' },
        timeout: { type: 'number', description: 'Auto-resume after this many ms (optional)' },
      },
      required: ['message'],
    },
  },
  {
    name: 'browser_new_tab',
    description: 'Open a new browser tab.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open (default: about:blank)' },
      },
    },
  },
  {
    name: 'browser_list_tabs',
    description: 'List all open browser tabs in this session.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_switch_tab',
    description: 'Switch to a specific browser tab by its ID.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab ID to switch to (get IDs from browser_list_tabs)' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_hover',
    description: 'Move mouse over an element to trigger hover effects.',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string' }, text: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } },
    },
  },
  {
    name: 'browser_select_option',
    description: 'Select an option from a dropdown <select> element.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the select element' },
        value: { type: 'string', description: 'Option value to select' },
        text: { type: 'string', description: 'Option text to match' },
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_new_tab_group',
    description: 'Create a new named tab group for a task. Use this to organize browsing by task — each group gets a label visible in Chrome. The new group becomes the active group; new tabs and navigations happen inside it.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short task name for the tab group (e.g. "Search flights", "Debug login")' },
        url: { type: 'string', description: 'URL to open in the first tab (default: about:blank)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'browser_set_session_name',
    description: 'Set a descriptive name for this browser session. The name appears on the Chrome tab group so the user can identify what task this session is working on. Call this early with a short task summary (e.g. "Search flights to Paris", "Debug login page").',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short descriptive name for this session (shown on Chrome tab group)' },
      },
      required: ['name'],
    },
  },
];

const TOOL_TO_ACTION = {
  browser_screenshot: 'screenshot',
  browser_click: 'click',
  browser_type: 'type',
  browser_navigate: 'navigate',
  browser_scroll: 'scroll',
  browser_get_dom: 'get_dom',
  browser_get_page_info: 'get_page_info',
  browser_wait: 'wait',
  browser_keypress: 'keypress',
  browser_request_user: 'request_user',
  browser_new_tab: 'new_tab',
  browser_new_tab_group: 'new_tab_group',
  browser_list_tabs: 'list_tabs',
  browser_switch_tab: 'switch_tab',
  browser_hover: 'hover',
  browser_select_option: 'select_option',
};

// ─── MCP JSON-RPC Handler ────────────────────────────────────────────────────

function log(msg) {
  process.stderr.write(`[${SERVER_NAME}:${SESSION_ID}] ${msg}\n`);
}

function sendJsonRpc(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sendResult(id, result) {
  sendJsonRpc({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendJsonRpc({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(request) {
  const { id, method, params } = request;

  switch (method) {
    case 'initialize': {
      // Capture the MCP client's name (e.g. "claude-desktop", "cursor")
      const clientName = params?.clientInfo?.name;
      if (clientName) {
        sessionName = clientName;
        updateSessionName(sessionName);
      }
      sendResult(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
      break;
    }

    case 'notifications/initialized':
      break;

    case 'tools/list':
      sendResult(id, { tools: MCP_TOOLS });
      break;

    case 'tools/call': {
      const toolName = params?.name;
      const args = params?.arguments || {};

      // Handle local tools (not forwarded to extension)
      if (toolName === 'browser_set_session_name') {
        const newName = args.name;
        if (!newName) {
          sendError(id, -32602, 'Missing required parameter: name');
          return;
        }
        sessionName = newName;
        updateSessionName(newName);
        log(`Session renamed to "${newName}"`);
        sendResult(id, {
          content: [{ type: 'text', text: `Session name set to "${newName}"` }],
        });
        return;
      }

      const actionName = TOOL_TO_ACTION[toolName];

      if (!actionName) {
        sendError(id, -32602, `Unknown tool: ${toolName}`);
        return;
      }

      try {
        const result = await sendAction(actionName, args);
        const content = [];

        if (result.success) {
          const summary = { ...result.data };
          if (summary.screenshot) {
            const filepath = saveScreenshot(summary.screenshot);
            summary.screenshot_path = filepath;
            delete summary.screenshot;
            log(`Screenshot saved: ${filepath}`);
          }
          if (result.pageState) summary.pageState = result.pageState;
          content.push({ type: 'text', text: JSON.stringify(summary, null, 2) });
          sendResult(id, { content });
        } else {
          sendResult(id, {
            content: [{ type: 'text', text: `Error: ${result.error}` }],
            isError: true,
          });
        }
      } catch (err) {
        sendResult(id, {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        });
      }
      break;
    }

    case 'ping':
      sendResult(id, {});
      break;

    default:
      if (id !== undefined) {
        sendError(id, -32601, `Method not found: ${method}`);
      }
  }
}

// ─── Stdio Transport ─────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const request = JSON.parse(trimmed);
    handleRequest(request).catch((err) => {
      log(`Handler error: ${err.message}`);
      if (request.id !== undefined) sendError(request.id, -32603, err.message);
    });
  } catch (err) {
    log(`Parse error: ${err.message}`);
  }
});

rl.on('close', () => {
  log('stdin closed, shutting down');
  if (ws) ws.close();
  process.exit(0);
});

// ─── Cleanup ─────────────────────────────────────────────────────────────────

process.on('SIGINT', () => { if (ws) ws.close(); process.exit(0); });
process.on('SIGTERM', () => { if (ws) ws.close(); process.exit(0); });

// ─── Start ───────────────────────────────────────────────────────────────────

ensureBridge();
log(`MCP server ready (session: ${SESSION_ID})`);
