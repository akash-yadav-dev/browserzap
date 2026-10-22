# ADR-008 — Workflows without an agent: a built-in bridge session, and teaching by demonstration

**Status:** Accepted — implemented in Phase 9
**Date:** 2026-10-22

## Context

The product's edge is "teach once, replay forever" (docs/reports/browserzap-status-and-strategy.html). Two things were
missing:
- a person could only run a workflow through an AI agent;
- a workflow could only be captured from an agent's calls.

Both have to keep every safety guarantee the agent path has.

## Decision

1. **The bridge hosts the side-panel runner as a built-in session** (`bridge-server/panel.js`, session id `panel`). It
   sends each step to the extension like any agent session, through the shared `executeStep` (`executor.js`). So
   approvals, sensitive-field refusal, ambiguity, CAPTCHA/MFA gates and origin confinement are enforced by the same
   code. It is not a second execution path.
2. **Protocol 3** adds `panel_request` (extension → bridge, accepted from the extension socket only) and
   `panel_response` / `panel_event` (bridge → extension). The service worker relays between the side panel and the
   bridge (`src/background/workflow-panel.ts`).
3. **A person's run differs from an agent's in two ways only.** A step that needs approval *waits* for the person's
   decision in the side panel and then continues (up to 5 minutes). A step only the person can do stops with
   *Continue*. Parameter values travel with the run request and are never stored.
4. **Teaching by demonstration happens in the page engine.**
   - Listeners record the person's own `click`, `change` and Enter in the current tab.
   - **Only `isTrusted` events count**, so a page script cannot inject steps.
   - Each step's target is checked to resolve back to the same element, adding `within` when needed, or is flagged
     `ambiguous`.
   - Values typed into sensitive fields are never captured.
   - The service worker follows navigations: a navigating click gets `expect.urlContains`, a typed URL becomes a
     navigate step, and the recorder is re-armed on every new document.
   - Steps are reviewed and saved through the same workflow store and limits as agent recordings
     (`workflow-service.js`).
5. **Shared rules.** Saving (free limit, Pro history) and run reports go through `workflow-service.js` for agent and
   panel alike. Every step is written to the session log (SESSION_LOG.md).

## Consequences

- Running a workflow needs the bridge running (`npm run bridge`, or any MCP client). An installer that starts it is
  Phase 10.
- One side-panel run at a time.
- The built-in session appears to the extension like an agent session, but the side panel neither counts it nor shows
  it unless it needs the person.
- Recording captures click, change and Enter. Drag-and-drop, hover menus, file uploads and canvas input are not
  recorded (a later phase if demand shows).
