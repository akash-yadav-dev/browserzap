# Browsio

A local-first bridge that lets an AI agent act on **the browser tab you are already using** — same
Chrome profile, same session, same logins. No cookie copying, no re-authentication, no cloud browser.

> **Status: Phase 1 complete (fork hardened, build reproducible, 30 tests passing).**
> **The extension has not yet been loaded in a browser and no end-to-end browser test has run.**
> Nothing is released. See [`docs/PHASE_1_REPORT.md`](docs/PHASE_1_REPORT.md) for exactly what was
> and was not verified.

---

## What it is

| Path | Behaviour | Cost |
|---|---|---|
| **Deterministic fast path** (default) | Clear actions — navigate, click a uniquely-named control, fill a labelled field — with no model call | free |
| **AI planner** (optional, not built) | Only for genuine ambiguity, unfamiliar flows, or safe recovery. It proposes; local policy authorises | metered |

The extension drives your real tab through Chrome's debugger API. Chrome shows its standard
"started debugging this browser" infobar the whole time control is active — that visibility is the
point, not a side effect.

## What it will never do

- No CAPTCHA/MFA bypass, no stealth, no bot-detection evasion
- No arbitrary code execution tool (`execute_js` is removed from the upstream surface)
- No network-reachable or unauthenticated control endpoint — the bridge is loopback-only, authenticated, and verified unreachable from the LAN
- No logging of cookies, credentials, form values, auth headers or full page snapshots
- No promise of universal site support — canvas, shadow DOM and role-less widgets are documented limitations with human handoff

---

## Quick start (Windows)

**Prerequisites:** Windows 10/11 · Node.js ≥ 20 (tested on 24.14.1) · Chrome (tested on 155) ·
an MCP client (Claude Code, Codex CLI, Cursor, …)

```cmd
:: 1. Install
npm ci

:: 2. Verify your environment — this is the command to trust
npm run verify          :: lint + typecheck + tests
npm run build           :: produces extension/

:: 3. Print the pairing token (one-time, on first run)
npm run bridge -- --print-token
```

**4. Load the extension** — Chrome does not allow this to be scripted:
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `D:\tools\Browsio\extension`
4. Click the Browsio toolbar icon to open the side panel
5. Under **Settings → Pairing token**, paste the token from step 3

**5. Start the bridge and check it:**

```cmd
npm run bridge                      :: in its own terminal
npm run health                      :: in another
```

Expected output:

```
  PASS  Node.js >= 20                          found v24.14.1
  PASS  Pairing secret exists                  C:\Users\...\Browsio\bridge-secret (contents never printed)
  PASS  Extension built                        Browsio v0.1.0
  PASS  Bridge listening on loopback           127.0.0.1:9334 accepts connections
  PASS  Authenticated handshake accepted       authenticated session accepted
  PASS  Bridge NOT reachable from the network  refused on 10.0.0.5 — loopback-only confirmed
```

**6. Connect an MCP client.** stdio only — no URL, no port, no token needed on this leg:

```json
{
  "mcpServers": {
    "browsio": {
      "command": "node",
      "args": ["D:\\tools\\Browsio\\bridge-server\\index.js"]
    }
  }
}
```

The bridge authenticates to itself via the on-disk secret, so the client config never contains one.

> MCP client config was **not** modified automatically. Paths for each client are documented in
> [`docs/SUPPORT_MATRIX.md`](docs/SUPPORT_MATRIX.md); apply them yourself.

### Fixture site (for testing without touching real websites)

```cmd
cd fixtures && node server.mjs
```

Serves 17 purpose-built pages on two origins (`127.0.0.1:8788` and `:8789`) covering ambiguity,
stale references, cross-origin redirects, submit timeouts, sensitive fields, a verification gate,
prompt injection, and deliberately unsupported controls.

---

## Scripts

| Script | Purpose |
|---|---|
| `npm run build` | clean → webpack → package `extension/` |
| `npm run verify` | lint + typecheck + tests (run this before every commit) |
| `npm test` | 30 tests: bridge auth, bind scope, bounds, secret handling, MCP stdio |
| `npm run lint` | syntax check + 6 enforced security invariants |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run health` | 6-point environment check with a loopback-exposure regression guard |
| `npm run audit` | `npm audit --audit-level=high` |
| `npm run license:scan` | fails on copyleft / restricted / unlicensed dependencies |
| `npm run bridge` | start the standalone bridge |
| `npm run bridge -- --print-token` | print the pairing token |

## Security invariants enforced by `npm run lint`

| Rule | Enforces |
|---|---|
| INV-1 | `execute_js` does not exist anywhere outside a comment |
| INV-2 | the bridge never binds a wildcard address |
| INV-3 | extension pages load no remote fonts, icons or styles |
| INV-4 | the extension reaches the bridge over `127.0.0.1`, not `localhost` |
| INV-5 | the pairing secret cannot reach a log statement |
| INV-6 | the manifest permission set cannot drift silently |

---

## Repository layout

```
Browsio/
├── bridge-server/     Node bridge + MCP server (only runtime dep: ws)
├── src/               Chrome MV3 extension (TypeScript)
├── scripts/           cross-platform build, health, lint, licence scan
├── tests/             30 automated tests
├── fixtures/          local fixture site for testing
├── docs/              audits, architecture, ADRs, threat model, phase reports
└── .upstream/         pinned upstream clone for audit + rebase reference (gitignored)
```

## Documents

| Document | Purpose |
|---|---|
| [`docs/IMPLEMENTATION_PLAN.html`](docs/IMPLEMENTATION_PLAN.html) | Source-of-truth implementation plan |
| [`docs/REPOSITORY_AUDIT.md`](docs/REPOSITORY_AUDIT.md) | What upstream actually is — 9 findings, verified from files |
| [`docs/PHASE_0_REPORT.md`](docs/PHASE_0_REPORT.md) | Audit phase, raw command output |
| [`docs/PHASE_1_REPORT.md`](docs/PHASE_1_REPORT.md) | This phase — what changed, what was run, what passed |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Topology, trust boundaries, target resolution, error taxonomy |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model |
| [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) | Symptom → cause → fix |
| [`docs/SUPPORT_MATRIX.md`](docs/SUPPORT_MATRIX.md) | What is tested, expected, and unsupported |
| [`docs/BASELINE_BENCHMARK.md`](docs/BASELINE_BENCHMARK.md) | Benchmark protocol (not yet run — blocked on a browser) |
| [`docs/ADR/`](docs/ADR/) | Fork strategy, transports, target matching, AI provider |
| [`PRIVACY.md`](PRIVACY.md) | Privacy policy |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Upstream MIT notice + dependency attribution |

## Relationship to upstream

Browsio is a derivative of [Open Browser Control](https://github.com/smankoo/open-browser-control) by
Sumeet Singh Mankoo, pinned at commit `4e6c262` (tag `v0.2.0`), MIT licensed. The upstream copyright
notice is preserved in [`LICENSE-UPSTREAM`](LICENSE-UPSTREAM) and
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), and must ship with every distribution.

Browsio is an independent project and is not an official upstream release.

## Known limitations

See [`docs/SUPPORT_MATRIX.md`](docs/SUPPORT_MATRIX.md) for the full list. The short version:
Windows only so far; Chrome only (Firefox support was removed); `chrome://` pages unsupported; canvas,
role-less custom widgets and shadow roots need human handoff; one browser install per bridge; no
simultaneous multi-client control of a single tab; and **no browser-level verification has happened yet**.
