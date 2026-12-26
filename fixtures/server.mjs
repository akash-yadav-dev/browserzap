#!/usr/bin/env node
/**
 * BrowserZap fixture site — zero-dependency static server.
 *
 * Serves ./site on TWO loopback origins at the same time so cross-origin
 * behaviour can be tested against genuinely different origins:
 *
 *   primary    http://127.0.0.1:8788/   (default)
 *   secondary  http://127.0.0.1:8789/   (default)
 *
 * Hard rules for this file:
 *   - node:http / node:fs only. No npm dependencies, ever.
 *   - Binds loopback only (127.0.0.1). Never 0.0.0.0.
 *   - No telemetry, no outbound requests, nothing written to disk.
 *   - Reads only from ./site.
 *
 * Endpoints (available on BOTH origins):
 *   GET  /__health        -> {"ok":true,"port":<port>}
 *   GET  /__count         -> {"count":<n>}
 *   POST /__count         -> increments the shared counter, {"count":<n>}
 *   POST /__count/reset   -> resets the shared counter to 0, {"count":0}
 *
 * Slow-server endpoints (tests/e2e/slow-server.e2e.mjs, audit AU-31):
 *   GET  /__slow/<ms>/<path>  -> waits <ms> (max 120000) before answering, then serves /<path>
 *   GET  /__hang/<anything>   -> never answers (until the client gives up or the server stops)
 *   GET  /__status/<code>     -> an HTML page with that HTTP status (400–599)
 *
 * The counter is process-wide and therefore shared by both origins on purpose:
 * submit-result.html can be loaded from either origin and still read the value
 * that slow-submit.html produced. It is the idempotency evidence for the
 * "submit timeout does not blindly resubmit" test.
 *
 * Usage:
 *   node server.mjs
 *   node server.mjs --port 8788 --alt-port 8789
 *   node server.mjs --port=9001 --alt-port=9002
 */

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { WebSocketServer } from 'ws';

/** The credential every debugging fixture sends; tests assert it never reaches an agent. */
const FIXTURE_SECRET = 'fixture-secret-9f8e7d6c5b4a';
const SITE_ROOT = resolve(fileURLToPath(new URL('./site', import.meta.url)));
const HOST = '127.0.0.1';
const DEFAULT_PORT = 8788;
const DEFAULT_ALT_PORT = 8789;
const MAX_BODY_BYTES = 64 * 1024;

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.ico', 'image/x-icon'],
]);

/** Shared across both origins (documented above). */
let submitCount = 0;

const log = (port, message) => {
  process.stdout.write(`[fixtures:${port}] ${message}\n`);
};

function printUsage() {
  process.stdout.write(
    [
      'BrowserZap fixture server (zero dependencies)',
      '',
      'Usage: node server.mjs [--port <primary>] [--alt-port <secondary>]',
      '',
      `  --port      primary origin port   (default ${DEFAULT_PORT})`,
      `  --alt-port  secondary origin port (default ${DEFAULT_ALT_PORT})`,
      '  -h, --help  show this message',
      '',
      'Both ports serve ./site and expose /__health and /__count.',
      '',
    ].join('\n'),
  );
}

function toPort(value, fallback, flag) {
  if (value === undefined) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.stderr.write(`[fixtures] ${flag} must be an integer between 1 and 65535 (received: ${value})\n`);
    process.exit(2);
  }
  return port;
}

function readCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        port: { type: 'string' },
        'alt-port': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: true,
      strict: false,
    });
  } catch (error) {
    process.stderr.write(`[fixtures] could not parse arguments: ${error.message}\n`);
    process.exit(2);
  }

  const values = parsed.values ?? {};
  if (values.help) {
    printUsage();
    process.exit(0);
  }

  const port = toPort(values.port, DEFAULT_PORT, '--port');
  const altPort = toPort(values['alt-port'], DEFAULT_ALT_PORT, '--alt-port');

  if (port === altPort) {
    process.stderr.write(
      `[fixtures] --port and --alt-port must differ (both were ${port}); two origins cannot share one port\n`,
    );
    process.exit(2);
  }

  return { port, altPort };
}

function baseHeaders() {
  return {
    // Open CORS on purpose: the fixture exists to be driven across origins.
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    // Fixtures are edited while testing; never let a browser serve a stale copy.
    'Cache-Control': 'no-store',
    'X-Fixture-Server': 'browserzap-fixtures',
  };
}

function sendJson(res, statusCode, payload, port) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...baseHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  if (res.req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
  log(port, `${res.req.method} ${res.req.url} ${statusCode} ${body}`);
}

function sendText(res, statusCode, message, port) {
  const body = `${message}\n`;
  res.writeHead(statusCode, {
    ...baseHeaders(),
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  if (res.req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
  log(port, `${res.req.method} ${res.req.url} ${statusCode} ${message}`);
}

/** Read and discard a request body, returning its byte length. Nothing is buffered. */
async function drainBody(req) {
  let bytes = 0;
  for await (const chunk of req) bytes += chunk.length;
  return bytes;
}

async function sendFile(req, res, filePath, port) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    sendText(res, 404, `404 Not Found: ${req.url}`, port);
    return;
  }

  if (info.isDirectory()) {
    sendText(res, 404, `404 Not Found (directory listing disabled): ${req.url}`, port);
    return;
  }

  const type = MIME.get(extname(filePath).toLowerCase()) ?? 'application/octet-stream';
  res.writeHead(200, {
    ...baseHeaders(),
    'Content-Type': type,
    'Content-Length': info.size,
  });

  if (req.method === 'HEAD') {
    res.end();
    log(port, `HEAD ${req.url} 200 ${type}`);
    return;
  }

  const stream = createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  log(port, `GET ${req.url} 200 ${type} ${info.size}B`);
}

function resolveRequestPath(pathname) {
  const relative = pathname === '/' ? '/index.html' : pathname;
  const target = resolve(SITE_ROOT, `.${relative}`);
  if (target !== SITE_ROOT && !target.startsWith(SITE_ROOT + sep)) return null;
  return target;
}

/**
 * A fixture page served with one plain instruction banner at the top
 * (`?bz-note=<text>`). Sticky, in the flow, so it never covers a control; the
 * text is escaped and capped. Used by the real-Chrome check (K-10).
 */
async function sendFileWithBanner(req, res, filePath, text, port) {
  const note = String(text).replace(/\s+/g, ' ').trim().slice(0, 400);
  const escaped = note.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  let html;
  try {
    html = await readFile(filePath, 'utf8');
  } catch {
    sendText(res, 404, `404 Not Found: ${req.url}`, port);
    return;
  }
  const banner = `<div id="bz-check-note" role="status" style="position:sticky;top:0;z-index:5;margin:0;` +
    `padding:12px 16px;background:#1b1b1b;color:#fff;border-bottom:3px solid #d9480f;` +
    `font:600 14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif">` +
    `<span style="display:block;text-transform:uppercase;letter-spacing:.06em;font-size:11px;opacity:.75">` +
    `BrowserZap check</span>${escaped}</div>`;
  const injected = /<body[^>]*>/i.test(html)
    ? html.replace(/<body[^>]*>/i, (tag) => `${tag}${banner}`)
    : `${banner}${html}`;
  res.writeHead(200, {
    ...baseHeaders(),
    'Content-Type': MIME.get('.html'),
    'Content-Length': Buffer.byteLength(injected),
  });
  res.end(req.method === 'HEAD' ? undefined : injected);
  log(port, `${req.method} ${req.url} 200 banner`);
}

/** Requests held open by /__hang, closed when the server stops. */
const hanging = new Set();

function createFixtureServer(port) {
  return createServer(async (req, res) => {
    let pathname;
    let requestUrl;
    try {
      requestUrl = new URL(req.url, `http://${HOST}:${port}`);
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      sendText(res, 400, '400 Bad Request: malformed URL', port);
      return;
    }

    const method = req.method ?? 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204, baseHeaders());
      res.end();
      log(port, `OPTIONS ${pathname} 204`);
      return;
    }

    if (pathname === '/__health') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, '405 Method Not Allowed: /__health is GET only', port);
        return;
      }
      sendJson(res, 200, { ok: true, port }, port);
      return;
    }

    // A real HTTP redirect (302) to another fixture origin: /__redirect?to=http://127.0.0.1:<port>/<path>. Unlike
    // redirect.html it has no page of its own, so a reader never sees a document before the redirect lands.
    if (pathname === '/__redirect') {
      const to = requestUrl.searchParams.get('to') ?? '';
      let target = null;
      try { const u = new URL(to); if (u.protocol === 'http:' && u.hostname === HOST) target = u.href; } catch { /* refused below */ }
      if (!target) {
        sendText(res, 400, '400 Bad Request: ?to= must be an http://127.0.0.1 address', port);
        return;
      }
      res.writeHead(302, { ...baseHeaders(), Location: target, 'Content-Length': '0' });
      res.end();
      log(port, `${method} ${pathname} 302 ${target}`);
      return;
    }

    if (pathname === '/__count') {
      if (method === 'GET' || method === 'HEAD') {
        sendJson(res, 200, { count: submitCount }, port);
        return;
      }
      if (method === 'POST') {
        const bytes = await drainBody(req);
        if (bytes > MAX_BODY_BYTES) {
          sendText(res, 413, `413 Payload Too Large: ${bytes} bytes exceeds ${MAX_BODY_BYTES}`, port);
          return;
        }
        submitCount += 1;
        sendJson(res, 200, { count: submitCount }, port);
        return;
      }
      sendText(res, 405, `405 Method Not Allowed: /__count accepts GET and POST (received ${method})`, port);
      return;
    }

    if (pathname === '/__count/reset') {
      if (method !== 'POST') {
        sendText(res, 405, '405 Method Not Allowed: /__count/reset is POST only', port);
        return;
      }
      await drainBody(req);
      submitCount = 0;
      sendJson(res, 200, { count: submitCount }, port);
      return;
    }

    const slow = pathname.match(/^\/__slow\/(\d+)(\/.*)$/);
    if (slow) {
      const ms = Math.min(Number(slow[1]), 120_000);
      log(port, `${method} ${pathname} delaying ${ms} ms`);
      const timer = setTimeout(() => {
        const target = resolveRequestPath(slow[2]);
        if (target === null) sendText(res, 403, '403 Forbidden', port);
        else sendFile(req, res, target, port);
      }, ms);
      res.on('close', () => clearTimeout(timer));
      return;
    }

    // 0.9.1 debugging tools (tests/e2e/debug-tools.e2e.mjs): a response that carries credentials in its body,
    // headers and Set-Cookie, so the test can prove page_request / page_har never hand them on.
    if (pathname === '/__token') {
      const body = JSON.stringify({ access_token: FIXTURE_SECRET, token_type: 'Bearer', expires_in: 3599, user: { id: 7, name: 'Pat' } });
      res.writeHead(200, {
        ...baseHeaders(),
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'X-Api-Key': FIXTURE_SECRET,
        'Set-Cookie': `sid=${FIXTURE_SECRET}; Path=/; HttpOnly`,
      });
      res.end(method === 'HEAD' ? undefined : body);
      log(port, `${method} ${pathname} 200 token`);
      return;
    }

    // Server-sent events: one ordinary message and one that carries a token, then the stream stays open.
    if (pathname === '/__sse') {
      res.writeHead(200, { ...baseHeaders(), 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(`event: tick
id: 1
data: {"count":1}

`);
      res.write(`event: auth
id: 2
data: {"token":"${FIXTURE_SECRET}"}

`);
      hanging.add(res);
      res.on('close', () => hanging.delete(res));
      log(port, `${method} ${pathname} sse`);
      return;
    }

    if (pathname.startsWith('/__hang/')) {
      hanging.add(res);
      res.on('close', () => hanging.delete(res));
      log(port, `${method} ${pathname} held open`);
      return;
    }

    const status = pathname.match(/^\/__status\/([45]\d\d)$/);
    if (status) {
      const code = Number(status[1]);
      const body = `<!doctype html><title>Error ${code}</title><h1>Error ${code}</h1><p>The fixture server answered ${code}.</p>`;
      res.writeHead(code, { ...baseHeaders(), 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(method === 'HEAD' ? undefined : body);
      log(port, `${method} ${pathname} ${code}`);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, `405 Method Not Allowed: static fixture files are GET/HEAD only (received ${method})`, port);
      return;
    }

    const target = resolveRequestPath(pathname);
    if (target === null) {
      sendText(res, 403, `403 Forbidden: ${pathname} escapes the site root`, port);
      return;
    }

    // `?bz-note=<text>` serves the same page with a plain banner at the top.
    // The real-Chrome check uses it so every instruction is on the page the
    // person is looking at, not only in the terminal.
    const bannerText = requestUrl.searchParams.get('bz-note');
    if (bannerText && pathname.endsWith('.html')) {
      await sendFileWithBanner(req, res, target, bannerText, port);
      return;
    }

    await sendFile(req, res, target, port);
  });
}

const { port, altPort } = readCliArgs(process.argv.slice(2));

const servers = [
  { port, label: 'primary  ' },
  { port: altPort, label: 'secondary' },
];

const listeners = servers.map(({ port: listenPort }) => createFixtureServer(listenPort));

// WebSocket at /__ws on both origins: greets with a token-bearing frame, then echoes every text frame.
for (const server of listeners) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!String(req.url ?? '').startsWith('/__ws')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: 'hello', session_token: FIXTURE_SECRET }));
      ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }));
    });
  });
}

let listening = 0;
let exiting = false;

function shutdown(code) {
  if (exiting) return;
  exiting = true;
  for (const res of hanging) res.destroy();
  for (const server of listeners) {
    try {
      server.close();
    } catch {
      /* already closed */
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => {
  process.stdout.write('[fixtures] SIGINT — shutting down both origins\n');
  shutdown(0);
});
process.on('SIGTERM', () => {
  process.stdout.write('[fixtures] SIGTERM — shutting down both origins\n');
  shutdown(0);
});

listeners.forEach((server, index) => {
  const listenPort = servers[index].port;

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      process.stderr.write(
        `[fixtures] port ${listenPort} is already in use — stop the other process or pass --port / --alt-port\n`,
      );
    } else {
      process.stderr.write(`[fixtures] server error on ${listenPort}: ${error.message}\n`);
    }
    shutdown(1);
  });

  server.listen(listenPort, HOST, () => {
    const { label } = servers[index];
    // One startup line per origin, with the exact URL.
    process.stdout.write(`[fixtures] ${label} origin: http://${HOST}:${listenPort}/\n`);
    listening += 1;

    if (listening === listeners.length) {
      process.stdout.write(`[fixtures] health:  http://${HOST}:${port}/__health , http://${HOST}:${altPort}/__health\n`);
      process.stdout.write(`[fixtures] counter: http://${HOST}:${port}/__count (shared by both origins; reset with POST /__count/reset)\n`);
      process.stdout.write(`[fixtures] serving ${SITE_ROOT} — loopback only, no telemetry, nothing written to disk\n`);
      process.stdout.write(`[fixtures] start on: http://${HOST}:${port}/index.html\n`);
    }
  });
});
