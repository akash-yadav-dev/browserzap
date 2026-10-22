# ADR-002 — Transports: MCP stdio client leg, authenticated loopback extension leg

**Status:** Accepted (loopback + authentication is **mandatory**, not a preference)
**Date:** 2026-10-16
**Evidence:** `bridge-server/server.js`, `bridge-server/mcp-server.js` @ `4e6c262`; plan rules 6 and 9

---

## Context

The system has exactly two communication legs, and they have very different threat models:

1. **MCP client → BrowserZap server.** The client is a trusted local caller (Claude Code, Codex CLI,
   Cursor). Upstream already speaks **stdio** here.
2. **BrowserZap server → browser extension.** Upstream runs a **WebSocket server on port 9334** and the
   extension connects to it as a client. This leg is the only network listener in the system, and
   upstream gets it wrong:

```js
// upstream bridge-server/server.js — verbatim
const wss = new WebSocketServer({ port: PORT });   // no `host` → binds 0.0.0.0
```

There is **no authentication anywhere** on that socket. Any process that can reach port 9334 — on
this machine or on the same LAN — can send `{"type":"session_start"}` and is immediately treated as
a legitimate agent. From there the action allowlist includes `execute_js`, `click`, `type` and
`screenshot` against whatever tab the user has open. The extension itself needs no cooperation: it
is a *client* of the bridge and accepts what the bridge relays.

Upstream's own startup log prints `ws://localhost:9334`, and its `PRIVACY.md` states the bridge runs
on localhost with no external exposure — accurate about egress, **misleading about bind scope**.

## Decision

**Leg 1 — keep stdio.** No listener, no port, no auth surface. Never replace it with HTTP "for
convenience".

**Leg 2 — loopback-only, mutually authenticated WebSocket.**

| Control | Requirement |
|---|---|
| Bind | `host: '127.0.0.1'` explicitly. Never rely on a default. Assert it at startup and fail loudly if the resolved address is not loopback. |
| Authentication | A per-install secret (≥32 bytes, CSPRNG) stored at `%LOCALAPPDATA%\BrowserZap\bridge-secret` with owner-only permissions, read by both the server and the extension during a documented one-time pairing step. |
| First frame | Must be a handshake carrying the secret and the protocol version. Any other first frame → close with a policy code. No implicit identification, no "legacy auto-assign" path. |
| Peer check | On an accepted connection, verify the remote address is loopback. |
| Size caps | Hard maximum on inbound frame size and on buffered pending requests; overflow → reject, never queue without bound. |
| Rate limits | Bounded pending queue with a short TTL, and per-connection message rate limiting. |
| Versioning | The handshake negotiates a protocol version; a mismatch fails closed with an actionable message. |
| Shutdown | Close the listener and all sessions on exit; never leave an orphan listener. |

**Explicitly rejected:** the upstream behaviour of treating an unidentified first message as an
agent, and the upstream behaviour of letting a new extension connection silently evict the existing
one without an identity comparison.

## Consequences

**Positive:** the largest risk in the product (a network-reachable, unauthenticated browser-control
channel) is closed. The remaining listener is unreachable from outside the machine and requires a
secret that never leaves disk.

**Negative:** pairing adds one setup step. Justified: the alternative is a remote-controllable
browser. The step must be scripted, documented and idempotent so setup stays a single command.

**Migration cost:** the extension's `websocket-bridge.ts` and the bridge's identification branch
both change. This is the first commit after the fork, before any feature work.

## Revisit condition

Revisit only if a supported client requires a network transport for the *client* leg. Even then,
leg 2 stays loopback-only and authenticated — the extension leg must never become remotely
reachable, and a hosted-browser product is a different product.
