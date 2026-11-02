# Next release (0.5.0) — scope

**Released 2026-10-29 as 0.5.0 with §1 (D-35) and §2 (D-36, D-38).** §3 (D-37, the resolver engine) and rows 3–6 of
§4 were not built in time and move to **0.6.0**; the design below stands. §3 is carried forward, with the 2026-10-30
decisions, in [NEXT_RELEASE_SCOPE_0.6.md](NEXT_RELEASE_SCOPE_0.6.md).

**Written:** 2026-10-28, while the 0.4.0 release checks run. **Refined** the same day after owner review: tab reuse
no longer depends on whether the person interacted with the tab (the group is the contract), and the waiting engine
has explicit fast/slow rules, budgets, validation and capture (§3). **Refined again** with the owner's reference on
record-and-replay reliability: specific state before network idle, a per-action strategy, side-effect steps verified
and never repeated, checkpoints, visual/AI fallback last. **Decided 2026-10-28** (§5): all decisions taken; nothing is live yet, so everything ships in **0.5.0**
(no 0.4.1). Session tabs rewritten: tabs go away with the agent connection (§2). Written on branch `docs/0.5-scope` in its own worktree so it does not touch the 0.4.0 work.

Three problems the owner hit in their own Chrome, in the order they should ship. **P0** must ship, **P1** should ship.

| # | Problem (owner's words, shortened) | Root cause (verified in code) | Size |
|---|---|---|---|
| D-35 | "Browser is being debugged" bar stays after the session stops | Nothing in `src/` ever calls `chrome.debugger.detach` | S |
| D-36 | Duplicate tabs pile up across conversations | A session's tabs are ungrouped and left open when it ends or its connection is lost | M |
| D-38 | Side-trip tabs the agent (or the site) opens are never closed | No close-tab tool, no main/helper distinction, `cleanupSession` leaves every tab open | M |
| D-37 | A recorded step that does not work is not waited on and retried in place; recovery goes back to earlier steps; waits are one-size-fits-all | Waits between retries are fixed pauses, clicks are never retried in place, nothing models *what* the step is waiting for, and run history only tunes timeouts | L |

---

## 1. D-35 · Detach the debugger when we are done (P0)

### What happens

`ensureDebuggerAttached` (`src/actions/input.ts`) attaches on the first click, key press or navigation and keeps the
tab in `attachedTabs`. The only removals are Chrome's own `onDetach` (the person pressed Cancel, or the tab closed) and
`markDetached` on tab close. `cleanupSession` (`service-worker.ts`), which runs on `session_end` **and** when the
bridge goes down, ungroups the tabs and clears overlays but never detaches. So Chrome keeps showing
"BrowserZap started debugging this browser" until the tab closes or the extension reloads, and every tab the agent
ever touched stays attached.

### Fix

1. `detachDebugger(tabId)` in `input.ts`: `chrome.debugger.detach`, then `markDetached`. Ignore "not attached".
2. Call it from `cleanupSession` for every tab the session owned (`ownedTabIds` + group tabs) — one place covers
   `session_end`, bridge disconnect and the panel's Stop.
3. Also detach when control passes to the person (`takeControl` / hand-off). The bar should not sit there while the
   person types a password. Attach again on the next agent action, as it already does.
4. **Idle detach:** detach a tab that had no agent action for `DEBUGGER_IDLE_MS` (proposed 60 s, in
   `src/types/limits.ts` and `bridge-server/limits.js`, checked by the contract test). Attaching again costs about 50 ms.
   One timer per tab, reset by each action; never a sleep in an action path.
5. A tab that leaves the session (switched out of the group, adopted by another session) is detached.

### Tests

- Unit: `cleanupSession` detaches every owned tab; the idle timer resets and fires (fake clock).
- E2E: after `session_end`, `chrome.debugger.getTargets()` shows the tab with `attached: false`. The same after a
  bridge disconnect and after a hand-off.
- Headed (`npm run demo`): the bar goes away when the walkthrough ends. Headless cannot show the bar.

---

## 2. D-36 + D-38 · Session tabs: one main tab, short-lived helpers, nothing left behind (P0)

**Decided by the owner, 2026-10-28.** This replaces the earlier "park tabs for the next session" draft: tabs belong
to the agent connection that opened them and go away with it.

### What happens today

- `mcp-server.js:47` gives every MCP server process a fresh random `SESSION_ID`.
- `cleanupSession` (session end **and** bridge disconnect) ungroups the session's tabs and **leaves them all open**.
  Every conversation, and every side trip within one, leaves tabs behind. That is the pile-up the owner sees.
- `browser_new_tab` opens a tab and nothing tracks which tab was first. **There is no close-tab tool**
  (`bridge-server/tools.js`), so an agent cannot clean up even if it wants to.
- A tab the *site* opens from a session tab (`target="_blank"`, `window.open`) lands in the group because Chrome
  groups it with its opener. It is not tracked and never closed.
- Within one session, a second task often opens another tab instead of reusing the first.

### The rules

| Rule | Detail |
|---|---|
| **One task, one tab** | A session works in its **main tab**: the first tab it gets. |
| **A new task reuses the main tab** | Navigate it. Do not open another: BrowserZap has no memory of where a task ends, so "keep it for a follow-up" only piles tabs up. Exception: the agent says it expects a follow-up on the earlier task; that tab then stays as a helper, within the limits. |
| **Research → helper tab, closed after** | A side trip opens a **helper** in the same group. The agent closes it when it comes back to the main tab. A helper that is part of the problem (the page being compared against) may stay until the task is done. |
| **Up to 5 tabs while working** | `MAX_SESSION_TABS = 5` (main + 4 helpers). A 6th tab closes the **oldest unused helper** to make room. |
| **At most 3 after a task** | When the session goes idle (no action for `TAB_TRIM_IDLE_MS`, proposed 2 min, the same idea as the indicator's idle), helpers are closed oldest-unused first until the session has ≤ `MAX_IDLE_TABS = 3`. |
| **Connection gone → tabs gone** | When the agent closes, or its connection is lost (MCP client exits, a cloud session ends, the bridge goes down), **all** the session's tabs are closed. They have no further use. |
| **The group is the contract** | Tabs in a BrowserZap group are BrowserZap's. The person may click, scroll and review in them freely. A tab the person **drags out of the group** is theirs: never closed, never acted on. |
| **Never close what the person is using** | Not the active tab of the focused window (the person is looking at it), and not a tab with an open hand-off (the person is typing). Instead of closing, such a tab is **ungrouped and left open**, and so becomes the person's. |

Result: during a task ≤ 5 tabs, after a task ≤ 3, after the agent is gone **0**. The owner expects the limits to be hit
rarely; they are a backstop. Revisit after user feedback.

### Design

**Roles** in `AgentSession`, persisted in `chrome.storage.session` so a service-worker restart keeps them:

| Role | Which tab |
|---|---|
| `main` | the session's first tab (created on demand by `getSessionTab`, or the first `navigate` / `new_tab`) |
| `helper` | every later tab: `browser_new_tab`, and tabs the site opens from a session tab (`tabs.onCreated` with an `openerTabId` the session owns). `lastUsedAt` is updated on each action, for "oldest unused" |

If the main tab is closed (by the person or the site), the most recently used helper becomes main. If there is none,
the next action creates a new one, as today, with D-21's `tabNotice`.

**New tool `browser_close_tab { tabId? }`** (tools 27 → 28; TOOL_CONTRACT.md):
- Closes a **helper** of this session (the current tab when `tabId` is omitted). It refuses the main tab
  ("this is the session's main tab; navigate it for the next task") and a tab the person dragged out.
- Afterwards the session is **back on the main tab**, a deliberate move with no `tabNotice` error. The result says so:
  "Closed the helper tab. Back on the main tab (<origin>)."

**Making room and trimming** (one function, `trimSessionTabs(session, keep)`, used for 5 and for 3):
- It picks helpers by `lastUsedAt`, oldest first, and skips the person's tabs (focused, hand-off, dragged out). It never
  picks the main tab or the tab the agent is on.
- A trim is reported once in the next result: "Closed 2 helper tabs you had not used (limit 3 after a task)".
  Switching to a helper that was trimmed gives the normal "tab was closed" notice.

**Reminders** so the agent closes its own helpers:
- Every result carries `tabs: { main, helpers }` while a helper is open.
- `browser_list_tabs` marks `role`.
- The tool descriptions and MCP server instructions state the rules above.

**Connection loss → close** (`cleanupSession`):
- **Grace period:** a bridge or socket drop first waits `SESSION_GRACE_MS` (proposed 30 s, a bounded wait). If the
  **same session id** reconnects in that time (an MCP server or bridge restart, a network blip), it keeps its tabs.
  Otherwise all its tabs are closed (with the two "person is using it" exceptions) and the debugger is detached
  (D-35).
- An explicit `session_end` (the agent's own clean exit) closes at once.
- The bridge already sends `session_end` when an MCP socket closes (`server.js`). A cloud or remote agent whose
  connection is lost ends up in the same path, and so does the extension losing the bridge.

**Workflows:** a replay runs in the main tab. Tabs the site opens during a run are helpers of the run, closed when it
ends unless the run stopped on one for a hand-off. The side-panel runner's built-in `panel` session follows the same
rules.

**Rule changes** to record in AGENTS.md "Known traps" and a new ADR-011 "Session tabs":
- "Don't close tabs — user might want to keep them" (current `cleanupSession` comment) becomes: close the session's
  tabs, except a tab the person is using or dragged out.
- 0.4.0 P1-2 ("re-adopt after a restart only for the same session") is kept: that is the grace period.

### Tests

- `browser_new_tab` → helper. `browser_close_tab` → closed, back on main, and the next call works (no
  `NO_ACTIVE_TAB`).
- `browser_close_tab` on main → refused. On a dragged-out tab → refused.
- 6th tab → the oldest unused helper is closed and the new one opens. The main tab and the focused tab are never
  picked.
- 5 tabs, then idle past `TAB_TRIM_IDLE_MS` → 3 remain (main + the 2 most recently used).
- A `target="_blank"` link in the main tab → tracked as a helper.
- `session_end` → all tabs closed. Bridge drop → after the grace period all closed. Reconnect within grace → tabs kept.
- Focused tab or open hand-off at session end → ungrouped and left open, not closed.
- Service-worker restart keeps roles.
- Workflow run whose site opens a popup → popup closed at run end.
- Headed check: two lookups then agent exit → **zero** BrowserZap tabs left. Ten conversations in a row → zero left.

---

## 3. D-37 · A resolver that waits for the right thing and retries the step in place (P0)

### What happens today (0.4.0)

0.4.0 added settle, `SITE_ERROR`, `waitBeforeMs` and step-group recovery (`bridge-server/workflows.js`). The gaps the
owner hit:

1. **Fixed pauses, not conditions.** Same-step retries wait `RETRY_DELAYS_MS = [2000, 5000]`. Group retries wait
   `DEFAULT_GROUP_RETRY_DELAYS_MS = [2000, 5000]`. Neither looks at *what* is pending (an API call, a spinner, a
   disabled button), so it is too short on a slow site and wastes time on a fast one.
2. **A click is never retried in place.** `RETRY_TOOLS` excludes clicks and key presses (AU-08: a click may already
   have submitted). So a click that hit a button before the app wired its handler fails, or recovery replays a
   *group* starting at an earlier anchor. That is the "goes back to step 1" the owner sees.
3. **A step does not know what it is supposed to produce.** Only `expectChange: true` is recorded. A step cannot say
   "after this, the `/api/accounts` request finishes and the 'Select an account' dialog shows".
4. **Re-run failed starts each set from step 1** (deferred from 0.4.0 P0-4).

### What BrowserZap already does (answers to the reference's three questions)

- **Execution:** a Chrome extension, with a content-script engine in an isolated world + `chrome.debugger` (CDP) for
  trusted input. It is not Playwright or Puppeteer, and not desktop-level.
- **Targets:** DOM + accessibility: role, name and text, exact matching, container and modal scoping. Never
  coordinates or images.
- **Between actions:** a mixture. Settle (network quiet ≤ 5 s), a bounded poll until the target exists, a
  postcondition watch after each action, `waitBeforeMs` set by the person, and **fixed** 2 s / 5 s pauses before
  retries. Those fixed pauses are what this release replaces.

So the reference's MVP items 1, 2, 4 and 5 partly exist. What is missing is actionability *stable/enabled*, waiting
for the *specific* state, verification required on side-effect steps, condition-based retries, and checkpoint resume.

### How other tools do it

- **Playwright** auto-waits before every action until the element is *visible, stable (same box for two frames),
  enabled and receiving events*, and its assertions retry until a condition holds. That avoids blind sleeps.
- **Axiom.ai** offers a manual Wait step and a per-step "minimum wait time". Its own docs say a page that has not
  loaded is the usual cause of "element not found". It has no documented automatic in-place retry, so a smart
  resolver would put us ahead of it.
- **BrowserStack low-code / UiPath:** actionability checks with a timeout, and "check app state" wrapped in a retry
  scope. This is the same pattern: wait for a condition, then retry the one action.

### The design: blockers and resolvers

When a step fails or shows no effect, the runner asks the **resolver**: *what is this step blocked on, and what would
clear it?* Each answer is a **resolver** from a registry that can grow. Every resolver is a bounded condition poll
(ADR-007), never a sleep. After it, the runner retries **the same step**. It escalates to the existing group retry only
when the page context is gone.

```
step fails / no effect
   └─ classify(diagnosis, evidence, step expectation)  → blocker
        └─ resolver.waitUntil(condition, budget)         (bounded poll in the extension)
             ├─ condition met  → retry SAME step (≤ N times)
             ├─ context lost   → existing group retry from anchor (0.4.0)
             └─ needs a person → hand off / stop (never automatic)
```

**First resolvers** (most reuse signals we already collect in `diagnosis.ts`, `network.ts` and `verify.ts`):

| Blocker | Detected by | Waits until | Then |
|---|---|---|---|
| `api_pending` | tracked XHR/fetch in flight, `server_slow` | the step's **expected request** finished (preferred); network quiet only as the capped fallback (see "Condition hierarchy") | retry step |
| `still_rendering` | spinner / progress / "Loading…" (`busyState`) | indicator gone | retry step |
| `target_not_ready` | target present but disabled, covered, or moving | enabled, uncovered, box stable for 2 frames (Playwright's rule) | retry step |
| `target_late` | `TARGET_NOT_FOUND` while page is still busy | target appears (engine `waitFor`) | retry step |
| `click_no_effect` | click OK but `noObservableChange` (no navigation, no DOM change, **no request started**) | network quiet + target actionable | retry the **click in place** (see safety) |
| `expectation_unmet` | step ran but its recorded expectation (below) did not appear | expectation appears, within budget | done; no retry needed |
| `site_error` | `SITE_ERROR` | — | 0.4.0 group retry from navigation anchor |
| `context_lost` | anchor's dialog/panel gone | — | 0.4.0 group retry from earliest anchor |
| `needs_person` | approval, sensitive field, CAPTCHA, `USER_ACTION_REQUIRED` | — | hand off / stop, never automatic |

**Registry shape** (`bridge-server/resolvers.js`, pure and unit-tested; the waits run in the extension):

```js
{ id: 'api_pending',
  matches: (failure) => boolean,               // from code, likelyCause, evidence
  wait: { kind: 'networkQuiet' | 'requestDone' | 'indicatorGone' | 'actionable' | 'appears', ... },
  budgetMs: 15000,                             // bounded; counts toward the run deadline
  then: 'retry_step' | 'retry_group' | 'stop' }
```

Adding a resolver later (a websocket message, a toast, a download finishing) is one entry plus one wait kind. That
is the "engine that keeps growing".

**Wait kinds** go through `wait_for_state` (extended), so every resolver wait uses the normal tool path and policy, as
the "steps go through `executeTool`" rule requires: `networkQuiet`, `requestDone { method, pathPattern }`,
`indicatorGone`, `actionable { target }`, `appears { target }`. No page text and no request bodies are stored.

### Condition hierarchy: wait for the specific state, not "the page"

Following the owner's reference (2026-10-28), the strongest condition wins. A resolver waits for the first one
that applies, in this order:

1. **The step's own expectation**, as recorded (`expect.appears`, `expect.url`, `expect.value`): "the customer
   row 10172 is there", "the URL is `/customers/{{id}}`". This is the most reliable signal and is checked first.
2. **Actionability of the next target:** visible, stable for two frames, enabled, not covered (Playwright's four
   checks). `resolve` already does visible + covered; **stable** and **enabled-wait** are added.
3. **A specific request:** `expect.request` (`GET /api/customers/*`) finished with 2xx.
4. **A specific UI signal:** the busy indicator gone, or a named toast or dialog appeared.
5. **Global network quiet: fallback only.** It is capped (`SETTLE_MAX_MS`) and never the reason a step waits long.
   Pages with polling, analytics or persistent connections may **never** go idle, so quiet is a hint, not a gate.

Network quiet must ignore more than it does today. `request-filter.ts` already drops websockets, EventSource,
long-polls and antivirus hosts (D-32). Two more are added:
- **Recurring polls:** the same method + path template started ≥ 3 times at a near-regular interval is treated as
  polling and stops counting toward "busy". This is learned per tab, from timings only.
- **Analytics and telemetry hosts:** a pinned list in `request-filter.ts` (the same test pattern as `INJECTED_HOSTS`),
  plus CDP `Ping` / beacon types.

### Default strategy per action type

A step without a recorded expectation still gets a sensible wait **before** and check **after**, by its type:

| Step | Before acting | After acting (verify) | Retry in place? |
|---|---|---|---|
| Click a control (`reversible`) | actionable (visible, stable, enabled, uncovered) | DOM/URL/state changed, or the recorded `expect` | Only if no effect at all (§ safety) |
| Click that navigates | actionable | navigation committed + expected URL/page state | Yes: navigating is safe to repeat |
| Click that submits/saves (`external_side_effect`, `destructive`, `financial`) | actionable + approval as today | **must** verify: success toast, saved value, or URL change (recorded `expect` required) | **Never.** A failed verify → `POSTCONDITION_NOT_MET`, pause or report |
| Fill / select | actionable + editable | value kept (exists today) | Yes (exists today) |
| Navigate | — | committed + `expect` state; `SITE_ERROR` check | Yes (exists today) |
| Data loaded by API | — | the specific row/value the next step needs (`expect.appears`), not "a table" | Wait, then retry the next step |
| Download | — | download event + file exists (needs a `downloads` permission decision, later) | No |
| Canvas / remote desktop | out of scope: BrowserZap targets by DOM and accessibility, never coordinates or images | | |

Rule from the reference that we adopt as written: **a step with side effects is verified, never repeated.**

### Checkpoints and resume

A **checkpoint** is a step whose expectation was verified. The run report keeps the last checkpoint per set, with
URL path template, elapsed time and failure screenshot (already captured). **Re-run failed** resumes at the failed
step if the page still matches the last checkpoint's expectation. Otherwise it resumes at the last checkpoint that is
a navigation. Never from step 1 unless that is the checkpoint.

### Not in this release: visual or AI fallback

Visual matching or an AI recovering a failed step comes **last**, and only if deterministic waits and verification
leave a measurable gap (the engine metrics will show it). It also conflicts with "exact targeting, no guessing", so it
would need its own ADR.

### Wait policy: fast when it can, patient when it must

The owner's requirement is that some steps should be fast and some slow, decided by rules rather than a single
timeout. The single rule behind everything:

> **Wait only while there is evidence the page is still getting there. Stop at once when the evidence says nothing is
> coming.**

A fixed budget answers "how long might this take?". This rule answers "is anything still happening?", and that
question decides both cases:

| Situation | Evidence | Behaviour |
|---|---|---|
| Page is ready | target actionable, network quiet, no indicator | **0 ms**: act now (the fast path; most steps) |
| Page is working | requests in flight, spinner, DOM still changing, target present but disabled or moving | **Keep waiting** while that evidence lasts, up to the budget |
| Page is idle and the target is missing | network quiet ≥ `QUIET_MS`, no indicator, DOM quiet ≥ 1 s (`not_on_page`) | **Fail fast** (< 2 s), no retry; a wrong page does not get better with time |
| Same blocker twice, no progress | the retry hit the same blocker and the page did not change | **Stop**: no loop |
| Needs a person | approval, sensitive field, CAPTCHA | **Never wait automatically**: hand off |

**Progress** is defined, so the rules can be tested: a request finished, a new request started, the busy indicator
changed, the DOM changed, or the target moved closer to ready (appeared → enabled → uncovered → stable). A wait whose
progress stalls for `STALL_MS` (proposed 3 s) ends early even if its budget remains.

### Budgets: where "how long" comes from

Each wait gets a budget computed in this order, every value clamped:

1. **Resolver default** (`budgetMs` in the registry): e.g. `api_pending` 15 s, `still_rendering` 10 s,
   `target_not_ready` 5 s, `click_no_effect` 3 s.
2. **Learned for this step** (run history; see the capture section below): `clamp(p95 × 1.5, floor, ceiling)` once
   the step has ≥ 3 successful runs. A step that has always been quick gets a *shorter* budget than the default, which
   makes it faster to fail. A step that is always slow gets room without anyone configuring it.
3. **The person's setting on the step:** `patience: "fast" | "normal" | "patient"` (×0.5 / ×1 / ×3 on the computed
   budget) or an explicit `maxWaitMs`. Validated at save time: ≤ `LIMITS.MAX_WAIT_MS`.
4. **Context:** a live agent call leans fast (the agent is waiting and can decide itself). Unattended replay leans
   patient (no one to ask). Both stay inside the same ceilings.
5. **Hard ceilings, always:** per wait ≤ `LIMITS.MAX_WAIT_MS`; total resolver time per step ≤ `MAX_STEP_RESOLVE_MS`
   (proposed 45 s); everything counts toward the run deadline (`RUN_DEADLINE_MS`).

### Validation rules for the resolver engine

These are checked by unit tests and, where possible, by `npm run lint`, so the engine can grow without getting
loose:

- Every resolver declares `signals`, `wait.kind`, `budgetMs` (floor / default / ceiling), `then`, and a **safety
  class** (`read_only` | `retry_reversible` | `group`). A resolver whose `then` repeats a click must be
  `retry_reversible` and pass the in-place click rules (below).
- No resolver may match `USER_CONFIRMATION_REQUIRED`, `USER_ACTION_REQUIRED`, `POLICY_BLOCKED`, `TARGET_AMBIGUOUS`
  or a sensitive-field refusal (a registry test enumerates them).
- Resolvers are ordered: more specific first. The first match wins. A table test feeds recorded envelopes and checks
  the chosen resolver.
- Each resolver ships with an E2E fixture that fails without it and passes with it. No fixture, no merge.
- Every wait is a bounded `poll()` (ADR-007). No resolver contains `setTimeout` used as a sleep (extend lint INV for
  `bridge-server/resolvers.js`).
- Every outcome is recorded (next section). A resolver that cannot report what it waited for is not accepted.

### Capture: get the most out of every run

Every resolver outcome becomes data, so the engine gets better per site without anyone tuning it. This extends the
existing run history (`bridge-server/workflows.js` `runHistory`: last 20 durations per step, per workflow version,
numbers only) to a **step profile**:

```json
{ "version": 7, "steps": { "3": {
  "ms":        [820, 910, 3400, 870],
  "settleMs":  [400, 380, 2900, 410],
  "blockers":  { "api_pending": { "seen": 6, "cleared": 6, "waitedMs": [1200, 2900] },
                 "click_no_effect": { "seen": 1, "cleared": 0 } },
  "outcomes":  { "ok": 18, "ok_after_resolve": 6, "failed": 1 }
} } }
```

Still value-free: blocker ids, counts and milliseconds only. No targets, no text, no URLs beyond the path template
already in `expect`.

How the data is used:

- **Budgets** (above): p95 of `ms` / `waitedMs` per step.
- **Promote a frequent blocker to an expectation.** If a step hit `api_pending` on ≥ 60 % of the last 10 runs, replay
  waits for it *before* acting (as a condition), instead of failing first and resolving after. This is faster and
  avoids a failed first attempt.
- **Demote a useless resolver.** If a resolver matched ≥ 3 times on a step and never cleared it, skip it there and fail
  fast. The report says so, which usually means the site changed.
- **Report hints, never silent changes to the saved workflow.** The run report suggests "step 4 waited 3–6 s on 9 of
  10 runs: set `patience: patient`?" or "step 6 is now 4× slower than usual". The person decides. Learned budgets
  apply automatically only within the ceilings.
- **Engine-wide metrics** (session log, counts only): resolver hit rate, cleared rate, time saved vs. failing, and
  in-place retries that were *not* needed (the click had worked). The last number tells us whether the "no effect"
  detection is too eager.

### How it scales

- **New wait kinds** plug into `wait_for_state` (extension side, where the network table and engine live). New
  **resolvers** are registry entries (bridge side, pure). Each needs only a fixture and a table-test row. Candidates
  already in view: `websocket_message`, `toast_shown`, `download_done`, `iframe_ready`, `route_changed` (SPA
  pushState).
- **Live calls get the same engine later.** In 0.5.0 a live call only reports the blocker and a `nextAction`. Once the
  hit and cleared rates are good on replay, the same resolvers can run inside `element_click` / `field_fill` for live
  calls (0.6).
- **Profiles per site, not only per workflow** (later): blocker statistics keyed by origin + path template, so a new
  workflow on a known site starts with learned budgets.
- **Version safety:** a step profile is tied to the workflow version (as history is today), and the resolver
  registry has its own version. A registry change that alters behaviour resets the learned demotions.

### Step expectations, captured while recording

The recorder already sees each step's evidence. It now saves a small **expectation** per step:

```json
{ "tool": "element_click", "args": { "target": "text=Select an Account" },
  "expect": { "appears": "role=dialog name=\"Select an account\"", "request": "GET /api/accounts", "settleMs": 1400 } }
```

- `appears`: a target that showed up after the step (the engine already reports new dialogs/regions).
- `request`: method + **path template** of the main XHR/fetch the step triggered. Ids and parameter values are
  replaced with `{{…}}` or `*`. No query values, no bodies (logging rules unchanged).
- `settleMs`: how long the page took to go quiet (this is the "learned pace" deferred from 0.4.0 P0-1).

On replay, a step is done when its expectation is met, not merely when the click landed. If the expectation does not
arrive, the resolver knows exactly what to wait for (`requestDone GET /api/accounts`) before it retries.

### Safety: when a click may be retried in place

AU-08 stays the default: a click is never repeated blindly. The new, narrow exception is that a click may be retried
**in place** only if **all** of these hold:

- its risk is `reversible` (never one that needed approval, submitted, paid or deleted);
- the first attempt had **no observable effect**: no navigation, no DOM change, no target state change, and **no
  network request started** within the observation window (needs `network.ts` to report "requests started since T");
- the resolver's condition was met before the retry;
- at most `MAX_INPLACE_CLICK_RETRIES` (proposed 2) per step.

If the click *did* start a request, it is not retried. The resolver waits for that request (`api_pending`) instead.

### Resume at the failed step

- **Re-run failed** (side panel, CLI, `workflow_run`) resumes at the failed step when the page is still where that
  step expects (its `from` page / origin + an anchor target present). Otherwise it goes back to the nearest
  navigation anchor, never to step 1 unless that *is* the anchor.
- The step record says which resolver ran: `resolved: { by: 'api_pending', waitedMs, attempt }`. The run report
  lists it, so the owner can see "step 4 waited 3.2 s for GET /api/accounts, then worked".

### Live agent calls

These are not in 0.5.0 scope beyond one change: a failed live call reports the matched blocker
(`likelyCause` + `nextAction: "wait_for_state { requestDone: … }"`), so the agent can do the same thing.

### Tests (fixtures in `tests/e2e/fixtures/`)

- `late-hydration.html`: the button exists at once, and its handler is attached after 2 s. Replay: one in-place
  click retry, `resolved.by = click_no_effect`, never from step 1.
- `disabled-until-api.html`: the button stays disabled until `/api/data` (1.5–4 s, random) returns. Replay waits for
  `actionable`, with no retry needed.
- `spinner-overlay.html`: an overlay covers the target until loading ends → `still_rendering`.
- `submit-once.html`: a reversible-looking button that **does** POST. The replay must never click it twice (the server
  counts requests).
- The gonimo-shaped workflow, 5 sets → 5/5, with every recovery an in-place retry and none from step 1.
- Unit: every resolver's `matches` from recorded envelopes, and the registry order (first match wins).
- Wait policy: a missing target on an idle page fails in < 2 s; a target behind a 6 s API still succeeds; a wait whose
  progress stalls ends at `STALL_MS`; the same blocker twice with no progress stops; `patience: fast` halves the budget.
- Capture: after 10 runs where step 3 hits `api_pending` 7 times, run 11 pre-waits and has no failed first attempt; a
  resolver that missed 3 times is skipped and the report says so; the profile file holds no strings except blocker ids.
- Speed guard: the existing fast fixtures run no slower than 0.4.0 (benchmark diff within 5 %).
- `polling-dashboard.html`: the page polls `/api/status` every 2 s forever and has an analytics beacon. Steps still
  run without waiting for idle, and the poll is classified as recurring after 3 hits.
- `save-verify.html`: Save shows a success toast after 1–3 s. The step verifies the toast, and a missing toast →
  `POSTCONDITION_NOT_MET` with **zero** second clicks (the server counts).
- `slow-row.html`: the table shell appears at once and row "10172" after 4 s. The next click waits for that row, not
  for "a table".
- `npm run verify`, `npm run test:e2e`, headed `npm run demo`.

---

## 4. Plan and order

All in **0.5.0**. Nothing is live yet, so there is no 0.4.1.

| Order | Branch | Content |
|---|---|---|
| 1 | `fix/debugger-detach` | D-35: detach at session end, at hand-off, and after 60 s idle |
| 2 | `feature/session-tabs` | D-36 + D-38: main/helper roles, `browser_close_tab`, 5 while working / 3 after a task / 0 after the agent is gone, grace period, reminders |
| 3 | `feature/resolver-engine` | Registry + validation rules + wait kinds in `wait_for_state` + evidence-based wait policy + in-place retry with safety rules |
| 4 | `feature/step-profile` | Capture: step profile (blockers, cleared, waited), learned budgets, `patience`, report hints |
| 5 | `feature/step-expectations` | Recorder saves `expect`; replay checks it; frequent blockers promoted to pre-waits |
| 6 | `feature/resume-failed-step` | Re-run failed resumes at the failed step / last checkpoint |

Each item gets its own branch off `main`, verification, PR and merge (docs/DEVELOPMENT_WORKFLOW.md). Work starts once
0.4.0 is merged, so the branches start from the released code. Docs to update with each: STATUS.md (D-35…D-38),
TOOL_CONTRACT.md (`browser_close_tab`, `wait_for_state` kinds, `resolved`), WORKFLOWS.md (§4.7 resolvers, `expect`),
ADR-007 (resolver waits), new ADR-011 (session tabs), AGENTS.md known traps, CHANGELOG.

## 5. Decisions (all taken by the owner, 2026-10-28)

| # | Question | Decision |
|---|---|---|
| 1 | Ship the debugger-bar fix as a 0.4.1 hotfix? | **No.** Nothing is live; everything ships in 0.5.0 |
| 2 | What happens to a session's tabs, and does the person's activity in them matter? | The BrowserZap group is the contract; clicking or reviewing in a tab never matters; dragging it out makes it the person's (§2) |
| 3 | Detach the debugger after 60 s idle, not only at session end? | **Yes** |
| 4 | Retry a normal click once in place when it had no effect at all (never save, submit, pay or delete)? | **Yes** |
| 5 | Never close or navigate a tab the person is looking at? | **Yes**: ungrouped and left open instead (§2) |
| 6 | Wait values: 3 s without progress, ≤ 45 s per step, `patience` ×0.5 / ×1 / ×3 | **Accepted**; tune after real batches |
| 7 | Tab limits | **Up to 5 while working; ≤ 3 after a task**; a 6th tab closes the oldest unused helper. Revisit after user feedback |
| 8 | When the agent closes or its connection is lost | **Close all its tabs** (after a 30 s grace period for a reconnect of the same session) |

## 6. What does not change

Exact targeting, approvals, sensitive-field hand-off, Stop, loopback-only authenticated bridge, no `execute_js`, no
values or page text in logs. Every resolver wait and every retry goes through `executeTool`. Resolvers and in-place
retry are **free** (reliability), and the richer report entries follow the existing free/Pro split.
