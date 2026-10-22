#!/usr/bin/env node
/**
 * Print copy-ready MCP client configuration for this checkout.
 *
 * Prints only. It never writes to any client's configuration file — the plan
 * (§5 Phase 6) requires explicit user consent for that, and pasting a snippet
 * is that consent.
 *
 *   npm run config                 all clients
 *   npm run config -- claude-code  one client
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'bridge-server', 'index.js');
const node = process.execPath;

const server = { command: node, args: [entry] };
const json = (value) => JSON.stringify(value, null, 2);

const clients = {
  'claude-code': {
    title: 'Claude Code — verified end to end (npm run test:clients)',
    body: `claude mcp add browserzap --scope user -- "${node}" "${entry}"\n\n# then, inside Claude Code:  /mcp   (browserzap should show as connected)`,
  },
  codex: {
    title: 'OpenAI Codex CLI — verified end to end (npm run test:clients); add to ~/.codex/config.toml',
    body: `[mcp_servers.browserzap]
command = "${node.split(path.sep).join('/')}"
args = ["${entry.split(path.sep).join('/')}"]`,
  },
  'claude-desktop': {
    title: 'Claude Desktop (not yet verified by this project) — add to claude_desktop_config.json (Settings → Developer → Edit Config), then restart',
    body: json({ mcpServers: { browserzap: server } }),
  },
  cursor: {
    title: 'Cursor (not yet verified by this project) — add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project)',
    body: json({ mcpServers: { browserzap: server } }),
  },
  vscode: {
    title: 'VS Code / Copilot agent mode (not yet verified by this project) — add to .vscode/mcp.json',
    body: json({ servers: { browserzap: { type: 'stdio', ...server } } }),
  },
  'gemini-cli': {
    title: 'Gemini CLI (not yet verified by this project) — add to ~/.gemini/settings.json',
    body: json({ mcpServers: { browserzap: server } }),
  },
  windsurf: {
    title: 'Windsurf (not yet verified by this project) — add to ~/.codeium/windsurf/mcp_config.json',
    body: json({ mcpServers: { browserzap: server } }),
  },
  cline: {
    title: 'Cline (not yet verified by this project) — MCP Servers → Configure → cline_mcp_settings.json',
    body: json({ mcpServers: { browserzap: { ...server, disabled: false } } }),
  },
  generic: {
    title: 'Any other MCP client that launches stdio servers — these are the only two values it needs',
    body: `command: ${node}\nargs:    ${entry}\ntransport: stdio (MCP 2024-11-05, 2025-03-26 or 2025-06-18; negotiated)`,
  },
};

const only = process.argv[2];
const selected = only ? { [only]: clients[only] } : clients;
if (only && !clients[only]) {
  process.stderr.write(`Unknown client "${only}". Choose one of: ${Object.keys(clients).join(', ')}\n`);
  process.exit(2);
}

process.stdout.write('BrowserZap MCP configuration for this checkout\n');
process.stdout.write('Nothing has been written anywhere; copy the snippet for your client.\n');
process.stdout.write('Optional: add "env": { "BROWSERZAP_ALLOWED_ORIGINS": "https://example.com" } to restrict which sites the agent may act on.\n\n');
for (const [name, client] of Object.entries(selected)) {
  process.stdout.write(`── ${name}: ${client.title}\n${client.body}\n\n`);
}
process.stdout.write('Client config formats change; if a snippet is rejected, check that client\'s current MCP documentation.\n');
