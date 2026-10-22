# ADR-004 — AI provider interface and the Stagehand go/no-go

**Status:** Proposed — **decision deferred to a spike** (Phase 4). No Stagehand code may be added to
BrowserZap until the spike passes.
**Date:** 2026-10-16

---

## Context

The plan wants an optional Pro AI planner that helps when a task is ambiguous, unfamiliar, or
recoverable — and it explicitly warns: *"Do not assume Stagehand can attach to the existing
extension-controlled tab directly. Prove compatibility in a spike before making it a dependency."*

Stagehand is attractive on paper: MIT-licensed, actively maintained, with an `act`/`observe`/`extract`
API purpose-built for agentic browser work. The question is not whether it is good software — it is
whether it can drive **the same tab, in the user's normal profile**, which is the entire product.

### What the evidence says

| Claim | Verdict | Source |
|---|---|---|
| Stagehand can attach to an already-running Chromium over CDP (`localBrowser.connect({ cdpUrl })`) | **Supported** | Stagehand browser-configuration docs |
| Stagehand "never closes a browser it did not launch" | Supported | same |
| Stagehand discovers an installed Stagehand extension, else loads its own bundled one, on connect | **Supported — and this is the problem** | same |
| A default-profile Chrome can be debugged via `--remote-debugging-port` on Chrome ≥136 | **No** — Chrome stopped honouring the flag for the default data directory | Chrome developer blog, "Changes to remote debugging" |
| Therefore Stagehand can attach to the user's *normal* Chrome with a debug port | **Not possible on Chrome ≥136** | derived from the two rows above |

So the honest position is narrower than "Stagehand works": it can attach to *a* running Chromium, but
the two obvious routes into the user's real session are blocked or invasive —
(a) no debug port on a default-profile Chrome, and (b) injecting a second extension.
The user's machine runs **Chrome 155**, well past 136.

**UNVERIFIED (the spike's job):** whether Stagehand's own extension-discovery path can operate in a
default profile *without* any debug port. The documentation does not say, and guessing here would be
exactly the "invent repository facts" failure the plan forbids.

## Decision (proposed, pending spike)

1. **Build a provider-neutral planner interface in BrowserZap first.** Stagehand — if it is ever
   adopted — becomes one *implementation* behind that interface, never the architecture.
2. **The planner is a proposer, never an executor.** It returns schema-validated action proposals
   only. It cannot run code in the extension, and it cannot bypass policy: origin scope, action
   allowlist, target uniqueness, risk classification and user confirmation are all enforced locally
   **after** the proposal arrives.
3. **Minimum context, redacted.** The planner receives bounded semantic evidence — never raw HTML,
   never screenshots by default, never field values, never cookies or headers. Sensitive values are
   replaced with typed placeholders before any context leaves the process.
4. **BYO provider by default.** The user's own key (or a local model) is the initial path, so there
   is no inference cost on our side and no new data flow to disclose. Hosted inference is Phase 8
   and requires explicit consent, spend caps and a documented data flow.
5. **Trigger discipline.** The planner is invoked only for genuine ambiguity, unfamiliar flows, or
   safe recovery — never on the fast path. Fixture runs must demonstrate that deterministic
   scenarios make **zero** model calls.

## The spike (acceptance criteria — all must pass)

Run on this machine (Chrome 155, Windows 11), recorded with exact commands and observed output:

| # | Criterion | Pass condition |
|---|---|---|
| S1 | Attach to the user's normal, already-running Chrome profile **without** launching a second browser | The user's existing tab — with its live login — is drivable |
| S2 | No requirement for `--remote-debugging-port` on the default profile | Chrome's ≥136 restriction is genuinely not a blocker |
| S3 | No second/duplicate extension is injected into the user's profile, or, if one is, the user is told explicitly and it is acceptable | Documented either way |
| S4 | Can it co-exist with BrowserZap's `chrome.debugger` attachment on the same tab? | Two CDP clients on one tab is a known conflict; if it detaches BrowserZap's session, that is a **fail** |
| S5 | Installed size, transitive dependency count, and licence of everything pulled in | Recorded, no denied licences (audit policy §5) |
| S6 | Measurable benefit over the deterministic path on the ambiguous fixture | Fewer human interventions or higher verified completion, at acceptable latency |

**Any failure on S1–S4 → Stagehand is rejected as a dependency.** It may still be cited as a design
reference. The planner interface is unaffected either way.

## Alternatives to Stagehand for the same job

| Option | Notes |
|---|---|
| Direct provider SDKs (Anthropic / OpenAI / local) behind our own interface | No browser framework at all; smallest dependency surface; the fallback is a *planner*, not a driver — so a full agent framework is arguably unnecessary |
| Playwright MCP with `--extension` | Interesting for **test tooling** (it can drive real tabs); as a runtime dependency it would make a third-party MCP server the user-facing surface |
| `chrome-devtools-mcp` | Reference only — ships telemetry by default, which contradicts our privacy stance outright |
| browser-use | Python runtime; wrong language for this stack |

## Consequences

**Positive:** the Pro path is decoupled from any one vendor; the deterministic core stays dependency-
free; and we avoid the classic failure of adopting an agent framework that quietly launches its own
browser and breaks the "your session" promise.

**Negative:** writing a small planner interface ourselves. Bounded and small — the interface is
`plan(request, compactEvidence)`, `explainAmbiguity(...)`, `suggestRecovery(...)`.

## Revisit condition

Revisit if Stagehand ships a documented "attach to the user's default-profile Chrome without a debug
port and without injecting an extension" story, or if S1–S4 pass on a later spike.
