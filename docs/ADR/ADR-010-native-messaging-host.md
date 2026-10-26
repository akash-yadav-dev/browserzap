# ADR-010 — Native messaging host: automatic pairing with no pasted token

**Status:** Accepted — implemented 2026-10-26
**Supersedes part of:** ADR-009 (the trust-on-first-use window is now a fallback, not the normal path)
**Depends on:** ADR-002 (loopback-only authenticated WebSocket stays the data channel), ADR-007 (bounded waits)
**Date:** 2026-10-26

---

## Context

ADR-009 removed the printed-and-pasted pairing token from the normal install by letting a
fresh extension pair itself. That left two problems:

1. **The first-run trust window.** Until one Chrome profile has paired, a local process running
   as the same user can claim the bridge by sending `pair: true`. The window is short and a
   same-user process could already read `bridge-secret`, but it is real (ADR-009 calls it
   **T-14**; in `docs/SECURITY.md` it is **T-18** — T-14 there is tab selection).
2. **Chrome cannot start the bridge.** The bridge only ran while an MCP client was running or
   the user kept a terminal open. An extension that wants to connect before any agent starts
   has nothing to connect to.

ADR-009 rejected native messaging for one reason: it needs an installer to register a host
manifest and a Windows registry key. There was no installer. There is one now: `browserzap setup`.

## Decision

### 1. One stable extension id

An RSA key pair is generated once. The **public** half is embedded as `key` in
`src/manifest.json`; the **private** half lives outside the repository at
`%USERPROFILE%\.browserzap-extension\key.pem` and is never committed, copied or printed.

Chrome derives the id from the public key:

```
id = SHA-256(SPKI DER public key)[0..16], each hex nibble 0-f → a-p
```

The result is **`gienkaoaimdjmcjdejjanmbkpfakmkno`**, recorded once in
`bridge-server/extension-id.js` and used for the host manifest's `allowed_origins`.
`extensionIdFromKey` derives it again from the manifest, so `browserzap doctor` and the tests
fail if the key ever changes without the constant (or vice versa).

**Store note:** a Chrome Web Store item keeps the id of the key in its first upload. The key in
the manifest must match the upload key, or the store build gets a different id and the native
host will refuse it. Keep the private key for the life of the product; losing it means a new
extension id, a new `allowed_origins` value and a setup re-run for every user.

### 2. A small, unprivileged helper: `com.browserzap.bridge`

`bridge-server/native-host.js` speaks Chrome's native messaging framing (4-byte
little-endian length + UTF-8 JSON). It writes **only framed replies to stdout**; every log line
goes to the existing bridge log file.

On a `hello` request it:

1. ensures a bridge is listening, using the same `ensureBridge` logic the MCP server uses
   (extracted to `bridge-server/ensure-bridge.js` — no behaviour change there), then
2. verifies the port with an authenticated `helloProbe` (a port held by some other process
   never yields credentials), then
3. replies `{ port, token, protocolVersion }` and exits.

A Windows `.cmd` launcher next to the manifest runs it with `process.execPath`, so the helper
uses the same Node the setup command ran under. Chrome starts one process per
`sendNativeMessage()`; a process also exits when stdin closes or after a bounded wait.

### 3. Registration by `browserzap setup`

`node bridge-server/index.js setup` (and the npm bin alias, `npx browserzap setup`):

- writes `<config dir>/native-host/com.browserzap.bridge.json` with `allowed_origins`
  `[chrome-extension://gienkaoaimdjmcjdejjanmbkpfakmkno/]` and a `path` to the launcher;
- registers that manifest under
  `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.browserzap.bridge` with `reg add`
  (**current user only — no administrator rights**);
- on macOS/Linux writes the manifest into the browser's user-level `NativeMessagingHosts/`
  directory instead (implemented, untested);
- detects Claude Code (`~/.claude.json`), Codex CLI (`~/.codex/config.toml`) and Cursor
  (`~/.cursor/mcp.json`) and shows the exact entry. It adds one **only** with `--yes` or an
  interactive `y` — never silently.

`browserzap doctor` re-checks host manifest, allowed origin, launcher, registry value, the
extension id derived from the manifest key, and whether an authenticated bridge answers.
`browserzap uninstall` removes the registry key, the host manifest and the launcher, as well as
the installed extension copy. It only touches the registry if BrowserZap wrote a manifest.

### 4. The extension asks, then connects immediately

`src/bridge/native-messaging.ts` wraps `chrome.runtime.sendNativeMessage` in a bounded promise
(15 s) and returns null for every failure. `websocket-bridge.ts` asks it **only while no token
is stored**, so a paired install never starts the helper:

- success → store the token under the existing `bridgeToken` key and the port under
  `bridgePort`, then open the WebSocket at once (no 2 s poll wait);
- failure → fall through to today's polling plus ADR-009 auto-pair, silently;
- unregistered host → Chrome fails in milliseconds; asking again is rate-limited to once per
  30 s so a registered-but-broken host is not spawned every poll;
- a stored token rejected with `4003` → ask the native host once for the current secret (it
  reads the same file), then give up as before.

The data channel is unchanged: loopback-only, authenticated `hello`, protocol 4, multi-profile
sessions. The helper relays no page data and holds no policy.

### 5. The pairing window is now a fallback

When the native host is registered, the extension holds the install token before its first
WebSocket connection, so `pairing.js` auto-pair is never exercised. The fallback remains for
installs where native messaging is unavailable (an unsupported Chromium, a locked-down
machine, a store build with a different id). `docs/SECURITY.md` records the remaining risk
honestly rather than claiming it is gone everywhere.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| An unauthenticated loopback HTTP endpoint that serves the secret | Open forever, not just at first run; any local page script could claim the bridge |
| Keep the pasted token as the main path | It is the single biggest setup failure and blocks a consumer-grade install |
| Embed the token in the extension | Every user would share one secret, and a store package is public |
| `connectNative` with a long-lived port | The helper would have to stay alive to answer; one `sendNativeMessage` per `hello` is simpler and exits immediately |
| Register a machine-wide `HKLM` key | Needs administrator rights and widens the blast radius for no benefit |
| Register Chrome Beta/Canary/Chromium too | Only Google Chrome is required. The code has one list of registry keys and one manifest-target list, so adding them later is a small, testable change; doing it now would write under browsers the user may not have |
| A signed MSI/installer | Real packaging work; the npm bin is enough for a local-first product, and `setup` is idempotent |

## Consequences

- **Setup is one command, once.** After it, the extension connects with no token and no first
  connection in which the door is open.
- **A stable id is a long-lived commitment.** The private key is now part of the product's
  identity. It stays outside the repository, is never printed, and must be backed up by the
  maintainer (the same handling as the licence-signing key in `docs/PRO.md`).
- **The `nativeMessaging` permission is added** to the manifest; INV-6 in `scripts/lint.mjs`
  is updated deliberately, and the rationale is in `docs/SECURITY.md`.
- **No new network surface.** The bridge is still the only listener; the helper makes no
  network call at all. INV-7 still forbids `fetch`/XHR/extra WebSockets in `src/`.
- **A helper that answers only this extension is not a new local trust level.** `allowed_origins`
  admits exactly one origin; the token still travels only to that origin. A same-user process
  can already read `bridge-secret`, so the marginal exposure is unchanged. What is removed is
  the first-run window.
- **The token still falls back to a paste.** If native messaging is unavailable, the side panel
  shows `npx browserzap setup` first and keeps the token field under Settings as the advanced
  fallback.
- **Multi-profile is unchanged.** Each Chrome profile asks the helper for the same install
  token and connects as its own profile (protocol 4); no profile evicts another.

## Revisit condition

Revisit if Chrome changes native messaging (framing, size limits, Windows registration), if a
store build cannot keep this id, or when a signed installer is added for macOS/Linux. The
extension id and the host protocol version are the two things a future change must not break
silently.
