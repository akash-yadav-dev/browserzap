# Phases 2–7 Report — tool contract, deterministic engine, safety policy, first browser verification

> **Superseded for current status by [STATUS.md](../STATUS.md)** (0.3.0, 2026-10-22). This report is kept as the record of Phases 2–7.

**Date:** 2026-10-19 · **Version:** 0.2.0 (protocol 2)
**Gates:** Gate 2 **PASSED** · Gate 3 **PASSED** · Gate 5 **PARTIAL** (handoff + policy done; workflow memory not started) ·
Gate 6 **PARTIAL** (two clients verified; install/upgrade/uninstall not exercised) · Gate 7 **PARTIAL** (no release) ·
Gate 4 and 8 **NOT STARTED** (need decisions, see §8)

---

## 1. Where the plan stands

| Phase | Status | Evidence |
|---|---|---|
| 0 Audit & baseline | Done (Phase 0 report) | Baseline benchmark still pending a run on *upstream* — see §8 |
| 1 Fork, setup, health | Done; partial items closed here | Structured redacting logs (`mcp-server.js` `log()`), health now checks the extension too |
| **2 Stable tool contract** | **Done** | `docs/TOOL_CONTRACT.md`; 16 typed tools, envelope, 19-code taxonomy, limits, cancellation |
| **3 Deterministic engine** | **Done** | `src/engine/page-engine.ts`; tiered exact matching, refs, stale detection, per-tab locks, bounded settle, idempotency-aware retry |
| 4 AI fallback + Stagehand spike | **Not started** — needs your decision (§8) | — |
| **5 Handoff, policy, workflows** | **Partial** | Risk levels, side-panel approval, sensitive fields, CAPTCHA/MFA gate, pause/resume: done. **Workflow save/replay (ADR-005): not started** |
| **6 Clients, packaging** | **Partial** | Claude Code + Codex CLI verified; `npm run config` prints snippets (never writes); reconnect tested. Install/upgrade/uninstall, release package and rollback: not done |
| **7 Security & release readiness** | **Partial** | 28 E2E + 45 unit/integration tests, threat-model scenarios covered. No release tag, no Web Store work |
| 8 Monetisation | Not started (by design — after real usage) | — |

Progress tracker (plan §14): **M1–M9, M12, M14, M15, M16 met; M17 partial; M10, M11, M13, M18–M20 open.**

---

## 2. Defects found in the Phase 1 code (all fixed)

| # | Defect | Impact | Fix |
|---|---|---|---|
| D-1 | `browser_type` returned the typed text; the side-panel log printed raw action params | Form values (passwords included) visible in tool results and the panel | Values never returned; log uses an allowlisted redactor (`redactParams`) — `value=<12 chars>` |
| D-2 | `browser_get_dom` returned every input's `value` | Password fields readable by the agent | Tool removed; snapshot reports `filled: true/false` only |
| D-3 | Text clicks used the **first substring match** | The exact misclick the plan forbids ("Continue" hit Billing every time) | Exact tiered matching; 2+ matches → `TARGET_AMBIGUOUS`, nothing clicked |
| D-4 | `select_option` succeeded when no option matched; `navigate` succeeded on a 10 s timeout | False success | Verified selection; navigation `TIMEOUT` / `NAVIGATION_FAILED` |
| D-5 | Bridge capped *every* inbound frame at 512 KiB; a viewport PNG is usually larger | Screenshots would have dropped the extension's connection | Per-role caps: agent 512 KiB, authenticated extension 8 MiB; JPEG q70 |
| D-6 | `browser_request_user` waited for the human, but the MCP layer killed every request at 30 s | Human handoff always failed | `task_pause` returns at once; `task_resume` long-polls ≤ 20 s per call |
| D-7 | Agent-chosen session id inserted unescaped into side-panel `innerHTML`; `escapeHtml` did not escape quotes | HTML injection into the extension UI by any paired client | Bridge validates ids (`[A-Za-z0-9_-]{1,64}`), strips control chars from names; panel escapes for attribute context |
| D-8 | All bridge messages processed strictly one at a time | One session's long wait froze every other session | Lifecycle messages stay ordered; actions run concurrently under per-tab locks |
| D-9 | Content script + 20 s keepalive port injected into **every page the user visits**, used for nothing | Performance and attack surface on all browsing | Removed; engine injected on demand into the isolated world (`scripting` permission) |
| D-10 | `reconnect()` closed the old socket whose late `onclose` then nulled the **new** one | Pasting a token mid-attempt could leave the panel stuck on "token rejected" (seen in E2E) | `dropSocket()` detaches handlers before closing |
| D-11 | `npm run build` deleted `extension/` before a multi-second compile | Chrome shows *"Failed to load extension … Manifest file is missing or unreadable"* if it reloads in that window | Build cleans only `dist/`; `extension/` is synced in place, files written atomically, manifest last |
| D-12 | `agent-adapter.js` / `example-agent.js` never authenticated | Dead since Phase 1 | Removed |
| D-13 | Fixture `form.html`: top-level `var status` is `window.status` (always a string), so its submit handler threw | The registration form could never submit — found by the first E2E run | Renamed to `statusEl` |
| D-14 | Background-tab clicks used trusted CDP input (`Input.dispatchMouseEvent`) | In a real, visible Chrome window a click on a background tab produced **zero click events**; the demo's checkbox stayed unchecked. Headless Chromium still renders background pages, so all 28 E2E tests passed and hid it. The result was honest (`no page change was observed`), but the action did nothing | The action layer checks `chrome.tabs.get(tabId).active` and the engine's `document.visibilityState`; when the tab is hidden it dispatches an in-page click on the exact resolved ref (`clickVia: "dom"`). Visible tabs keep trusted input. The About-link E2E test now asserts the in-page path |

### Performance and defect review (2026-10-19, second pass)

| # | Defect | Impact | Fix |
|---|---|---|---|
| D-15 | `browser_press_key` used trusted CDP key events, which Chrome never delivers to a background tab (the D-14 trap, for keys) | Verified headed: the page saw **no** keydown for Escape/Tab/ArrowDown, yet each result said `Pressed …` with `ok: true` — a false success — and cost 1.5 s | Hidden tabs dispatch keydown/keypress/keyup in the page and reproduce the default action when the page does not cancel it: Enter submits through the default button (or activates a focused button/link), Space activates, Tab moves focus, Escape cancels a modal `<dialog>`, editing keys delete, navigation keys scroll. Evidence reports `input` and `defaultAction`; a known default action counts as an observed change. Enter on a focused button/link is now gated on that control's own risk |
| D-16 | `within` matching recomputed every candidate's full ancestor-label chain, twice, with no caching | A scoped click on a 3 000-control page took **6.7 s** (unscoped: 0.19 s) | Container labels memoised per engine call; snapshots and refs use the nearest label only |
| D-17 | The bridge never answered actions already sent to an extension connection that then dropped (service-worker restart, browser closed) | The agent waited out its 45 s deadline | The bridge tracks in-flight actions per extension socket and fails them at once with `BRIDGE_DISCONNECTED` |
| D-18 | Bridge-generated failures (queue full, extension never reconnected) had no `code` | Reported to the agent as `INTERNAL` | They carry `code: "BRIDGE_DISCONNECTED"` |
| D-19 | An approval that expired was removed without waking its waiter or clearing its notification | A stale desktop notification; a waiter held until its own timer | Waiters are woken and the notification cleared |

Performance changes, measured on this machine (BrowserZap only, median of 8, headless; the synthetic
page is 3 000 controls in 60 sections, 12 levels deep):

| Task | Before | After | Change |
|---|---:|---:|---|
| `page_inspect`, 3 000-control page | 364 ms | **108 ms** | nearest container label only; visibility computed once per control |
| Click by name, 3 000-control page | 183 ms | **59 ms** | visibility (layout) computed only for name matches, not for every control |
| `wait_for_state` target, 3 000-control page | 108 ms | **42 ms** | same; `observe` polls no longer run the CAPTCHA scan or name the focused element |
| Click scoped with `within`, 3 000-control page | 5 360 ms | **94 ms** | D-16 |
| Form task (2 fills, select, checkbox) | 76 ms | **61 ms** | text fill resolves and writes in one engine call; an in-page checkbox click is verified from its own result |
| Click About + confirm destination | 117 ms | ~105 ms | no change in code; within run-to-run noise (an A/B of probing before the first poll sleep showed no gain and was dropped) |
| `browser_press_key` with a focus/scroll effect | ~1 540 ms | **~165 ms** | D-15 |
| `page_inspect` result size (index page) | 9 306 B | **7 251 B** | tool results are compact JSON (the reader is a model) |

The side panel's state broadcast is coalesced to once per task (each tool call used to serialise the
whole activity log three times), and the engine prunes refs to garbage-collected elements on
long-lived pages.

Also found and fixed **during** this work (would have shipped otherwise): every trusted input
event in a background tab waited ~5 s for a frame acknowledgement (§4), screenshots of background
tabs took ~25 s, and stale pending approvals could be approved in place of the current one.
Bounding the acknowledgement (below) removed the 5 s wait but did not make the event *arrive* —
D-14 is the delivery fix. The initial reversal of the in-page click was wrong: the headed demo
reproduced the failure consistently while headless did not.

---

## 3. What was built

**Engine (`src/engine/page-engine.ts`, isolated world, no string evaluation)** — accessible-name
computation (aria-labelledby, aria-label, labels, alt, content, title, placeholder), implicit roles,
open-shadow-root traversal, visibility via `checkVisibility`, label proxies for visually hidden
checkboxes, occlusion check by `elementFromPoint`, container context for `within`, risk classifier,
sensitive-field detector, CAPTCHA/MFA detector, DOM mutation counter for honest "nothing happened".

**Action layer (`src/actions/browser-actions.ts`)** — validate → page/origin check → resolve →
challenge gate → risk/approval → act once → observe or verify `expect` → evidence. Stale refs are
re-resolved automatically only for non-consequential actions. Nothing is ever retried after a
consequential action; a missed postcondition says *"Do NOT click again"*.

**Service worker** — approvals (bound to element + origin, single use, 5 min, superseding),
pause/resume with per-document challenge clearance, per-tab locks, cancellation, user detach respected.

**MCP server** — `tools.js` schemas with closed objects and a validator; standard envelope;
JSON-line logs with no arguments; `notifications/cancelled`; `BROWSERZAP_ALLOWED_ORIGINS`; 45 s hard
deadline; screenshot as MCP image + local file.

**Bridge** — protocol 2 with 4005 mismatch close, `cancel` message, session-bound action ids,
per-role frame caps.

**Tooling** — `npm run test:e2e` (real Chromium), `npm run test:clients` (real agents),
`npm run config` (print-only snippets), health check 7 → includes extension attachment.

Permission change: **+`scripting`, −content script on `<all_urls>`**. `debugger` and `<all_urls>`
host access remain (T-09, still open).

---

## 4. Performance — before → after (same machine, local fixtures, background tab; medians over three runs)

| Tool | First real run | After fixes | Cause |
|---|---|---|---|
| `element_click` | 5 200 ms | **35–213 ms** median | CDP input acks wait for a frame that a background tab never renders; acks are now bounded (150 ms) since delivery is immediate and ordered |
| `browser_navigate` | 1 085 ms | **290–421 ms** median | Settle window 350 ms → 150 ms, polling 100 ms → 50 ms (still catches inline `location.replace`) |
| `screenshot_capture` | 24 700 ms | **70–212 ms** | Session tab is brought to the front first; 10 s cap |
| `field_fill` | (insertText) | **16–40 ms** | Write + verify in one synchronous engine call (also removes a channel-ordering race that could double-insert text) |
| `page_inspect` | — | **17–21 ms** | — |

Each page-engine call is capped at 10 s, so a frozen page fails with `TIMEOUT` instead of hanging.

### 4.1 Final head-to-head run (2026-10-19, 10 runs per task)

The table above is the first round of fixes. This is the final run after D-14 and the poll/settle
changes in `artifacts/benchmark.json` (all three tools verified 10/10 on every task):

| Task | BrowserZap | Playwright MCP 0.0.83 | Chrome DevTools MCP 1.11.0 |
|---|---:|---:|---:|
| Navigate and wait for load | 320 ms | 231 ms | **159 ms** |
| Read the page (snapshot) | 63 ms | 31 ms | **12 ms** |
| Click a link + confirm the new page | **149 ms** | 897 ms | 241 ms |
| Fill 2 text fields, a select and a checkbox | **115 ms** | 283 ms | 660 ms |
| Wait for a late field, then fill it | 1800 ms | **1392 ms** | 1484 ms |

The machine was under load during this run (the same suite measured 218 ms navigate / 176 ms click /
126 ms fill earlier), so compare tools within a row, not against another run. What changed:

- **Click 313 → 149 ms.** A hidden tab now uses the in-page click, so there are no CDP input
  acknowledgements to wait for; observation polls at 40 ms and the postcondition probe rides along in
  the same engine call instead of a second round-trip.
- **Fill 209 → 115 ms.** Same observation merge and shorter poll, for the four-call form task.
- **Navigate.** Settle window 150 → 60 ms, polling 50 → 25 ms, and `Page.enable` (not needed for
  `Page.navigate`) removed. Page-load variance dominates the rest; the extension/bridge hop is the
  architectural cost of driving the user's own browser.
- **Read.** BrowserZap pays for an on-demand engine injection per document plus a semantic snapshot
  (roles, exact names, context, refs). DevTools' lighter snapshot over direct CDP is faster; on a warm
  page an earlier run measured 14–27 ms for BrowserZap.
- **Late field.** The total is not BrowserZap's latency. The fixture inserts the field 1200 ms after
  load, and Chrome throttles timers in hidden tabs (BrowserZap's normal state), so the fixture's timer
  fired roughly half a second late. Measured from the moment the field appeared to the finished fill
  (the benchmark's `insertedToDoneMs`), the medians were **BrowserZap 62 ms**, Chrome DevTools 880 ms,
  Playwright 1782 ms. BrowserZap reacts fastest; the task total is the page's own clock.

The corrected support statement is in `docs/TROUBLESHOOTING.md` §17 and `docs/TESTING.md`
(*Background tabs*).

---

## 5. Commands run and results

| Command | Result |
|---|---|
| `npm run lint` | PASS (6 invariants; INV-6 updated for `scripting`) |
| `npm run typecheck` | PASS |
| `npm test` | **45/45** (was 30) |
| `npm run build` | compiled; `extension/` = background, engine, sidepanel |
| `npm run test:e2e` | **28/28** (the About-link test asserts `clickVia: "dom"`) |
| `npm run demo` | **13/13** headed steps; step 6 checkbox reports `input: "dom"` |
| `npm run benchmark` | 10/10 verified for BrowserZap, Playwright MCP and DevTools MCP on all five tasks |
| `node scripts/demo-report.mjs` | `artifacts/browserzap-demo-report.html` (2.5 MB, images and GIF embedded) |
| `npm run test:clients` | Claude Code PASS, Codex CLI PASS |
| `npm run health` (bridge up, no Chrome) | 6 PASS, *Browser extension attached* FAIL with the fix-it step — correct |
| `npm run audit` | 0 vulnerabilities |
| `npm run license:scan` | PASS |

One assertion was wrong in my own first draft of the tests and was corrected rather than the code:
the old "fails closed" MCP test passed only because the tool it called no longer existed, and its
child process was being rejected for a token mismatch.

---

## 6. Acceptance criteria

| Plan criterion | Status |
|---|---|
| Tool descriptions usable by a generic client without product prompts | **Met** — two unrelated agents used them correctly from a one-line task |
| Ambiguous targets never silently select the first result | **Met** — 5 E2E tests, page logs empty |
| Each action has a clear result and verifiable postcondition | **Met** — `expect`, `noObservableChange`, `POSTCONDITION_NOT_MET` |
| Clear actions avoid AI calls and screenshots | **Met** — the engine makes no model calls and takes no screenshots |
| Dynamic updates → re-inspection / stale errors, not misclicks | **Met** |
| Retry policy bounded and idempotency-aware | **Met** — slow-submit counter = 1 |
| Pause/resume survives navigation and re-checks state | **Met** for same-document verification; navigation during pause reported in evidence |
| High-risk actions cannot run solely because a model proposed them | **Met** — approval lives in the extension; the MCP server cannot bypass it |
| Workflow replay refuses stale pages, stores no credentials | **Not started** |
| Two MCP clients list tools and complete a harmless task | **Met** — Claude Code, Codex CLI |
| Disconnected components fail closed with recovery instructions | **Met** — bridge restart test, health, `BRIDGE_DISCONNECTED` + `nextAction` |
| No known critical/high security issue | **Met for what was reviewed**; T-09 (broad permissions) is medium and open |
| Release tagged and reproducible, rollback tested | **Not done** |

---

## 7. Remaining risks

1. **Your real Chrome has not run this build.** The E2E suite uses Playwright's Chromium 1243 in a
   throwaway profile. Branded Chrome 155 with your profile, extensions and sites is the next check
   (`docs/TESTING.md` → *Manual check*).
2. **Risk classification is heuristic** (verb lists + form method). A site with a button named "Go"
   that actually pays is classified `reversible`. Mitigation today: origin allowlist and the debugging
   bar; better: per-site policy (Phase 5 follow-up).
3. **`debugger` + `<all_urls>`** unchanged (T-09). Required for trusted input on the user's session;
   must be justified before any store submission.
4. **Cross-origin iframes are not inspected** (e.g. embedded payment forms). Reported in
   `snapshot.limits`; the agent must hand off.
5. **Screenshots activate the session tab** — visible and intentional, but it does take focus.
6. **Hidden-tab clicks are not trusted input.** The in-page click is the only thing Chrome delivers to
   a background tab; a site that checks `event.isTrusted` can ignore it. The result says
   `clickVia: "dom"` and adds a `clickNote` when nothing changed. Bring the tab to the front for such
   a site.
7. **Chrome throttles timers in hidden tabs.** A page whose own `setTimeout` inserts content will
   take longer than its nominal delay while the agent's tab is in the background. BrowserZap's wait
   reacts in ~60 ms once the content appears (see §4.1), but it cannot speed up the page's timer.
8. **Pressing *Cancel* on the debugging bar** is handled in code but not covered by the automated suite.

---

## 8. Decisions needed from you

1. **Phase 4 (AI fallback).** Which provider(s) should the optional planner support first —
   user-supplied Anthropic key, OpenAI key, a local model, or "none: the calling agent *is* the
   planner"? The engine already returns structured ambiguity with candidates, which an MCP agent can
   resolve itself; a built-in planner only pays off for non-agent use. My recommendation: defer
   Phase 4 until real usage shows ambiguity the calling agent cannot resolve.
2. **Phase 5 workflows.** Should saved workflows live only in the extension (`chrome.storage`) or as
   files you can version? This decides ADR-005.
3. **Baseline benchmark (M18).** Running unmodified upstream for comparison means loading upstream's
   extension, which binds `0.0.0.0` unauthenticated (SEC-01). I would only run it in the throwaway
   E2E profile with the network disconnected. OK to do that?
4. **Commit.** All of this is uncommitted on `master` (your main branch is `main`). Tell me the branch
   and I will commit it as reviewable steps.
