# Record once, replay many — design for repeat automation across sites (future release)

**Status:** Proposed (design only; builds on 0.3.0 workflows) · **Date:** 2026-10-22 · **Owner decision needed:** §8
**Related:** [WORKFLOWS.md](../WORKFLOWS.md) · [ADR-005](../ADR/ADR-005-workflow-persistence.md) ·
[ADR-007](../ADR/ADR-007-waiting-and-timeouts.md) · [RESPONSIBILITY.md](../RESPONSIBILITY.md) · [WORKFLOWS.md](../WORKFLOWS.md)

---

## 1. The job to be done

> "I run 15–20 sites on the same CMS. Every so often I have to log in to each one and turn on the same setting. The
> agent can do it once while I watch; after that it should just repeat it on all the others, cheaply and safely."

Done by hand, this is boring and error-prone. Done by an agent site by site, it is slow and expensive: every step
needs a fresh page snapshot read by a model (20–100 KB per decision, see §6), and a model can make a different
choice on site 14 than on site 1. The right shape is **agent once, machine many times**: the agent works out the
steps on one site, BrowserZap records them, and BrowserZap replays them deterministically on the rest with **no model calls**.
The agent is called back only when a site does not match.

## 2. What already exists (0.3.0)

| Need | Status |
|---|---|
| Capture what the agent did | ✅ `workflow_record` turns successful calls into semantic, replayable steps |
| Replay without a model | ✅ `workflow_run`: deterministic, every step verified, stops at the first mismatch |
| Different values per run | ✅ `{{parameters}}`; Pro `paramSets` runs one workflow over up to 50 sets |
| Slow sites | ✅ Bounded polling; recorded steps learn the site's speed (ADR-007) |
| Safety on replay | ✅ Approvals asked again for every consequential step; sensitive fields refused; ambiguity refused |
| History and reports | ✅ Pro: versions, restore, local run reports |
| **Run the same steps on a *different site*** | ❌ **Not possible yet.** A workflow is confined to the origins it was recorded on, by design |

The last row is the gap. Origin confinement is what stops a parameter or a prompt-injected agent from steering a
workflow to an unexpected site, so it must not simply be switched off.

## 3. Design

### 3.1 Site lists, owned by the user

A **site list** is a named, user-maintained file of sites that may run a given kind of workflow:

```json
// <config dir>/sites/cms-fleet.json
{
  "schema": 1,
  "name": "cms-fleet",
  "sites": [
    { "id": "shop-eu",  "origin": "https://shop-eu.example.com", "label": "EU shop" },
    { "id": "shop-us",  "origin": "https://shop-us.example.com", "label": "US shop" }
  ]
}
```

- Created and edited **only by the user**: by hand, from the side panel, or by the agent with an explicit side-panel
  confirmation (same mechanism as approvals). An agent cannot add a site on its own.
- Holds origins and labels only. No credentials: each site uses the browser's existing login, and a logged-out site
  stops with `USER_ACTION_REQUIRED` (sign in, then continue).

### 3.2 Portable workflows

A workflow can declare that it runs on **one site of a list** instead of fixed origins:

```json
{ "schema": 2, "name": "enable-comments", "portable": { "siteList": "cms-fleet" },
  "steps": [ { "tool": "browser_navigate", "args": { "url": "{{site}}/admin/settings/discussion" } }, … ] }
```

- `{{site}}` is filled by BrowserZap from the site list, never by the agent. A run's allowlist is exactly that site's
  origin, so every existing per-step protection still applies.
- Recording on site 1 produces this automatically when the user says the workflow is for a site list: the recorded
  origin is replaced by `{{site}}`.

### 3.3 Running across a fleet

```text
workflow_run { "name": "enable-comments", "sites": ["shop-eu", "shop-us", …] }     (or "sites": "all")
```

For each site, in order:

1. **Preflight (read-only):** navigate to the first page and check the workflow's **landmarks**, the labels and
   headings recorded on site 1 (for example the "Discussion settings" heading and the "Allow comments" checkbox). A
   site whose page does not match is **skipped and reported**, never acted on.
2. **Replay** the steps with the usual verification. Consequential steps ask for approval **per site** (§4).
3. **Report** per site: done / skipped (why) / stopped at step N (why). A stop does not abort the fleet unless the user
   chose `stopOnFirstFailure`.

Result shape: the bulk-run envelope with `evidence.sites[]` (`id`, `origin`, `outcome`, `stoppedAt`, `code`), plus a Pro
run report per site.

### 3.4 Self-healing, with the model only where needed

When a site fails a step (`TARGET_NOT_FOUND`, `TARGET_AMBIGUOUS`), BrowserZap returns a compact repair packet instead of
just stopping:

- the failing step, and what it targeted;
- `page_inspect` **scoped to that step's container** (`within`), typically 1–5 KB instead of a whole page.

The agent proposes a corrected step. BrowserZap validates it like any saved step, and the **user approves the change**
before it is saved as a new workflow version (Pro history keeps the old one). The model is used once per broken site,
not once per step per site.

### 3.5 Scheduling (later)

A recurring fleet run ("every Monday 09:00") needs the user's browser open and logged in. BrowserZap is local-first: no
cloud browser. The scheduler lives in the MCP server, shows a desktop notification before it starts, and never runs
destructive steps unattended (§4).

## 4. Destructive actions in fleet runs

Mistakes multiply across a fleet, so the rules tighten. See RESPONSIBILITY.md for who is responsible for what.

| Rule | Detail |
|---|---|
| Plan before run | Before step 1 on site 1, the user sees: N sites × M consequential steps, with the step names |
| Destructive steps (delete, remove, cancel, revoke…) | **Never batch-approved.** One approval per step per site, showing the site's origin |
| Other consequential steps (save, submit, publish) | Per site by default. **Open decision (§8):** allow one typed confirmation for "Save settings on these 18 sites" |
| Scheduled runs | Stop before any consequential step and notify the user |
| Stop conditions | Any unverified step stops that site; the first destructive-step failure stops the fleet |
| Workflow labelling | A workflow with destructive steps is marked `destructive: true` when saved and listed |

## 5. Data and privacy

Nothing new leaves the machine. Site lists, workflows and reports are local files. Reports name sites and steps but
never parameter values or page text. The repair packet in §3.4 goes to the user's own agent, like any `page_inspect`.

## 6. Token cost: why this matters (measured 2026-10-22)

| Way of doing one step | Data the model must read | Model calls |
|---|---|---|
| Ref-based tool, agent driving (Playwright MCP, duplicates page) | ~106 KB snapshot per decision | 1 per step |
| Ref-based tool, agent driving (Chrome DevTools MCP) | ~55 KB per decision | 1 per step |
| BrowserZap, agent driving, snapshot first | ~20 KB per decision (`within`: 1–5 KB) | 1 per step |
| BrowserZap, agent driving, direct target | ~0.75 KB result per step | 1 per step |
| **BrowserZap workflow replay** | **0** (the agent reads one summary per run) | **0 per step** |

For 18 sites × 12 steps, agent-driven work means about 216 model decisions. Replay means 1 recording plus about 18
short run summaries, plus one repair call per site that changed.

### Token-budget work for the next release (not built)

Measured today: `tools/list` is about **26 KB ≈ 6.5 k tokens**, and every agent request carries it. Most of that is
the target schema repeated inside each tool (`element_click` alone is 4.4 KB).

1. Shorten the repeated nested `target` / `expect` descriptions; keep the full text once (expected ~35% smaller).
2. Optional **compact snapshot format** (one line per element instead of JSON objects).
3. **Delta snapshots:** after an action, return only what changed since the previous snapshot.
4. Default `page_inspect` text budget 4000 → 1500 characters, with `includeText` on request.
5. A **lean tool profile** (`BROWSERZAP_TOOLS=core`) that hides workflow and tab tools from agents that never use them.

Each item needs a before/after measurement on the fixture pages and the duplicates comparison, and must not reduce
correctness.

## 7. Phasing

| Phase | Scope | Tier |
|---|---|---|
| R1 | Site lists (file + side-panel editor), portable workflows, `{{site}}` | Pro |
| R2 | Fleet runs with preflight landmarks, per-site reports, plan summary | Pro |
| R3 | Self-healing repair packets, user-approved fixes as new versions | Pro |
| R4 | Token-budget work (§6) | Free core |
| R5 | Scheduling | Pro |

Each phase gets its own feature branch and PR (see DEVELOPMENT_WORKFLOW.md).

## 8. Decisions needed before R1

1. Allow one typed confirmation for non-destructive consequential steps across a fleet, or always per site?
2. Fleet size limit per run (proposal: 50 sites, matching `paramSets`)?
3. Should site lists be editable by the agent at all (with confirmation), or only by the user?
