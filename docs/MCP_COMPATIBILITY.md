# MCP compatibility — using BrowserZap from any MCP client

**Last checked:** 2026-11-17 · 0.9.1

BrowserZap is a standard **stdio MCP server**. Any client that can launch a local stdio server can use it. Print a
ready-made snippet for your client with `npm run config` (it writes nothing):

```cmd
npm run config                 :: all clients
npm run config -- cursor       :: one client: claude-code, codex, claude-desktop, cursor, vscode, gemini-cli, windsurf, cline, generic
```

## Protocol

| Item | BrowserZap |
|---|---|
| Transport | stdio, newline-delimited JSON-RPC 2.0 (no network listener on this leg) |
| MCP versions | `2025-06-18`, `2025-03-26`, `2024-11-05`. The client's version is echoed when supported, otherwise the newest is offered (lifecycle spec) |
| Capabilities | `tools` (static list). `resources/list`, `resources/templates/list`, `prompts/list` return empty lists and `logging/setLevel` is accepted, for clients that call them anyway |
| Cancellation | `notifications/cancelled` stops the in-flight browser action (or the whole workflow run); a cancelled request gets no response |
| Progress | When a `tools/call` carries `_meta.progressToken`, the server sends `notifications/progress` (increasing `progress`, a `message`): every 5 s while a browser call waits, and per step of `workflow_run`. Clients that time requests out (the TypeScript SDK defaults to 60 s, with `resetTimeoutOnProgress`) keep waiting while progress arrives. Calls that may wait long: waits up to 120 s, and `workflow_run` |
| Tool schemas | JSON Schema with `type`, `properties`, `required`, `enum`, `minimum`/`maximum`, `minItems`, `items`, `minProperties`, `additionalProperties: false`, `description` (the length caps are enforced by the server and left out of `tools/list`). No `$ref`, `$defs`, `oneOf`, `anyOf` or formats: every schema node, including each repeated element target, is written out inline with its own `type`, so strict schema subsets accept it. Perf wave 1 tried sharing repeated targets with `{ "$ref": "#/properties/<name>" }` and dropped it before release (fix round 3): a type-less `$ref` breaks Continue with the Gemini provider ("Invalid type property"), Moonshot Kimi ("references must start with #/$defs/"), Claude Code before 2.1.131 (sent the object as a string) and some Cursor calls, for about 1 kB saved |
| Tool metadata | Every tool has a `title` and `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can choose when to ask their user |
| Results | One text block with the JSON envelope (`ok`, `state`, `summary`, `evidence`, `nextAction`, `error`); `isError` equals `!ok`. Screenshots add an `image` block |
| Instructions | `initialize` returns short usage instructions for the agent. Not every client passes them to the model, so `browserzap setup` also offers the **agent guide** (a `browserzap` skill and a marked rule block in the global `AGENTS.md` / `GEMINI.md`, `bridge-server/agent-guide.js`): the routing rule "my Chrome → BrowserZap, never another browser unless named" then reaches the model on every turn |
| Client configs `setup` writes | Claude Code, Codex CLI (TOML), Cursor, Windsurf, Claude Desktop, Gemini CLI, Command Code (`~/.commandcode/mcp.json`, `mcpServers` with `transport: "stdio"`), OpenCode (`~/.config/opencode/opencode.json`, `mcp.browserzap = { type: "local", command: [node, server], enabled: true }`), a project `.mcp.json` |

## Verified

| Client / checker | How | Result |
|---|---|---|
| **MCP Inspector CLI** (official SDK client, 0.17.2) | `npx @modelcontextprotocol/inspector --cli node bridge-server/index.js --method tools/list` and `tools/call` | 24 tools accepted with annotations; success and validation-error results parsed (2026-10-22) |
| Claude Code | `npm run test:clients` (a real agent completes a task) | PASS, 24 tools (2026-10-22) |
| OpenAI Codex CLI | `npm run test:clients` | PASS, 24 tools (2026-10-22) |
| Contract tests | `tests/mcp-stdio.test.mjs`: negotiation, optional methods, annotations, cancellation | PASS |
| Cursor, Gemini CLI | By hand, by the owner | Work (confirmed 2026-12-26) |

The three counts of 24 tools are from the first release; there are 56 now, listed the same way. Claude Desktop, VS Code, Windsurf
and Cline use the same stdio launch and are expected to work; their config formats are in `npm run config`, but they have not been
driven end to end by this project yet.

## Notes for client authors and power users

- **54 tools (0.9.1; 56 since 0.9.3) cost about 20 k tokens** in every request's tool list (measured 2026-11-17: the 54 tool schemas and
  descriptions are ~80 KB of JSON). A leaner profile is planned (design/RECORD_ONCE_REPLAY_MANY.md §6); until then a
  client with a small context budget should expect that overhead.
- Every page action is bounded. A call's own waits can be up to 120 s (`timeoutMs`); the MCP server waits for each
  call as long as those waits add up to, plus 15 s, and never less than 45 s (`bridge-server/limits.js`
  `callDeadlineMs`). `workflow_run` may use 10 minutes of active time. **Send a `progressToken`** if your client
  times requests out (often 60 s): BrowserZap then reports progress every 5 s and per workflow step. Calls with the
  default timeouts finish well inside 60 s.
- `BROWSERZAP_ALLOWED_ORIGINS` (comma-separated) in the server's environment restricts every page action to those origins.

## Your first call opens Chrome

If Chrome is not running when the agent makes its first browser call, BrowserZap opens the user's own Chrome
(default profile, no automation flags, no temporary profile), waits up to 20 s for the extension to connect,
then runs the call. The wait reports `notifications/progress` when the client sent a `progressToken`; a client
that times requests out therefore keeps waiting. Local tools (`workflow_list`, `browser_list_profiles`, …) and
`browser_status` never open Chrome; `browser_status` reports `evidence.autoLaunch`. If Chrome is already running
but the extension is not connected, the call stops after 3 s with `EXTENSION_NOT_CONNECTED` (and a `nextAction`
for the user). `BROWSERZAP_AUTO_LAUNCH=0` turns launching off, `BROWSERZAP_PROFILE` chooses the Chrome profile
directory, and `BROWSERZAP_CHROME_LAUNCH_WAIT_MS` changes the wait. Details: [AUTO_LAUNCH.md](AUTO_LAUNCH.md).
