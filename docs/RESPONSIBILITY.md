# Who is responsible for what — destructive actions and the shared-responsibility model

**Applies to:** BrowserZap core and BrowserZap Pro · **Last reviewed:** 2026-10-26

> This document states how BrowserZap is designed and what it does and does not take responsibility for. It is not legal
> advice. Before BrowserZap Pro is sold, have the *Terms of Service* and this text reviewed by a lawyer for the countries
> you sell in, and link the terms from the checkout and from the extension listing.

## 1. The model in one paragraph

BrowserZap is a **tool that executes actions requested by an AI agent the user chose, on a browser session the user is
logged into, under rules the user controls.** BrowserZap does not decide what to do, does not run a model of its own,
and does not act without a request. The agent (and the model and service behind it) decides *what* to do. The user
decides *whether* consequential steps happen. BrowserZap's job is to do *exactly* what was requested, to the element
that was named, or to refuse and say why.

## 2. Responsibilities

| Party | Responsible for | Not responsible for |
|---|---|---|
| **The user** | Choosing the agent/model and what it may do; approving or denying every consequential action in the side panel; which sites and accounts are used; complying with each site's terms; keeping workflows and parameters correct; backups of their own data | — |
| **The AI agent / model provider** (Claude, ChatGPT/Codex, Gemini, Copilot, Cursor, …) | Deciding which actions to request and in what order; interpreting page content; honouring BrowserZap's refusals and `nextAction`; its own data handling (page content sent to the model) | — |
| **BrowserZap** | Acting only on the element that was exactly named, or refusing (`TARGET_AMBIGUOUS`, nothing done); never reporting success without evidence; asking the user before consequential actions; never typing into sensitive fields; staying on allowed origins; keeping data local; documenting limits honestly | Outcomes of actions the user approved or the agent requested; the content or correctness of an agent's plan; third-party site behaviour; data the agent sends to its model provider; losses from a site changing after a workflow was recorded, once BrowserZap has stopped and reported it |

The MIT licence of the core and the Pro terms disclaim warranties and liability. This document explains the
engineering that makes that position honest: every irreversible step needs a human decision.

## 3. Destructive and consequential actions: what BrowserZap enforces

| Rule | Where | Can an agent or workflow skip it? |
|---|---|---|
| Clicks and Enter-submits that look like **submit, send, publish, pay, buy, delete, remove, cancel, revoke…** need the user to press **Approve once** in the side panel | Extension policy (`requireApproval`) | **No.** The approval lives in the extension; the MCP server and the agent cannot grant it |
| An approval is **single-use, bound to that element and origin, and expires after 5 minutes**; a newer request supersedes it | Extension | No |
| **Workflows never store approvals.** Every replay, and every set in a bulk run, asks again for each consequential step | `workflow-schema.js`, `workflow-runner.js`, extension | No |
| **Sensitive fields** (passwords, one-time codes, card numbers, IDs) are never typed | Extension | No |
| A refused sensitive fill **starts a hand-off**: the agent is locked out exactly as by `task_pause`, the tab comes to the front, the field is focused and ringed, and a **Your turn** card with a **Done** button is drawn on the page (plus the side panel and a Chrome notification) | Extension (`field_fill` → `beginHandoff`, `src/engine/handoff.ts`) | **No.** The instruction and the wording are the extension's; the agent only gets `needs_user`, a `pauseId` and what to do next |
| The page **Done** button hands control back on the same code path as the side panel's button, and is taken only from a **trusted click** by the person, from the tab of the session whose hand-off is open | `src/engine/handoff.ts` + service worker | **No.** It is out of the tab order, so an agent's own Tab + Enter cannot press it; a script's `click()` is ignored |
| A hand-off **survives navigation**: if the person submits a login form, the prompt is drawn again on the new document while the hand-off is still open | Service worker (`chrome.tabs.onUpdated`) | No |
| The **Stop** button drawn on the page is taken only from a **trusted click** (`event.isTrusted`) by the person, from the tab the session is acting on, and then hands that tab back exactly like the side panel's control switch | Page engine (`src/engine/indicator.ts`) + service worker | **No.** A script's `click()` is ignored whatever it is called on, and the button has no role and no tab stop, so no snapshot, target matcher or key press can reach it |
| **Ambiguous targets are refused** and nothing is clicked | Engine | No |
| A **missed postcondition** on a consequential click says *"Do NOT click again"* and is never retried automatically | Action layer | No |
| **Origin allowlist** (`BROWSERZAP_ALLOWED_ORIGINS`, and per-workflow origins) | Extension | No |
| MCP tool **annotations** mark `element_click`, `browser_press_key`, `workflow_run` and `workflow_delete` as potentially destructive, so MCP clients can add their own confirmation | MCP server | Client's choice |

**Known limit:** risk is classified from the control's name and form method. A button named "Go" that actually pays is
classified as reversible. Use the origin allowlist and review workflows for high-stakes sites (SECURITY.md T-04).

## 3a. The hand-off: how "the user does it" actually reaches the person

A refusal is only honest if the person is told. A refused sensitive fill and `task_pause` start the *same*
hand-off:

- the session's control mode becomes `user`, and every action except `task_resume` is refused with
  `USER_ACTION_REQUIRED` until it ends;
- the session tab is brought to the front, the field that needs the person is focused, and a pulsing ring marks it;
- a **Your turn** card on the page carries the reason and a **Done** button, and the same words appear in
  the side panel and in a Chrome notification;
- the wording names the *kind* of field ("your password", "your one-time code", "your card number") and
  never anything typed — the extension does not read the field, log it, or send it to the agent;
- **Done** (or the side panel's **Hand back to AI**) wakes the agent's `task_resume`, which then re-observes
  the page and reports what changed — that the field is now filled (true/false, never the content) and
  whether the page navigated;
- because a login redirect replaces the document, the prompt is drawn again on the new page while the
  hand-off is still open.

## 4. What we tell users (product copy)

Use this wording in the README, the extension listing and the Pro checkout:

> BrowserZap lets the AI agent you choose operate your own browser. You stay in charge: BrowserZap asks you before anything
> that submits, sends, pays or deletes, and never types passwords. When only you can do a step, the page itself tells you
> so — the field is highlighted and a **Your turn** prompt with a **Done** button appears in the tab. The agent and its AI
> provider decide what to do; you decide whether consequential steps happen; BrowserZap does exactly the step that was
> approved, or stops and tells you why. Review what you approve. BrowserZap is provided as is, without warranty.

## 5. For bulk and repeated automation (see design/RECORD_ONCE_REPLAY_MANY.md)

Running one recorded task across many sites multiplies the effect of a mistake. Therefore:

- Destructive steps are **never batch-approved**: one approval per step per site, shown with the site's origin.
- A run **stops at the first site** where anything does not verify, and reports which sites are done.
- Workflows that contain destructive steps are labelled as such when saved and listed (planned with the feature).
- Users are told, before a bulk run starts, how many sites and how many consequential steps it involves (planned).
