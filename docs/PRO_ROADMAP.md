# BrowserZap — Product & Pro Roadmap

> **Status: DRAFT, for later review (saved 2026-11-06).** Not a plan of record and not approved. The owner will
> review it and plan from it later. Until then, `docs/ROADMAP_1.0.md`, `docs/PRO.md` and `docs/DECISIONS.md` decide
> what gets built; where this draft disagrees with them, they win. Keep the text below as written; record review
> outcomes in the "Review notes" section at the end instead of editing it in place.

**Planning date:** November 2026  
**Product direction:** Local-first, visible, reliable browser automation  
**Current strategy:** Free early access to validate real usage before monetization.

## Product vision

BrowserZap helps AI agents automate repetitive tasks in the user's existing browser, using their authenticated sessions, while keeping the execution visible, controllable, and verifiable.

The long-term goal is to make browser automation repeatable and trustworthy: users should be able to create a workflow once, run it again with new data, inspect what happened, and recover from failures without starting over.

---

## Phase 0 — Validate the free product

**Priority: Critical | Do this before building cloud infrastructure**

### Objectives
- Get real users installing and connecting BrowserZap.
- Understand which browser tasks people actually automate.
- Find out whether users return and replay workflows.
- Identify where automation fails in real websites.
- Collect evidence of demand for advanced features.

### Product work
1. Make installation and MCP setup as simple as possible.
2. Improve the first-run experience with a working example.
3. Provide a few example workflows users can try.
4. Explain recording, replay, approvals, and recovery clearly.
5. Add a lightweight way to submit feedback or report failures.
6. Fix critical reliability and onboarding problems before adding more capabilities.

### Metrics to track
- Chrome Web Store installs.
- Successful installation and MCP connection rate.
- First successful browser action.
- First recorded workflow.
- First successful workflow replay.
- Weekly active users.
- Workflows executed per active user.
- Users returning to replay workflows.
- Failure rate and most common failure reasons.

**Important:** An installation is not product validation. A user who repeatedly replays a workflow is a much stronger signal.

---

## Phase 1 — Reliable local workflow execution

**Priority: P0 | Build after identifying the most common workflows**

The core objective is to let users create reusable workflows and execute them reliably without depending on an AI agent to control every individual step.

### 1. Workflow representation
Store workflows as structured, versioned definitions.

A workflow should include:
- Workflow ID and name.
- Target website or domain.
- Ordered steps.
- Element identification strategy.
- Input variables.
- Preconditions and postconditions.
- Wait conditions and retry policies.
- Approval requirements.
- Expected results.
- Workflow version.

### 2. Local execution engine
Build on the existing Node companion and Chrome extension.

Responsibilities:
- Execute steps in order.
- Wait for actual page conditions.
- Verify whether actions succeeded.
- Record checkpoints.
- Pause on ambiguous or risky actions.
- Resume from a safe checkpoint.
- Stop when an outcome cannot be verified.

The local companion should own the execution queue and recovery state. Do not depend on a Chrome Manifest V3 service worker staying alive indefinitely.

### 3. Execution history
Create a local run history containing:
- Run ID.
- Workflow ID and version.
- Start and completion timestamps.
- Overall status.
- Step-level status.
- Error messages.
- Retry count.
- Approval events.
- Recovery checkpoint.

### 4. Recovery
Support:
- Pause.
- Resume.
- Retry failed step.
- Skip a step when safe.
- Cancel execution.
- Inspect failure details.

Never blindly retry an action such as sending an email, creating an invoice, or submitting a payment. First check whether the action already succeeded.

### Definition of done
A user can record a workflow, replay it with different inputs, inspect the result, and recover from a failure without restarting the entire task.

---

## Phase 2 — Pro: Batch automation and execution history

**Priority: P1 | First paid product milestone**

This is where BrowserZap starts delivering value beyond basic browser control.

### 1. Batch execution
Allow users to run one workflow against multiple records.

Example:
- Read 50 rows from a CSV.
- Open the relevant CRM record.
- Update its fields.
- Verify the changes.
- Move to the next record.
- Produce a final report.

Each record should have an independent status:
- Pending.
- Running.
- Completed.
- Failed.
- Needs attention.
- Skipped.

A failure in one record should not automatically invalidate the entire batch.

### 2. Cloud execution history
Add an account-backed history service.

Store:
- Workflow name and version.
- Run status and duration.
- Total records processed.
- Successful and failed records.
- Step-level outcomes.
- Error summaries.
- Retry and recovery events.
- Approval and intervention events.

Keep detailed execution data locally unless the user explicitly enables additional diagnostic syncing.

### 3. Execution dashboard
Create a simple dashboard with:
- Recent runs.
- Workflow name.
- Status.
- Duration.
- Records processed.
- Failure count.
- Last execution time.

A run detail page should show a timeline of steps, errors, retries, and interventions.

### 4. Reports
Generate a useful summary after each batch:

- 47 records completed.
- 2 records failed.
- 1 record requires manual attention.
- Failure reasons and affected steps.
- Links to inspect the relevant run.

### 5. Recovery from history
Allow users to inspect an old run and restart only failed or incomplete records where safe.

### Definition of done
A user can process a batch of records, leave the execution, and later inspect exactly what happened, including which records failed and why.

---

## Phase 3 — Pro: Advanced workflows and scheduling

**Priority: P2 | Build after batch execution is validated**

### Advanced workflow capabilities
- Variables and reusable inputs.
- Conditional steps.
- Loops and iteration.
- Branching.
- Workflow templates.
- Import and export.
- Workflow version management.

### Scheduling
- Run at a specified time.
- Recurring schedules.
- Pause and resume schedules.
- Execution notifications.
- Failure notifications.

Important limitation: local scheduled execution requires the user's computer to be awake, the companion to be running, and the relevant browser profile to be available.

Do not promise cloud execution when the workflow still depends on a local browser session.

### Definition of done
A user can configure a reusable workflow, schedule it locally, and receive a meaningful report when it finishes or requires attention.

---

## Phase 4 — Expansion

**Priority: P3 | Only after retention and willingness to pay are demonstrated**

Potential additions:
- Cross-device workflow synchronization.
- Team workspaces.
- Shared workflow templates.
- Centralized execution history.
- Remote execution infrastructure.
- Team permissions and audit logs.
- Advanced diagnostics and AI-assisted recovery.

These are future opportunities, not MVP requirements.

---

## Technical architecture

### Local execution

AI agent / MCP client  
→ BrowserZap MCP server  
→ Workflow definition  
→ Local execution engine  
→ Local companion  
→ Chrome extension  
→ User's existing browser

### Cloud services

BrowserZap account and license service  
→ Workflow metadata and sync  
→ Run history API  
→ Database  
→ Execution history dashboard

### Important architectural decisions

1. Local browser execution must continue to work without cloud connectivity.
2. Cloud history should be an additional capability, not a dependency of the execution engine.
3. Use structured execution events rather than uploading entire browser snapshots.
4. Version workflow definitions and execution events.
5. Keep secrets and sensitive form values out of logs.
6. Use idempotency checks and post-action verification before retrying consequential actions.
7. Add concurrency locks so two workflows cannot unintentionally interfere with the same browser profile or tab.
8. Keep the initial cloud infrastructure small. Avoid introducing a remote browser fleet until there is clear demand.

---

## Free and Pro positioning

### Free
**Control your browser with AI.**

- Local browser automation.
- MCP integration.
- Existing browser sessions.
- Exact targeting.
- Safety and approval controls.
- Workflow recording and replay.
- Basic local history.

### Pro
**Automate repetitive work, run at scale, and know exactly what happened.**

- Batch processing.
- Advanced workflows.
- Cloud execution history.
- Detailed reports.
- Advanced recovery.
- Scheduling.
- Workflow synchronization and management.

Safety features should remain available to free users.

---

## Success criteria before investing further

Do not move to the next phase simply because the feature is technically possible.

Look for evidence:

- Users return every week.
- Users replay the same workflows.
- Some users run workflows against multiple records.
- Users ask for history, recovery, scheduling, or batch processing.
- Users can describe the time saved.
- At least a few users explicitly express willingness to pay.

The strongest validation is not someone saying the idea is interesting. It is someone depending on BrowserZap for a recurring task and being frustrated when they cannot use it.

## Immediate next actions

1. Audit the current free experience and remove conflicting feature-limit messaging.
2. Add lightweight, privacy-conscious product usage metrics.
3. Interview users about their actual repetitive browser workflows.
4. Identify the top three recurring workflows.
5. Improve local execution and recovery for those workflows.
6. Prototype batch execution using one of those real workflows.
7. Validate demand for cloud history before building the complete cloud dashboard.
8. Introduce Pro only when the value proposition is supported by actual user behaviour.

**Guiding principle:** Validate the workflow first, build the execution infrastructure second, and monetize the proven value third.

---

## Review notes

_Empty until the owner reviews this draft. Points to check against what already exists when reviewing:_

- Much of Phase 1 and Phase 2 already ships in some form: workflows, replay, the resolver (`docs/WORKFLOWS.md`,
  `bridge-server/resolvers.js`), background batches with re-run failed (`bridge-server/background-runs.js`), and Pro
  history and reports (`pro/`). Review should mark what is done, partial or new.
- "Add lightweight product usage metrics" and "cloud execution history" touch the no-telemetry promise (site, store
  listing, `docs/PRO.md`) and INV-7 (no network calls in `src/`). Any metrics need an explicit decision first.
- Safety stays free (D-0.8 decisions, `docs/PRO.md`); this draft agrees.
