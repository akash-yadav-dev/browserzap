# Road to 1.0.0 — locked scope

**Written:** 2026-10-29, after 0.5.0 shipped and the first Chrome Web Store submission went in. **Decided by the
owner the same day:** 1.0.0 is the first "go-to" release. Everything found in the reality check
(`artifacts/browserzap-reality-check.html`) and the demand research (`artifacts/browserzap-feature-research.html`)
is locked into the small, incremental releases below. Each release is shippable on its own and follows
docs/DEVELOPMENT_WORKFLOW.md (branch, tests, docs, PR, merge, tag). Safety rules never change: no `execute_js`, no
values in logs, approvals and hand-offs stay free, the bridge stays loopback-only and authenticated.

Evidence is in brackets: GitHub 👍 on the top competitor issue, issue-title counts across Playwright MCP, Chrome
DevTools MCP, Browser MCP and mcp-chrome, or weekly npm downloads (all queried 2026-10-29).

## 0.7.0 — public launch (owner decision 2026-11-02)

The next release is the **public launch**, free, as 0.7.0. Full brief:
[reports/browserzap-extension-npm-split-plan.html](reports/browserzap-extension-npm-split-plan.html).

- The Chrome Web Store (item `bbnmhaonicbmljhbahimpgfafbjoijpe`, approved, Unlisted) is the **only** user install path
  for the extension; the npm package ships the bridge, native host and MCP server only. Load unpacked stays a
  developer path (`browserzap setup --dev`).
- Release pipeline goes store first: `store-package.yml` builds the zip on `main`, the owner uploads it and it passes
  review, and only then does a `v*` tag publish npm, behind the `npm-release` environment approval.
- In: the split, store-only extension id by default, doctor without a bundled extension, extension version in
  `hello`, PRs #64–#66, website copy. Out: everything below that is not started.
- There are no users yet, so no migration path (no upgrade notes, no deprecation campaign).
- **After launch, re-planned from public feedback** (numbers assigned when each starts): launch fixes (0.7.x) →
  "replay you can take with you" (old 0.6.1 scope) → "reach" (old 0.7.0 scope) → "Pro you can buy" (old 0.8.0) →
  release candidates → 1.0.0. The headings under **Releases** below keep their old numbers for history only.

## Progress

**Released 2026-10-30 as 0.5.5:** everything marked Done below (0.5.1–0.5.5 in one release), after the owner's real-Chrome
check. 0.6.0 (resolver engine) and 0.6.1 (the K-fixes) followed the same day. **The next release is 0.7.0, the public
launch** (owner decision 2026-11-02, above); the headings under **Releases** keep their old numbers for history only.

| Release item | Status (2026-11-02) |
|---|---|
| 0.5.1 B1, B3, B9, B10 (doctor checks, `restart-bridge`, test log isolation) | **Done** — PR #43 |
| 0.5.1 B2 store extension id | **Done** — `bbnmhaonicbmljhbahimpgfafbjoijpe` set in `bridge-server/extension-id.js`, PR #54; store item approved and Unlisted |
| 0.5.2 `page_console`, `page_network` | **Done** — feature/console-network |
| 0.5.5 Comment mode, `feedback_list`, `feedback_get` | **Done** — PR #42 (built ahead of 0.5.3/0.5.4 at the owner's request) |
| 0.5.3 Microsoft Edge (helper registration + doctor) | **Done** — not tried in a real Edge yet |
| 0.5.3 macOS + Linux CI (`verify`) | **Done** — found and fixed D-42 (Linux bridge restart) |
| 0.5.3 50-tab test (B7) | **Done** — 50 untouched tabs: navigate + fill + inspect well under 15 s, none grouped or touched |
| 0.5.3 WSL (interop command, setup hint, guard inside WSL) | **Done** — MCP initialize checked from a WSL2 distro; full session is the owner's test |
| 0.5.4 `file_upload` (approval per file, hidden inputs, upload folder limit) | **Done** — E2E 3/3 |
| 0.5.4 downloads (`browser_downloads`, click notes; Downloads folder watched by the MCP server, no new permission) | **Done** — PR #52; unit + MCP tests |
| 0.6.0 resolver engine (D-37) | **Released** 2026-10-30 — six branches, 302 unit / 143 E2E cases plus the headed demo; audited the same day (docs/archive/AUDIT_0.6.0.md), and the owner's decisions on the four open findings were implemented (`2c0d3cd`, `f01febc`). docs/archive/NEXT_RELEASE_SCOPE_0.6.md |
| 0.6.1 the K-fixes (#64–#66 included) | **Released** 2026-10-30 — K-1, K-7…K-10 fixed; side-panel tabs, existing upload detected, Comment screenshot context merged and released with 0.7.0 |
| **0.7.0 public launch** (the store ships the extension, npm the bridge only) | **The next release** (owner decision 2026-11-02) — scope in §0.7.0 above |
| 0.6.1 / 0.7.0 / 0.8.0 as originally scoped (replay you can take with you, reach, Pro sales) | **After launch**, renumbered when each starts (D2) |

**Reviewed in real Chrome (2026-11-01):** K-1 and K-7…K-10 are fixed in 0.6.1; K-2 is addressed on `fix/manual-upload-selection`; K-3 passed (download completed without a Save as dialog); K-4 passed; K-5 is addressed on `fix/comment-screenshot-context`; K-6 is addressed on `feature/sidepanel-focus`. See docs/STATUS.md §2b.

## Status of things already promised

| Item | Status |
|---|---|
| Record and replay workflows, waits, `SITE_ERROR`, step-group retry | **Shipped** (0.3.0–0.4.0), 118 E2E tests |
| Resolver engine (D-37), step profile, step expectations, resume at the failed step | **Implemented** (0.6.0, 2026-10-30): `bridge-server/resolvers.js` + the wait kinds + in-place retry, the step profile, step expectations and resume at the failed step. See docs/archive/AUDIT_0.6.0.md |
| Real-Chrome check of 0.5.0 | **Blocked on 2026-10-29:** a bridge with a different secret held port 9334, so the owner's extension could not pair (B9). Fixed in 0.5.1 |

## Releases

### 0.5.1 — store ID and "why is it grey?" (bugs)
- **B2** `STORE_EXTENSION_ID` from the dashboard (one line, `bridge-server/extension-id.js`; docs/RELEASE.md §3b).
- **B1** `doctor` checks that the Node path baked into the helper launcher (and the MCP client configs) still exists;
  setup re-run hint. Today a Node switch (fnm, Volta, nvm) leaves the side panel grey and `doctor` green.
- **B9** A bridge that is listening but rejects our secret (stale, from another config dir or another install):
  `doctor` names it and offers `browserzap restart-bridge`; the native host reports it to the side panel instead of
  staying silent. Seen on the owner's machine 2026-10-29 (`bridge_not_verified`, code 4003).
- **B3** `doctor` reads Chrome enterprise policy (`NativeMessagingBlocklist`, `ExtensionInstallBlocklist`,
  `ExtensionInstallAllowlist` under `HKLM`/`HKCU\SOFTWARE\Policies\Google\Chrome`) and names the blocking policy
  [10 👍, Playwright extension under enterprise policy].
- **B10** Tests must not write to the owner's real log folder (`%LOCALAPPDATA%\BrowserZap\logs` had port-9555 test
  entries).
- Store listing doc: the `nativeMessaging` justification.

### 0.5.2 — developer debugging
- **`page_console`**: console messages and uncaught errors of the session's tab since a point in time, bounded,
  filtered by level [43 issue titles; the most-filed topic].
- **`page_network`**: requests of the session's tab (method, URL, status, type, timing, size, failed reason),
  bounded, filterable [21 issue titles]. `Authorization`, `Cookie`, `Set-Cookie` and bodies are left out by default;
  query strings are kept only for the page's own origin.
- Both read-only, through the debugger connection we already hold, current session tab only; results go to the
  agent and are **never logged** (same rule as page text). TOOL_CONTRACT.md updated, store re-review not needed (no
  new permission).

### 0.5.3 — more places
- **Microsoft Edge**: setup also registers `HKCU\Software\Microsoft\Edge\NativeMessagingHosts`; auto-launch finds
  `msedge.exe`; the store listing covers Edge users [14 issue titles].
- **WSL**: from inside WSL the MCP config starts the Windows helper through interop (`cmd.exe /c browserzap …`), so the
  bridge stays on Windows loopback; setup detects WSL and prints the config [16 issue titles; 30 👍 / 55 comments on
  one Chrome DevTools MCP issue].
- macOS and Ubuntu in CI (`verify` + E2E under xvfb); fix what breaks.
- **B7** 50-tab E2E: we attach only to tabs we act on; prove Chrome stays responsive [open issue, 14 👍].

### 0.5.4 — files
- **File upload** (`file_upload`): attach a file to the page's file input on the exact resolved element, **always with
  approval** showing the file name; optional single allowed folder [17 issue titles].
- **Downloads** (`downloads` permission → store re-review): report that a click started a download, its file name,
  size and where it was saved, so the agent can use it next [16 issue titles].

### 0.5.5 — Comment mode (UI feedback to the agent) — flagship
The person reviewing a page (their own app in development, or any site) turns on **Comment mode** in the side panel,
clicks elements, writes a comment on each, optionally adds a screenshot, and sends the whole batch to the connected
agent in one go.

- Evidence: tools that hand a UI element to a coding agent are among the most downloaded developer packages of 2026 —
  `react-grab` 2,062,760/week, `agentation` 1,623,792/week (npm, week to 2026-10-29). Both need a package installed in
  the app; BrowserZap needs nothing in the app, works on any site, batches comments with screenshots, and the same
  agent can then fix and **verify in the same tab**.
- Per comment: the element's role and name (our exact target), a short DOM path, `data-testid`/`id`/class hints, the
  nearest component name and source file when the page is a development build that exposes it (React
  `_debugSource`, Vue `__file`, Svelte `__svelte_meta`), the bounding box, an element screenshot (CDP capture of that
  box) and the page URL. Never form values (sensitive fields are masked in screenshots).
- Storage: no server. The batch is written to `%LOCALAPPDATA%\BrowserZap\feedback\<batch-id>\` (JSON + PNGs, user-only
  permissions) and deleted after the agent has read it or after 7 days.
- Agent side: `feedback_list` / `feedback_get` tools (the batch, with screenshot paths or inline images), an MCP
  resource with list-changed notification for clients that support it, and a one-line prompt the side panel copies
  ("Apply my BrowserZap feedback") for clients that do not.
- Free (it drives adoption); approvals and hand-off unchanged.

### 0.6.0 — resolver engine (D-37) and real-Chrome verification
- As designed in docs/archive/NEXT_RELEASE_SCOPE_0.5.md §3: blockers and resolvers, evidence-based waits, in-place retry under
  the safety rules, step profile, step expectations, resume at the failed step.
- Verified in the owner's Chrome on a temporary fixture site with slow data, an error page and a closing dialog, plus
  one real site; `npm run check:chrome` extended with a replay case.

### 0.6.1 — replay you can take with you *(after launch; renumbered when started)*
- **`workflow_export`** to a Playwright test (`getByRole(…, { name })`; parameters become variables; sensitive steps
  become a "fill in by hand" comment; no values) [16 👍 codegen request; 11 + 11 👍 browser-use].
- Allowed / blocked sites list in the side panel, enforced in the extension's policy layer [23 👍].
- Recordings persisted as they are taken; a session survives an extension reload (0.4.0 P1-1, P1-2).

### 0.7.0 — reach *(after launch; renumbered when started — the released 0.7.0 is the public launch, above)*
- macOS supported (setup, doctor, auto-launch, focus behaviour [27 👍 focus-stealing issue]); README "Windows and macOS".
- Cross-origin iframes (out-of-process frame targets) [15 issue titles].
- Read-only structured extraction (tables, lists to JSON) — the safe answer to `evaluate` [25 👍].

### 0.8.0 — Pro you can buy (owner decision 2026-10-29) *(after launch; renumbered when started)*
- **Free = basic:** an agent connects and uses the live browser tools, Comment mode, console/network, and every safety
  control (approvals, hand-off, Stop — never gated).
- **Pro = advanced automation:** recording, saved workflows and replays, automatic form filling through BrowserZap
  (many-row runs), background runs, history, reports, export, scheduled runs.
- **Pro is sold monthly, yearly and lifetime**, through a merchant of record that issues licence keys; offline
  verification stays. Pilot with 5–20 users first. Parked until this release: nothing new is gated before it. (This
  replaces the one-time-only proposal in `artifacts/browserzap-1.0-plan.html` §4.)

### 0.9.x — release candidates

Backlog logged during 0.8.5 (settings Save/Discard, unsaved-changes warning, dark dropdowns, design polish, editor links and selection): [releases/0.9-backlog.md](releases/0.9-backlog.md).
- Store listing public (done at the 0.7.0 launch), website docs per client, troubleshooting page, security review of
  new tools, performance budget (benchmark must not regress), `test:clients` on every RC.

### 1.0.0 — go-to release
Criteria: Web Store public and auto-updating (done at 0.7.0); Windows + macOS supported; all of 0.5.1–0.8.0 shipped;
E2E and headed demo green; no open P0/P1 defect; one-time Pro purchasable; docs complete.

## Not in 1.0.0
Arbitrary JavaScript execution (against the safety model), headless mode, Firefox, a hosted/cloud browser, telemetry.
