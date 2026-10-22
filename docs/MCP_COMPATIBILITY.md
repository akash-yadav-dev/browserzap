# MCP compatibility — using BrowserZap from any MCP client

**Last checked:** 2026-10-22 · 0.3.0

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
| Tool schemas | JSON Schema with `type`, `properties`, `required`, `enum`, `minimum`/`maximum`, `minLength`/`maxLength`, `maxItems`, `minProperties`, `additionalProperties: false`. No `$ref`, `oneOf`, `anyOf` or formats, so they are accepted by strict schema subsets |
| Tool metadata | Every tool has a `title` and `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can choose when to ask their user |
| Results | One text block with the JSON envelope (`ok`, `state`, `summary`, `evidence`, `nextAction`, `error`); `isError` equals `!ok`. Screenshots add an `image` block |
| Instructions | `initialize` returns short usage instructions for the agent |

## Verified

| Client / checker | How | Result |
|---|---|---|
| **MCP Inspector CLI** (official SDK client, 0.17.2) | `npx @modelcontextprotocol/inspector --cli node bridge-server/index.js --method tools/list` and `tools/call` | 24 tools accepted with annotations; success and validation-error results parsed (2026-10-22) |
| Claude Code | `npm run test:clients` (a real agent completes a task) | PASS, 24 tools (2026-10-22) |
| OpenAI Codex CLI | `npm run test:clients` | PASS, 24 tools (2026-10-22) |
| Contract tests | `tests/mcp-stdio.test.mjs`: negotiation, optional methods, annotations, cancellation | PASS |

Claude Desktop, Cursor, VS Code, Gemini CLI, Windsurf and Cline use the same stdio launch and are expected to work;
their config formats are in `npm run config`, but they have not been driven end to end by this project yet.

## Notes for client authors and power users

- 24 tools cost about 6.5 k tokens in every request's tool list. A leaner profile is planned
  (design/RECORD_ONCE_REPLAY_MANY.md §6).
- Every page action is bounded (≤ 45 s per call at the MCP layer; waits ≤ 20 s). A client tool timeout of 60 s is
  enough. `workflow_run` can take up to 120 s per run (300 s for Pro bulk runs) and reports progress in its result.
- `BROWSERZAP_ALLOWED_ORIGINS` (comma-separated) in the server's environment restricts every page action to those origins.
