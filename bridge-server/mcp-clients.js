'use strict';
/**
 * The MCP clients setup knows about (Claude Code, Codex CLI, Cursor, Windsurf,
 * Claude Desktop, Gemini CLI, Command Code, OpenCode and a project `.mcp.json`):
 * the file each one reads, whether it is on this computer, the `browserzap`
 * entry in it, and the plan and the write that add one.
 *
 * Nothing here changes a file until `applyMcpPlan` is called with a plan the
 * person approved; a config that cannot be parsed is reported and never written.
 * Other servers' entries are read for their name and command only (C4).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomic } = require('./setup-write');

const MCP_ENTRY = path.join(__dirname, 'index.js');

// ─── MCP client configuration ────────────────────────────────────────────────

function readJson(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A client config that exists but cannot be parsed must never be overwritten. */
function jsonUsable(file) {
  if (!fs.existsSync(file)) return true;
  const config = readJson(file);
  return Boolean(config) && typeof config === 'object';
}

function tomlPath(value) {
  return value.split(path.sep).join('/');
}

function codexBlock({ nodePath, serverPath }) {
  return `[mcp_servers.browserzap]\ncommand = "${tomlPath(nodePath)}"\nargs = ["${tomlPath(serverPath)}"]\n`;
}

/** `%APPDATA%` on Windows, Application Support on macOS, the XDG folder elsewhere. */
function appSupportDir({ home = os.homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') return path.join(home, 'AppData', 'Roaming');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  return path.join(home, '.config');
}

/** Folders that make the folder `setup` runs in a project, for a project-scope `.mcp.json`. */
const PROJECT_MARKERS = ['.git', 'package.json'];

/** Every `[mcp_servers.<name>]` table in a Codex CLI config, by name (no TOML parser, no new dependency). */
function tomlServers(text) {
  const servers = {};
  let name = null;
  let block = [];
  const flush = () => {
    if (name === null) return;
    const body = block.join('\n');
    const command = /^\s*command\s*=\s*"([^"]*)"/m.exec(body)?.[1] ?? null;
    const argsText = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(body)?.[1] ?? '';
    servers[name] = { command, args: [...argsText.matchAll(/"([^"]*)"/g)].map((match) => match[1]) };
  };
  for (const line of String(text).split(/\r?\n/)) {
    // Quoted names and a trailing comment count: missing one would append a second table and break Codex.
    const header = /^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      flush();
      name = header[1] ?? header[2] ?? header[3];
      block = [];
      continue;
    }
    if (/^\s*\[/.test(line)) {
      flush();
      name = null;
      block = [];
      continue;
    }
    if (name !== null) block.push(line);
  }
  flush();
  return servers;
}

/**
 * OpenCode reads `opencode.json` or `opencode.jsonc`. Edit the one in use rather than adding a second file; a
 * .jsonc with comments does not parse, so it is reported and left unchanged like any unreadable config.
 */
function openCodeConfig(home) {
  const dir = path.join(home, '.config', 'opencode');
  const json = path.join(dir, 'opencode.json');
  const jsonc = path.join(dir, 'opencode.jsonc');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
}

/**
 * Every MCP client setup knows about, and the file each one reads.
 *
 * `folder` is the client's own folder: it is there once the client has run,
 * even before it has a config file, so setup can offer to create one. A client
 * whose file cannot be parsed is never written to (it is reported instead).
 */
function mcpClientFiles({ home = os.homedir(), platform = process.platform, cwd = process.cwd() } = {}) {
  const windsurf = path.join(home, '.codeium', 'windsurf', 'mcp_config.json');
  const claudeDesktop = path.join(appSupportDir({ home, platform }), 'Claude', 'claude_desktop_config.json');
  return [
    { id: 'claude-code', label: 'Claude Code', file: path.join(home, '.claude.json'), kind: 'json', folder: path.join(home, '.claude') },
    { id: 'codex', label: 'Codex CLI', file: path.join(home, '.codex', 'config.toml'), kind: 'toml', folder: path.join(home, '.codex') },
    { id: 'cursor', label: 'Cursor', file: path.join(home, '.cursor', 'mcp.json'), kind: 'json', folder: path.join(home, '.cursor') },
    { id: 'windsurf', label: 'Windsurf', file: windsurf, kind: 'json', folder: path.dirname(windsurf) },
    { id: 'claude-desktop', label: 'Claude Desktop', file: claudeDesktop, kind: 'json', folder: path.dirname(claudeDesktop) },
    { id: 'gemini-cli', label: 'Gemini CLI', file: path.join(home, '.gemini', 'settings.json'), kind: 'json', folder: path.join(home, '.gemini') },
    // 0.9.1: both were set up by hand before, and agents in them fell back to Playwright. Command Code reads
    // `mcpServers` with an explicit stdio transport; OpenCode has its own shape (`mcp`, a command array).
    { id: 'command-code', label: 'Command Code', file: path.join(home, '.commandcode', 'mcp.json'), kind: 'json', folder: path.join(home, '.commandcode'), extra: { transport: 'stdio', enabled: true } },
    { id: 'opencode', label: 'OpenCode', file: openCodeConfig(home), kind: 'opencode', folder: path.join(home, '.config', 'opencode') },
    // Project scope: the `.mcp.json` of the folder `setup` was run in. Only
    // offered where there is a project to hold one, and never in BrowserZap's
    // own checkout — that one has `npm run config` to print a snippet.
    { id: 'project', label: 'Project .mcp.json', file: path.join(cwd, '.mcp.json'), kind: 'json', markers: PROJECT_MARKERS },
  ];
}

/** Whether a client is on this computer at all: its file, its folder, or a project marker. */
function clientDetected(client, { cwd = process.cwd() } = {}) {
  if (fs.existsSync(client.file)) return true;
  if (client.folder && fs.existsSync(client.folder)) return true;
  if (!client.markers) return false;
  if (path.resolve(cwd) === path.resolve(path.join(__dirname, '..'))) return false;
  return client.markers.some((marker) => fs.existsSync(path.join(cwd, marker)));
}

/**
 * The `browserzap` entry in one client's config, or why there is none:
 * `present` is the file, `parses` its shape. Reads only — an unparsable file is
 * reported and never rewritten.
 */
function mcpClientEntry(client) {
  if (!fs.existsSync(client.file)) return { ok: false, present: false, parses: true, unconfigured: true, detail: 'no config file yet' };
  if (client.kind === 'toml') {
    let text = '';
    try { text = fs.readFileSync(client.file, 'utf8'); } catch { return { ok: false, present: true, parses: false, detail: 'the file cannot be read' }; }
    const entry = tomlServers(text).browserzap;
    if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
    if (!entry.command) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
    return { ok: true, present: true, parses: true, command: entry.command, args: entry.args };
  }
  const config = readJson(client.file);
  if (!config || typeof config !== 'object') return { ok: false, present: true, parses: false, detail: 'not valid JSON — left unchanged' };
  if (client.kind === 'opencode') {
    const entry = config.mcp?.browserzap;
    if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
    const argv = Array.isArray(entry.command) ? entry.command.map(String) : [];
    if (!argv[0]) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
    return { ok: true, present: true, parses: true, command: argv[0], args: argv.slice(1) };
  }
  const entry = config.mcpServers?.browserzap;
  if (!entry) return { ok: false, present: true, parses: true, unconfigured: true, detail: 'no browserzap entry' };
  if (typeof entry.command !== 'string' || !entry.command) return { ok: false, present: true, parses: true, detail: 'the browserzap entry has no command' };
  return { ok: true, present: true, parses: true, command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [] };
}

/** Servers that drive a browser of their own: named, never touched (C4). */
const OTHER_BROWSER_MCP = /playwright|chrome-devtools|browser-use|puppeteer|stagehand/i;

/** Every server one client has configured, by name: `mcpServers` in JSON, `[mcp_servers.*]` in TOML. */
function clientServers(client) {
  if (client.kind === 'toml') {
    let text = '';
    try { text = fs.readFileSync(client.file, 'utf8'); } catch { return {}; }
    return tomlServers(text);
  }
  const config = readJson(client.file);
  if (client.kind === 'opencode') {
    // OpenCode: `mcp.<name>.command` is an array; shown here in the shape the other clients use.
    const out = {};
    for (const [name, entry] of Object.entries(config?.mcp && typeof config.mcp === 'object' ? config.mcp : {})) {
      const argv = Array.isArray(entry?.command) ? entry.command.map(String) : [];
      out[name] = { command: argv[0] ?? '', args: argv.slice(1) };
    }
    return out;
  }
  const servers = config?.mcpServers;
  return servers && typeof servers === 'object' ? servers : {};
}

/**
 * The name of another browser MCP server a detected client already has, or
 * null. Detection only: nothing of another server's entry is changed, and it
 * is never read for more than its name and command (C4).
 */
function otherBrowserServer({ home = os.homedir(), platform = process.platform, cwd = process.cwd() } = {}) {
  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    for (const [name, server] of Object.entries(clientServers(client))) {
      if (name === 'browserzap') continue;
      const command = typeof server?.command === 'string' ? server.command : '';
      const args = Array.isArray(server?.args) ? server.args.join(' ') : '';
      if (OTHER_BROWSER_MCP.test(name) || OTHER_BROWSER_MCP.test(command) || OTHER_BROWSER_MCP.test(args)) return name;
    }
  }
  return null;
}

/**
 * What `setup` would change in each installed MCP client. `before`/`after` are
 * the exact snippets printed for confirmation; `file` is only written when the
 * person says yes.
 */
/** The `browserzap` entry as one client expects it. */
function clientEntryShape(client, { nodePath, serverPath }) {
  if (client.kind === 'opencode') return { type: 'local', command: [nodePath, serverPath], enabled: true };
  return { ...(client.extra ?? {}), command: nodePath, args: [serverPath] };
}

function planMcpClients({ home = os.homedir(), platform = process.platform, cwd = process.cwd(), nodePath = process.execPath, serverPath = MCP_ENTRY } = {}) {
  const plans = [];

  for (const client of mcpClientFiles({ home, platform, cwd })) {
    if (!clientDetected(client, { cwd })) continue;
    const plan = {
      id: client.id,
      label: client.label,
      file: client.file,
      kind: client.kind,
      action: 'create',
      snippet: client.kind === 'toml'
        ? codexBlock({ nodePath, serverPath }).trimEnd()
        : JSON.stringify({ browserzap: clientEntryShape(client, { nodePath, serverPath }) }, null, 2),
      ...(client.extra ? { extra: client.extra } : {}),
    };
    if (client.kind === 'toml') {
      let content = '';
      try { content = fs.readFileSync(client.file, 'utf8'); } catch { /* new file */ }
      const configured = Boolean(tomlServers(content).browserzap);
      plans.push({
        ...plan,
        action: configured ? 'skip' : (content ? 'update' : 'create'),
        ...(configured ? { note: 'already configured' } : {}),
      });
      continue;
    }
    const config = readJson(client.file);
    const existing = client.kind === 'opencode' ? config?.mcp?.browserzap : config?.mcpServers?.browserzap;
    plans.push({
      ...plan,
      action: !jsonUsable(client.file) ? 'invalid' : existing ? 'skip' : (config ? 'update' : 'create'),
      ...(existing ? { note: 'already configured' } : {}),
    });
  }

  return plans;
}

function applyMcpPlan(plan, { nodePath = process.execPath, serverPath = MCP_ENTRY } = {}) {
  if (plan.action === 'skip') return { changed: false, file: plan.file };
  if (plan.action === 'invalid') return { changed: false, file: plan.file, error: 'not valid JSON; left unchanged' };
  if (plan.kind === 'toml') {
    fs.mkdirSync(path.dirname(plan.file), { recursive: true });
    let content = '';
    try { content = fs.readFileSync(plan.file, 'utf8'); } catch { /* new file */ }
    const spacer = content && !content.endsWith('\n') ? '\n\n' : (content ? '\n' : '');
    writeFileAtomic(plan.file, `${content}${spacer}${codexBlock({ nodePath, serverPath })}`);
    return { changed: true, file: plan.file };
  }
  const config = readJson(plan.file) ?? {};
  const entry = clientEntryShape({ kind: plan.kind, extra: plan.extra }, { nodePath, serverPath });
  if (plan.kind === 'opencode') {
    if (!config.$schema) config.$schema = 'https://opencode.ai/config.json';
    config.mcp = config.mcp && typeof config.mcp === 'object' ? config.mcp : {};
    config.mcp.browserzap = entry;
  } else {
    config.mcpServers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};
    config.mcpServers.browserzap = entry;
  }
  writeFileAtomic(plan.file, `${JSON.stringify(config, null, 2)}\n`);
  return { changed: true, file: plan.file };
}

module.exports = {
  MCP_ENTRY,
  mcpClientFiles,
  clientDetected,
  mcpClientEntry,
  planMcpClients,
  applyMcpPlan,
  tomlServers,
  otherBrowserServer,
};
