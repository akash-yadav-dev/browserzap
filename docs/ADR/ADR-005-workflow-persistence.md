# ADR-005 — Workflow persistence and sensitive-data policy

**Status:** Accepted — implemented in 0.3.0
**Date:** 2026-10-22

---

## Context

Plan Phase 5 asks for workflow save/replay that "refuses stale pages, stores no credentials", and §10 puts basic local
save in the free core with advanced organisation in Pro. The Phase 2–7 report left two questions open:

1. Where do workflows live: in the extension (`chrome.storage`) or as files?
2. What may a saved workflow contain?

A third question came out of the design: does a replay need its own execution path?

## Decision

### 1. Files owned by the Node MCP server, not the extension

Workflows are JSON files under `<config dir>\workflows\` (next to the bridge secret), written atomically and 0600.

- **Versionable and portable:** users can keep them in git, review a diff, or copy them to another machine. That was
  the explicit ask in the report's decision list.
- **Keeps the extension small:** the extension stays a page-acting component with no storage of task data and no
  network (INV-7). Recording and replay need nothing new in it beyond reporting *which* element an action hit
  (`element: { role, name, context }`), which every snapshot already exposes.
- **Pro can extend it locally:** history and reports are more files beside the same store.

Rejected: `chrome.storage.local`. It is invisible to the user, cannot be versioned, is lost with the profile, and
would put task data into the component that handles the user's logged-in pages.

### 2. Replay uses the live tool path

`workflow_run` sends each step through `executeTool`, the same function a live `tools/call` uses. There is no
"replay mode" in the extension. Every safety rule (approval, sensitive field, CAPTCHA/MFA, ambiguity, visibility,
staleness, origin) applies per step with no duplication, and a future rule applies to replays automatically.

On top of that, replays add what a live call cannot know:

- **Origin confinement:** each step's allowlist is the workflow's `origins`, intersected with the server allowlist.
- **Recorded postconditions:** `expectChange` for clicks and keys that changed the page; `expect.urlContains` for
  clicks that navigated.
- **Stop at the first unverified step,** with `stoppedAt` and a concrete `nextAction`. Never skip, never retry.

### 3. What a workflow may contain

| Allowed | Refused at save time |
|---|---|
| Tool names from a fixed set of seven page tools | Any other tool (`page_inspect`, tabs, screenshots) |
| Semantic targets (role, name, label, href, text, within) | `ref` anywhere (they die with the page) |
| URLs, option labels, keys, scroll amounts, checkbox words | `approvalId` (approval is per run, by the user) |
| `{{parameters}}` for typed text | A literal value next to a sensitive-looking target |
| Defaults for parameters, **only when the user asks** (`keepValues`) | — |

Recording turns typed text into parameters by default, so a recording of a real form does not quietly persist
personal data. The extension remains the final authority: it refuses sensitive fields at run time whatever the file
says.

## Consequences

- A site redesign makes a workflow fail loudly (`TARGET_NOT_FOUND` at step N) rather than misclick. Users re-record;
  Pro keeps the old version.
- Approvals are not "remembered". A workflow that submits asks every time. That is deliberate.
- Workflows cannot branch. Bulk runs (Pro) cover repeat-over-rows; branching waits for real demand.
- Hand-edited files are re-validated on load, so the file format is not a way around the checks.

## Revisit condition

Revisit if (a) users need sync, which means a hosted store and end-to-end encryption (a Pro candidate), or (b)
side-panel management needs the extension to read workflows; it would then ask the bridge for them, never read
files itself.
