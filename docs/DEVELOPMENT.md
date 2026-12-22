# BrowserZap — development

This is the developer guide: building from source, the scripts, the security invariants, the repository layout and
the documents. The user guide (install from the Chrome Web Store plus npm, use, update) is the repository's
[`README.md`](../README.md), which is also the npm package page.

**Users install the extension from the Chrome Web Store; this guide is the developer path.** The npm package contains
no `extension/`: `npm run build` writes it for your checkout, the E2E harness and `npm run package:store`, and
`browserzap setup --dev` is what lets the native host accept the unpacked build (ADR-013).

---

## What it is

| Path | Behaviour | Cost |
|---|---|---|
| **Deterministic fast path** (default) | Clear actions — navigate, click a uniquely-named control, fill a labelled field — with no model call | free |
| **Saved workflows** (0.3.0) | Record a task once, replay it with new values; every step re-checked, confined to its site, stops at the first unverified step | free (Pro: history, bulk runs, reports) |
| **AI planner** (optional, not built — Phase 4) | Only for genuine ambiguity, unfamiliar flows, or safe recovery. It proposes; local policy authorises | metered |

Every action is resolved to **exactly one** element by role and accessible name. If two elements
match, nothing happens and the agent gets both candidates. After acting, BrowserZap reports what
actually changed — never "success" on a click alone. Submits, payments, deletions and posts wait for
you to press **Approve once** in the side panel; passwords and other sensitive fields are never
typed by the agent; CAPTCHA and MFA pages stop the agent until you hand control back.

When a step is yours, the page says so. The tab comes to the front, the field you need is focused and
ringed, and a **Your turn** prompt with a **Done** button appears — with the same words in the side
panel and in a Chrome notification. That happens when the agent tries to fill a password, a one-time
code or a card number (the prompt names the kind of field, never anything you type), and whenever the
agent asks for help with `task_pause`. Press **Done** — or **Hand back to AI** in the side panel — and
the agent carries on from what it can actually see. If you submit a login form, the prompt is drawn
again on the new page until you are done.

While an agent is working you can watch it, and stop it, in the tab itself. A small cursor stays parked
where the agent is acting — on a control, or as a blinking text caret at the end of the field it is
typing into — so you can always see where it is. It glides to a control before using it and labels the
step with the control's name ("click · Save", "type · Full name"); a field being filled is briefly
outlined. A thin border and a pill — *BrowserZap · agent working* — show that a session is acting, and
its **Stop** button hands the tab back to you at once, exactly like the side panel's control switch.
The label never shows what was typed, a sensitive field is named only by its verb, and the whole layer
is drawn in a closed shadow root: it never appears in a snapshot or a screenshot, never counts as a page
change, and no agent action can reach it.

The extension drives your real tab through Chrome's debugger API. Chrome shows its standard
"started debugging this browser" infobar the whole time control is active — that visibility is the
point, not a side effect.

## Who is responsible

BrowserZap does what the AI agent you chose asks, on your logged-in browser, and asks **you** before anything that
submits, sends, pays or deletes. The agent and its provider decide what to do; you decide whether consequential steps
happen; BrowserZap does exactly the approved step or stops and says why. Details:
[`docs/RESPONSIBILITY.md`](RESPONSIBILITY.md).

## What it will never do

- No CAPTCHA/MFA bypass, no stealth, no bot-detection evasion
- No arbitrary code execution tool (`execute_js` is removed from the upstream surface)
- No network-reachable or unauthenticated control endpoint — the bridge is loopback-only, authenticated, and verified unreachable from the LAN
- No logging of cookies, credentials, form values, auth headers or full page snapshots
- No promise of universal site support — canvas, shadow DOM and role-less widgets are documented limitations with human handoff

---

## Quick start (Windows)

**Prerequisites:** Windows 10/11 · Node.js ≥ 22 (tested on 24.14.1) · Chrome (tested on 155) ·
an MCP client (Claude Code, Codex CLI, Cursor, …)

```cmd
:: 1. Install
npm ci

:: 2. Verify your environment — this is the command to trust
npm run verify          :: lint + typecheck + tests
npm run build           :: produces extension/ (for your checkout, the E2E suite and package:store)
npm run build:e2e       :: produces extension-e2e/ (the test build; four long timers at 2–5 s)

:: 3. One-time setup: register the native messaging host. --dev also accepts this checkout's
::    unpacked build; without it the host accepts only the Chrome Web Store extension.
npx browserzap setup --dev
```

From a checkout without a global install, the same command is
`node bridge-server/index.js setup --dev`. Setup writes the host manifest under your own profile and
registers it for the current Chrome user (**no administrator rights**). It also detects Claude
Code, Codex CLI and Cursor and offers the BrowserZap MCP entry — it shows the exact change and
only writes after a `y`, or with `--yes`.

**4. Load the extension — developer path.** Users install the extension from the Chrome Web Store; from a checkout,
Chrome does not allow this step to be scripted:
1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select this repository's `extension` folder
   (after each `npm run build`, press the reload ↻ icon on the BrowserZap card)
4. Click the BrowserZap toolbar icon to open the side panel

Chrome starts the helper, the helper starts the bridge, and the side panel connects by itself.
There is no token to print or paste.

**5. Connect your agent.** `npm run config` prints the exact snippet for your paths — it never
edits client configuration itself. For Claude Code it is one command:

```cmd
claude mcp add browserzap --scope user -- node "<repo>\bridge-server\index.js"
```

The MCP server starts the bridge if it is not running and authenticates with the on-disk secret, so
the client config never contains a token. Optional: set `BROWSERZAP_ALLOWED_ORIGINS` in the server's
`env` to restrict the agent to listed sites.

**Chrome closed? Your first browser call opens it.** BrowserZap starts your own Chrome — default profile,
no automation flags, no temporary profile — waits up to 20 s for the extension, then runs the call. Local
tools (`workflow_list`, …) never open Chrome, and `browser_status` shows `evidence.autoLaunch`. Opt out with
`BROWSERZAP_AUTO_LAUNCH=0`; details in [`docs/AUTO_LAUNCH.md`](AUTO_LAUNCH.md).

**6. Check everything:**

```cmd
npx browserzap doctor   :: host, registry, extension id, bridge
npm run health
```

Expected output:

```
  PASS  Node.js >= 22                          found v24.14.1
  PASS  Pairing secret exists                  C:\Users\...\BrowserZap\bridge-secret (contents never printed)
  PASS  Extension built                        BrowserZap v0.2.0
  PASS  Bridge listening on loopback           127.0.0.1:9334 accepts connections
  PASS  Authenticated handshake accepted       authenticated session accepted
  PASS  Browser extension attached             BrowserZap extension v0.2.0 answered through the bridge
  PASS  Bridge NOT reachable from the network  refused on 10.0.0.5 — loopback-only confirmed
```

Then follow the 10-minute manual check in [`docs/TESTING.md`](TESTING.md).

**If the side panel still asks for a token** (an unsupported Chromium, a machine where the host
cannot be registered, or a store build with a different id), the fallback is unchanged:

```cmd
node bridge-server/index.js --print-token
```

Paste the printed token under **Settings → Pairing token**. The token is never logged; the bridge
is still loopback-only and every connection is authenticated. Full diagnosis:
[`docs/TROUBLESHOOTING.md`](TROUBLESHOOTING.md).

### Fixture site (for testing without touching real websites)

```cmd
cd fixtures && node server.mjs
```

Serves 17 purpose-built pages on two origins (`127.0.0.1:8788` and `:8789`) covering ambiguity,
stale references, cross-origin redirects, submit timeouts, sensitive fields, a verification gate,
prompt injection, and deliberately unsupported controls.

### Upgrading and uninstalling

**Developer copy.** A store install needs none of this: Chrome updates the extension itself, and `npm i -g
browserzap@latest` plus `browserzap setup` updates the companion program.

```cmd
:: upgrade from a checkout
git pull && npm ci && npm run build
node bridge-server/index.js --extension   :: refresh the copy Chrome loads ("Updating extension: 0.7.0 → 0.7.1")
node bridge-server/index.js setup --dev   :: keeps the unpacked build accepted by the helper
npm run bridge:restart                    :: replace a bridge still running the code from before the update
:: then reload the BrowserZap card in chrome://extensions
```

An upgrade replaces code only. The config folder — pairing token, `workflows/`, `runs/`, `screenshots/`, `logs/`,
licence — is untouched, so nothing needs re-pairing. An install from before the rename keeps working too: the old
`Browsio` config folder is renamed to `BrowserZap` once, on first use.

```cmd
npx browserzap uninstall          :: remove the host registration + a developer's extension copy, keep your data
npx browserzap uninstall --purge  :: also remove the config folder (cannot be undone)
```

Both are non-interactive, print every path they removed, and refuse anything that is not one of BrowserZap's own
folders. The `--uninstall` flags on `bridge-server/index.js` are the same command. Chrome keeps a loaded
extension until you remove it in `chrome://extensions` — a store install is removed there. Full procedure, including
how to roll back to a previous release: [`docs/RELEASE.md`](RELEASE.md).

---

## Tools the agent gets

`browser_status` · `page_inspect` · `browser_navigate` · `element_click` · `field_fill` ·
`select_option` · `wait_for_state` · `screenshot_capture` · `browser_press_key` · `browser_scroll` ·
`task_pause` / `task_resume` · `browser_new_tab` / `browser_list_tabs` / `browser_switch_tab` ·
`browser_set_session_name` · `page_viewport` · `page_measure` · `page_check`. Every result uses one envelope (`ok`,
`state`, `summary`, `evidence`, `nextAction`, `error.code`). Full reference:
[`docs/TOOL_CONTRACT.md`](TOOL_CONTRACT.md).

**Without an agent (Phase 9):** the side panel lists your workflows, runs them with new values (approving
consequential steps in place), and can **record a task while you do it once**. See
[`docs/WORKFLOWS.md`](WORKFLOWS.md) §1a. Every call and step is in a value-free **session log**: `npm run logs`.

**Workflows:** `workflow_record` · `workflow_save` · `workflow_list` · `workflow_get` · `workflow_run` ·
`workflow_delete`, plus the Pro tools `workflow_history` and `workflow_reports`. Guide:
[`docs/WORKFLOWS.md`](WORKFLOWS.md).

---

## Adding a tool: the standing rule

The router in [`TOOL_CONTRACT.md`](TOOL_CONTRACT.md#6-wire-protocol-bridge--extension) is pointed at from
`initialize.instructions`, so every agent reads it. That means **the tool list is a user-facing cost, not an internal
detail**: it is re-sent on *every* request, and 55 tools already make it the largest fixed item in a session's context
(~53.6 kB ≈ 13.4k tokens). A new tool therefore ships with four things, and CI enforces all four:

1. **A family.** Add it to `TOOL_FAMILIES` in `bridge-server/tools.js`. `tests/tools-profiles.test.mjs` **fails** on a
   tool with no family, because it would silently vanish from every lean profile.
2. **Short prose.** A description is **one sentence of purpose plus one sentence of non-obvious behaviour**, and stays
   inside the family's budget: `tests/tools-budget.test.mjs` fails above its ceiling and prints the per-tool table so the
   offender is named. Do not restate what the schema already states (waits, defaults, limits) — the model reads both.
3. **A closed schema the validator implements.** `additionalProperties: false`, and only keywords `check()` reads. The
   same test fails if a schema uses a keyword the validator ignores, because it would validate as *unconstrained*. If
   you add a keyword, add it to `check()` **and** to the test's list, with a case proving it is enforced.
4. **A behaviour test.** `tests/tools-budget.test.mjs` pins that no name or required field moved; add an acceptance and a
   refusal case for the new tool where it fits, so a later shrink cannot quietly make it permissive.

**Shortening an existing tool.** Descriptions are shared, so a trim is measured: run
`node --test tests/tools-budget.test.mjs` and read the `[tools-budget]` line. Lower a ceiling only with the new
measurement beside it. **Never** shorten a sentence that carries an approval, `USER_ACTION_REQUIRED`, untrusted-data,
sensitive-field or `REBIND_REQUIRED` warning — those are behaviour, not prose.

**Two things that look like optimisations and are not:**

- **Do not rename a tool** to group it. A saved workflow stores each step's tool **by name** on disk
  (`bridge-server/workflow-schema.js`), so a rename silently invalidates every workflow a user already has. All 55 names
  together are ~0.9 kB, so a prefix would *cost* bytes anyway. Group by **profile**, not by name.
- **Do not use JSON `$ref`** to share a schema. Several hosts and model providers reject or garble a `$ref` property
  (docs/MCP_COMPATIBILITY.md, "Tool schemas"); perf wave 1 tried it and dropped it. `check()` resolves a local `$ref`
  safely, but the published list must stay inline. Use a shared const (`TARGET`, `EXPECT`, `targetCopy()`): about
  1 kB larger and accepted everywhere.

**Never splice `MCP_TOOLS`.** `tests/contract.test.mjs` pins its length against the docs and
`workflow-service.js` resolves saved steps through it; a profile filters a **copy** in the `tools/list` handler.

---

## Free and Pro

| Free plan | Pro (licence + `@browserzap/pro`) |
|---|---|
| Every browser tool and every safety control | Everything in Free |
| Record, save, run and delete up to 10 workflows | Unlimited workflows, version history and restore, bulk runs over up to 50 parameter sets, local run reports |

Safety is never paywalled, and a lapsed licence deletes nothing. Licences are signed tokens checked offline:
`node bridge-server/index.js --license <token>` · `--license-status` · `--license-remove`. Details, issuing,
keys and payments: [`docs/PRO.md`](PRO.md). Decision record: [ADR-006](ADR/ADR-006-free-pro-boundary.md).

---

## Scripts

| Script | Purpose |
|---|---|
| `npm run build` | webpack → sync `extension/` in place (Chrome never sees it missing) |
| `npm run verify` | lint + typecheck + tests (run this before every commit) |
| `npm run release:check` | version + protocol agreement, verify, build, package check — the release gate (`docs/RELEASE.md`) |
| `npm test` | 321 tests: bridge auth/bounds, secret, MCP stdio, tool contract, limits, action client, Chrome auto-launch (discovery, decisions, MCP-level), licences, workflows (retries, run history, pacing, step-group recovery, optional steps, failure screenshots), background runs and CSV parameter sets, the free/Pro gate, session log, screenshots, stale-bridge replacement, native messaging framing and setup, install/upgrade/uninstall, release-package contents, the clickable-region and site-error rules and the injected/streaming request filter |
| `npm run test:e2e` | 158 tests in seventeen files in real Chromium: 45 plan scenarios, 15 side-panel (library, teach, Run for many, layout/axe/keyboard/service-worker), 14 resolver wait kinds and replay rules, 13 stress, 11 session tabs, 9 duplicate-content, 9 slow-server, 7 clickable-target, 6 slow-site, 5 reliability, 5 workflow, 4 misc (console/network, file dialog, real-Chrome checker), 4 unattended, 4 upload, 3 Comment mode, 3 debugger detach and 1 many-tabs. Needs `npm run build:e2e`; the fast and real-timer lanes are in `docs/TESTING.md` |
| `npm run compare:duplicates` | look-alike targeting vs Playwright MCP + Chrome DevTools MCP; writes `artifacts/duplicates-<label>.json` |
| `npm run test:clients` | Claude Code / Codex CLI drive BrowserZap over MCP (spends a few model calls) |
| `npm run demo` | headed walkthrough; writes screenshots + `demo.json` to `artifacts/demo/` |
| `npm run benchmark` | head-to-head speed/safety comparison; writes `artifacts/benchmark.json` |
| `node scripts/demo-report.mjs` | builds the self-contained visual report + GIF in `artifacts/` |
| `npm run config` | print MCP client config snippets for this checkout (writes nothing) |
| `npm run lint` | syntax check + 8 enforced security invariants |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build:css` / `dev:css` | compile the side panel's Tailwind (v4) to `dist/chrome/sidepanel.css` (part of `npm run build`) |
| `npm run build:reports` | compile Tailwind for `docs/reports/src/*.html` and write self-contained reports to `docs/reports/` |
| `npm run logs` | the session log: what each session did, call by call (`-- 200`, `-- --json`, `-- --session <id>`) |
| `npm run check:chrome` | guided 9-point check in **your own Chrome** (reload the extension first) |
| `npm run bench:fingerprints` | which automation signals a page sees per tool (`BENCH_HEADED=1` for visible windows) |
| `npm run health` | 8-point check incl. "extension attached", a loopback-exposure guard and the plan/licence |
| `npm run audit` | `npm audit --audit-level=high` |
| `npm run license:scan` | fails on copyleft / restricted / unlicensed dependencies |
| `npm run bridge` | start the standalone bridge |
| `npx browserzap setup [--dev]` | one-time setup: native messaging host + registry key, and optionally the MCP entry in Claude Code / Codex CLI / Cursor (`--yes`, `--project`, `--no-clients`, `--no-registry`; `--yes` never writes a project `.mcp.json`, `--project` does). `--dev` also accepts this checkout's unpacked build; a plain `setup` goes back to store-only |
| `npx browserzap doctor` | check host manifest, allowed origin, launcher, HKCU value, extension id and bridge reachability; works on an npm install with no bundled extension |
| `npx browserzap uninstall [--purge]` | remove the host registration, a developer's extension copy, and (with `--purge`) the config folder |
| `npm run bridge -- --print-token` | fallback only: print the pairing token when native messaging is unavailable |
| `npm run bridge:restart` | replace a bridge left running from before an update (fixes "version mismatch") |
| `node bridge-server/index.js --extension` | **developer:** copy the built extension under your profile and print the path for *Load unpacked*; on an npm install it exits 1 with the store link |
| `node bridge-server/index.js --uninstall` | remove that copy (`--purge` also removes the config folder) |
| `node bridge-server/index.js --license-status` | plan, licence status and expiry (`--license <token>` activates, `--license-remove` removes) |
| `node pro/scripts/issue-license.mjs --id <id> --days 31` | seller side: issue a Pro licence (needs the private signing key; see docs/PRO.md §4) |

### Tracing where a call spends its time

`BROWSERZAP_TRACE=<absolute file path>`, set for the MCP server and the bridge, makes every process append one JSON line per
hop of a call (`exec.start`, `exec.send`, `bridge.in`, `bridge.to_ext`, `bridge.from_ext`, `bridge.to_agent`, `exec.result`:
epoch ms, pid, hop name, call id, the action name on `bridge.in`) and asks the extension to add `timings.receivedAt` (when
the service worker received the call) to the result. Unset, nothing is written and results are unchanged. It never records
parameters, page content or tokens. `tests/e2e/trace-hops.mjs` runs a set of scenarios and joins the hops (`TRACE_ONLY`,
`TRACE_OUT`; see its header). Use an absolute path: each process resolves a relative one against its own directory.

## Security invariants enforced by `npm run lint`

| Rule | Enforces |
|---|---|
| INV-1 | `execute_js` does not exist anywhere outside a comment |
| INV-2 | the bridge never binds a wildcard address |
| INV-3 | extension pages load no remote fonts, icons or styles |
| INV-4 | the extension reaches the bridge over `127.0.0.1`, not `localhost` |
| INV-5 | the pairing secret cannot reach a log statement |
| INV-6 | the manifest permission set cannot drift silently |
| INV-7 | the extension makes no network request of its own and contains no licence logic |
| INV-8 | the `pro/` package is never included in the core package |

---

## Repository layout

```
BrowserZap/
├── bridge-server/     bridge, MCP server, native messaging host, setup/doctor, tool schemas, workflows, entitlements (only runtime dep: ws)
├── src/               Chrome MV3 extension (TypeScript)
│   ├── engine/        page engine: snapshot, matching, refs, risk, and the person-facing overlays (cursor, indicator, hand-off) — isolated world
│   ├── actions/       action layer: policy, verification, evidence
│   ├── bridge/        authenticated loopback WebSocket + native messaging bootstrap
│   └── background/    sessions, approvals, pause/resume and hand-off, tab locks
├── pro/               @browserzap/pro (proprietary): workflow history, bulk runs, reports, licence issuer
├── scripts/           cross-platform build, health, lint, licence scan
├── tests/             unit/integration tests; tests/e2e real-browser suite
├── fixtures/          local fixture site for testing
├── docs/              audits, architecture, ADRs, threat model, phase reports
└── .upstream/         pinned upstream clone for audit + rebase reference (gitignored)
```

## Documents

| Document | Purpose |
|---|---|
| [`docs/archive/IMPLEMENTATION_PLAN.html`](archive/IMPLEMENTATION_PLAN.html) | Source-of-truth implementation plan |
| [`docs/archive/REPOSITORY_AUDIT.md`](archive/REPOSITORY_AUDIT.md) | What upstream actually is — 9 findings, verified from files |
| [`docs/archive/PHASE_0_REPORT.md`](archive/PHASE_0_REPORT.md) | Audit phase, raw command output |
| [`docs/archive/PHASE_1_REPORT.md`](archive/PHASE_1_REPORT.md) | Fork hardening, reproducible build |
| [`docs/STATUS.md`](STATUS.md) | **Current status**: what is done, what is pending, decisions needed (living document) |
| [`docs/archive/PHASE_2_7_REPORT.md`](archive/PHASE_2_7_REPORT.md) | Phases 2–7: contract, engine, policy, browser verification (historical) |
| [`docs/WORKFLOWS.md`](WORKFLOWS.md) | Record and replay workflows: tools, safety rules, file format |
| [`docs/PRO.md`](PRO.md) | Free vs Pro, licences, issuing, signing keys, payments, packaging |
| [`docs/TARGETING_COMPARISON.md`](TARGETING_COMPARISON.md) | Duplicate-heavy pages: BrowserZap vs Playwright MCP vs Chrome DevTools MCP, method and results |
| [`docs/MCP_COMPATIBILITY.md`](MCP_COMPATIBILITY.md) | Using BrowserZap from any MCP client: versions, annotations, config for 9 clients |
| [`docs/AUTO_LAUNCH.md`](AUTO_LAUNCH.md) | Your first browser call opens Chrome: behaviour, waits, errors, profile choice, opt-out |
| [`docs/RESPONSIBILITY.md`](RESPONSIBILITY.md) | Who is responsible for what; how destructive actions are handled |
| [`docs/design/RECORD_ONCE_REPLAY_MANY.md`](design/RECORD_ONCE_REPLAY_MANY.md) | Future: record a task once, replay it across many sites with no model calls |
| [`docs/DEVELOPMENT_WORKFLOW.md`](DEVELOPMENT_WORKFLOW.md) | Branch per feature/phase, PR, verification, merge |
| [`docs/RELEASE.md`](RELEASE.md) | Release gate (`npm run release:check`), version/protocol bump, upgrade, uninstall and rollback |
| [`docs/REAL_CHROME_TESTING.md`](REAL_CHROME_TESTING.md) | **Try it in your own Chrome**: build, load, pair, automatic check, side panel and agent walkthroughs |
| [`docs/SESSION_LOG.md`](SESSION_LOG.md) | What the session log records, where, how long; how to read it |
| [`docs/BENCHMARKS.md`](BENCHMARKS.md) | Reproducible benchmarks (speed, duplicates, automation fingerprints) and how to publish them |
| [`docs/NAMING.md`](NAMING.md) | Why the product is called BrowserZap (formerly Browsio), the checks behind it, launch to-dos |
| [`docs/TOOL_CONTRACT.md`](TOOL_CONTRACT.md) | Tools, envelope, error taxonomy, targets, policy |
| [`docs/TESTING.md`](TESTING.md) | How to test — automated layers and a manual checklist |
| [`artifacts/browserzap-demo-report.html`](../artifacts/browserzap-demo-report.html) | **Visual report**: headed walkthrough screenshots/GIF, benchmark charts, safety comparison |
| [`artifacts/README.md`](../artifacts/README.md) | Index of the machine-readable test artifacts — start here if you are an agent |
| [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Topology, trust boundaries, target resolution, error taxonomy |
| [`docs/SECURITY.md`](SECURITY.md) | Threat model |
| [`docs/TROUBLESHOOTING.md`](TROUBLESHOOTING.md) | Symptom → cause → fix |
| [`docs/SUPPORT_MATRIX.md`](SUPPORT_MATRIX.md) | What is tested, expected, and unsupported |
| [`docs/BASELINE_BENCHMARK.md`](BASELINE_BENCHMARK.md) | Benchmark protocol (upstream baseline not yet run — see report §8) |
| [`docs/ADR/`](ADR/) | Fork strategy, transports, target matching, AI provider, workflow persistence, free/Pro boundary, waiting, automatic pairing, native messaging host |
| [`PRIVACY.md`](../PRIVACY.md) | Privacy policy |
| [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) | Upstream MIT notice + dependency attribution |

## Licence

BrowserZap is **proprietary** (see [`LICENSE`](../LICENSE)): free to use on the Free plan, BrowserZap Pro with a
licence. It is not open source. It is derived from Open Browser Control (MIT), whose notice is kept in
[`LICENSE-UPSTREAM`](../LICENSE-UPSTREAM) and [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) as the MIT licence
requires. Decision: [ADR-006](ADR/ADR-006-free-pro-boundary.md) (revision 2026-10-23).

## Relationship to upstream

BrowserZap is a derivative of [Open Browser Control](https://github.com/smankoo/open-browser-control) by
Sumeet Singh Mankoo, pinned at commit `4e6c262` (tag `v0.2.0`), MIT licensed. The upstream copyright
notice is preserved in [`LICENSE-UPSTREAM`](../LICENSE-UPSTREAM) and
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md), and must ship with every distribution.

BrowserZap is an independent project and is not an official upstream release.

## Known limitations

See [`docs/SUPPORT_MATRIX.md`](SUPPORT_MATRIX.md) for the full list. The short version:
Windows only so far; Chrome only (Firefox support was removed); `chrome://` pages unsupported; canvas,
role-less custom widgets and cross-origin iframes need human handoff (open shadow roots work); one
browser install per bridge; one session per tab; risk classification is heuristic; verified in
Playwright's Chromium, **not yet in a branded Chrome profile**. Background-tab clicks are dispatched
inside the page at the resolved element (`clickVia: "dom"`) because Chrome does not deliver trusted
CDP input to a hidden tab; visible tabs use trusted input.
