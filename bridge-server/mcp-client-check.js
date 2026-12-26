'use strict';
/**
 * Checking a configured MCP client for `browserzap doctor` (E1): is its command
 * on this computer, is it a Windows batch file, and does a live MCP
 * `initialize` get answered. The one place that starts a client's own server,
 * and the one place that quotes an argument for cmd.exe (`cmdArg`).
 *
 * The child is always stopped, the environment and the pairing secret are never
 * printed, and a project's `.mcp.json` is never started (it came with the folder).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { systemExecutable, cmdExecutable } = require('./system-bin');

const { version: PACKAGE_VERSION } = require('../package.json');
const { mcpClientFiles, clientDetected, mcpClientEntry } = require('./mcp-clients');

/**
 * Whether a configured command is a file on this computer: an absolute path
 * must exist, any other value is looked up on PATH (a bare `node` or `npx`).
 */
function commandOnDisk(command, { env = process.env, platform = process.platform } = {}) {
  if (typeof command !== 'string' || !command) return false;
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return fs.existsSync(command);
  const extensions = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)] : [''];
  const folders = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  return folders.some((folder) => extensions.some((ext) => fs.existsSync(path.join(folder, `${command}${ext}`))
    || fs.existsSync(path.join(folder, `${command}${ext.toLowerCase()}`))));
}

/**
 * Whether a command is a Windows batch file (npx, pnpm and yarn are .cmd shims). Node refuses to spawn one
 * without a shell (CVE-2024-27980), so doctor reported a working `npx …` entry as broken. Resolved the way
 * Windows does: the first PATH folder that has the name with a PATHEXT extension decides.
 */
function windowsBatch(command, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || typeof command !== 'string' || !command) return false;
  if (/\.(cmd|bat)$/i.test(command)) return true;
  if (path.extname(command) || path.isAbsolute(command) || command.includes('/') || command.includes('\\')) return false;
  const extensions = (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean);
  for (const folder of String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) {
    // Windows file names ignore case; checking both spellings keeps this right on a case-sensitive disk too.
    const found = extensions.find((ext) => fs.existsSync(path.join(folder, `${command}${ext}`))
      || fs.existsSync(path.join(folder, `${command}${ext.toLowerCase()}`)));
    if (found) return /^\.(cmd|bat)$/i.test(found);
  }
  return false;
}

/**
 * One argument for cmd.exe, quoted only when it has to be. cmd expands `%NAME%` even inside quotes and has no reliable
 * way to carry a `"`, so an argument with either (or a line break) is refused instead of being passed on half-escaped.
 * The text is the person's own MCP client entry (doctor only), so refusing is cheap and safe.
 */
function cmdArg(value) {
  const text = String(value);
  if (/["%\r\n\0]/.test(text)) {
    throw Object.assign(new Error('an argument has a character cmd.exe cannot pass safely'), { code: 'UNSAFE_CMD_ARG' });
  }
  return /[\s&|<>^()!]/.test(text) ? `"${text}"` : text;
}

/** The MCP revision this handshake asks for; the server negotiates down if it knows an older one. */
const MCP_PROTOCOL_VERSION = '2025-06-18';
/** The whole live check, from spawn to answer: two seconds (E1). */
const MCP_INITIALIZE_TIMEOUT_MS = 2000;
const HANDSHAKE_ID = 1;

/**
 * One MCP `initialize` over stdio, and one line back (E1). The child is
 * stopped whatever the answer, so a doctor run leaves no server behind. Never
 * prints the environment or the pairing secret: only a short reason.
 */
function mcpHandshake({ command, args = [], timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, spawnProcess = spawn, batch = false } = {}) {
  return new Promise((resolve) => {
    let child = null;
    let buffer = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.stdin?.end(); } catch { /* already closed */ }
      // cmd.exe's own children (npx's node) outlive a kill of cmd.exe: end the whole tree.
      if (batch && child?.pid) {
        try { spawnSync(systemExecutable('taskkill'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* gone */ }
      }
      try { child?.kill(); } catch { /* already gone */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: `no answer in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
    try {
      child = batch
        ? spawnProcess(cmdExecutable(), ['/d', '/v:off', '/s', '/c', `"${[command, ...args].map(cmdArg).join(' ')}"`],
          { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, windowsVerbatimArguments: true })
        : spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (error) {
      finish({ ok: false, reason: error?.code === 'UNSAFE_CMD_ARG'
        ? 'the command line has a % or a quote that cmd.exe cannot pass safely, so it was not started'
        : 'the command could not be started' });
      return;
    }
    child.on('error', () => finish({ ok: false, reason: 'the command could not be started' }));
    // 'close' rather than 'exit': every line the server wrote has been read by then.
    child.on('close', (code) => finish({ ok: false, reason: `the server stopped (${code ?? 'no exit code'}) before it answered` }));
    child.stdout?.on('data', (chunk) => {
      buffer += String(chunk);
      for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message = null;
        try { message = JSON.parse(line); } catch { continue; } // a log line on stdout: keep reading
        if (message?.id !== HANDSHAKE_ID) continue;
        if (message.error) finish({ ok: false, reason: `initialize refused (${message.error.code ?? 'no code'})` });
        else finish({ ok: true });
        return;
      }
    });
    child.stdin?.on('error', () => finish({ ok: false, reason: 'the server closed its input' }));
    try {
      const request = {
        jsonrpc: '2.0',
        id: HANDSHAKE_ID,
        method: 'initialize',
        params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'browserzap-doctor', version: PACKAGE_VERSION } },
      };
      child.stdin.write(`${JSON.stringify(request)}\n`);
    } catch {
      finish({ ok: false, reason: 'the server closed its input' });
    }
  });
}

/**
 * Everything one MCP client's registration is checked for: the file parses, the
 * `browserzap` entry is there, its command is on disk, and a live `initialize`
 * is answered.
 */
async function checkMcpClient(client, { platform = process.platform, spawnProcess = spawn, timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, env = process.env } = {}) {
  const entry = mcpClientEntry(client);
  const check = {
    id: client.id,
    label: client.label,
    file: client.file,
    parses: entry.parses,
    entry: entry.ok,
    // `configured` is false when BrowserZap is simply not set up in this client
    // yet (no config file, or no browserzap entry in it). That is not a broken
    // setup — `doctor` reports it as information, not as a failed check — while
    // an entry that is present but unusable still fails (E1).
    configured: entry.ok,
    commandExists: false,
    handshake: false,
    pass: false,
  };
  // Nothing to check when BrowserZap was never added here (E1): either there is
  // no config file, or it has no `browserzap` entry. A file that does not
  // parse, or an entry that is present but unusable, is still a failure below.
  if (!entry.ok && entry.unconfigured) {
    return { ...check, pass: true, detail: 'BrowserZap is not configured in this client yet', nextAction: 'Run: browserzap setup to add BrowserZap to this client' };
  }
  if (!entry.ok) return { ...check, detail: entry.detail, nextAction: 'Run: browserzap setup' };
  if (!commandOnDisk(entry.command, { env, platform })) {
    return {
      ...check,
      detail: `the entry runs ${entry.command}, which is not on this computer`,
      nextAction: 'Node or BrowserZap moved (a Node version switch with fnm, Volta or nvm, or a reinstall). Run: browserzap setup',
    };
  }
  check.commandExists = true;
  // A project's .mcp.json came with the folder (a cloned repository), not from this person: never run its command.
  if (client.id === 'project') {
    return { ...check, pass: true, detail: 'entry present; a project file is not started by doctor (it came with the folder)' };
  }
  const batch = windowsBatch(entry.command, { env, platform });
  // An npx entry resolves (and may fetch) its package before it can answer: give it longer than a node path.
  const answer = await mcpHandshake({
    command: entry.command, args: entry.args, spawnProcess, batch,
    timeoutMs: batch ? Math.max(timeoutMs, 10000) : timeoutMs,
  });
  if (answer.ok) return { ...check, handshake: true, pass: true, detail: 'entry present, initialize answered' };
  return {
    ...check,
    detail: `the entry runs, but initialize went unanswered: ${answer.reason}`,
    nextAction: 'Start the client once and run browserzap doctor again; if it still fails, run: browserzap setup',
  };
}

/**
 * Every client setup knows about that is on this computer, checked the way
 * that client reads it (E1). A file that cannot be parsed is reported, never
 * written to.
 */
async function checkMcpClients({ home = os.homedir(), platform = process.platform, cwd = process.cwd(), spawnProcess = spawn, timeoutMs = MCP_INITIALIZE_TIMEOUT_MS, env = process.env } = {}) {
  const checks = [];
  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    checks.push(await checkMcpClient(client, { platform, spawnProcess, timeoutMs, env }));
  }
  return checks;
}

module.exports = {
  commandOnDisk,
  windowsBatch,
  cmdArg,
  mcpHandshake,
  checkMcpClient,
  checkMcpClients,
};
