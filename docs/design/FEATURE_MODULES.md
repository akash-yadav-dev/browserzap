# Feature modules — one folder per feature (design, 2026-11-02)

**Status:** plan, owner request 2026-11-02. To be done step by step from 0.8 (internal) onward; no behaviour change.

## Why

BrowserZap is about to grow sideways: two-way chat, a listener, and later "explain this", "copy this", "find
inspiration", form filling from notes, interactive sessions with the agent on a page element. Today one feature is
spread over four places, and three shared files act as switchboards that every feature edits:

| Shared file | Lines (2026-11-02) | What every feature adds there |
|---|---|---|
| `src/background/service-worker.ts` | 1,722 (1,313 after phase 6f: the profile probe, hand-off, session store, tab bookkeeping and the message switch now live in their own files under `src/background/`; the `case` list is `runtime-messages.ts`) | a `case` in the panel message switch, an `if (message.action === …)` branch, state in `getState()` |
| `bridge-server/mcp-server.js` | 1,425 | a branch in `callToolWith`, a local tool handler, summary text |
| `src/actions/browser-actions.ts` | 1,075 (256 after phase 6e: the handlers now live in `src/actions/{interact,forms,keyboard,…}.ts`) | a handler in `HANDLERS` and its helpers |
| `bridge-server/tools.js` | 844 | the schema, the annotation, the tool → action entry |

Comment mode, for example, lives in `src/engine/comment.ts`, `src/background/comment-mode.ts`, the panel's
`Dock.tsx`, `bridge-server/feedback.js`, plus edits in all four switchboards. Two people (or two agents) adding two
features collide in the same files, and a change for one feature can break another.

## The target

```
src/
  core/                    shared kernel: protocol types, limits, the bridge client, engine-client, polling,
                           results, logging, the feature registry
  features/
    targeting/             snapshot, matching, names, visibility, clickable (engine) + inspect/click/fill/select
    approvals/             approval rules, the on-page card, the panel card
    handoff/               pause/resume, "Your turn", Done
    tabs/                  session tabs, groups, the per-tab panel, sharing a tab, release on close
    comments/              Point at page: engine picker, background state, panel notes, bridge feedback store
    workflows/             recorder, runner, resolvers, the Workflows tab
    devtools/              console and network buffers
    files/                 upload and downloads
    chat/                  (0.8) message box, chat_reply, the listener
    <next feature>/
  panel/                   the shell only: header, tabs, layout; features fill named slots
bridge-server/
  core/                    server, MCP stdio + envelope, tool registry + validator, limits, session log
  features/<same names>/   each feature's tool schemas, handlers, storage
```

Each feature folder holds **everything** for that feature, on every side it touches:

```
features/comments/
  index.ts            the feature's manifest (below) — the only file the core imports
  engine.ts           page-side code (runs in the isolated world)
  background.ts       service-worker side: state, messages
  panel/PageNotes.tsx panel UI for its slot
  README.md           what it does, its rules, its tests
  comments.test.mjs   unit tests; e2e/comments.e2e.mjs for the browser
```

### The manifest: features plug in, the core never grows

```ts
export const comments: Feature = {
  id: 'comments',
  actions: { comment_start, comment_stop, … },        // panel → background messages it answers
  agentActions: { },                                  // extension actions (none for comments)
  engineOps: { commentStart, commentStop, … },        // page-engine operations
  state: () => ({ comments: view() }),                // its part of the panel state
  panelSlots: { composer: PageNotes, composerButtons: [PointAtPage] },
  onTabRemoved, onPanelClosed,                        // lifecycle hooks the core calls
};
```

The service worker, the page engine, the panel and the MCP server each **loop over the registered features** instead of
holding a switch. Adding a feature = a new folder + one line in `src/features/index.ts` (and
`bridge-server/features/index.js`). Removing one = deleting its folder and that line.

### Rules (enforced, not just written down)

1. **A feature imports only `core/` and its own folder.** Features talk to each other through core events
   (`tab:released`, `session:ended`, `approval:decided`), never by importing each other. A new lint invariant
   (INV-9) fails the build on a cross-feature import.
2. **Shared code moves into `core/` only when two features need it**, with its own tests.
3. **The safety rules stay in the core**, not in features: approvals, sensitive-field refusal, origin allowlists,
   the never-repeat-a-consequential-step rule, loopback + authentication. A feature cannot bypass them because it
   never sees the raw action path, only the core's guarded entry points.
4. **Each feature has a switch** (the 0.7 `features.ts` pattern, generalised): a feature
   can be built and tested internally while it is off in a public build.
5. **Each feature has its own tests and its own E2E file**, so the test lanes can run "only what changed".

## Migration — small, behaviour-preserving steps

No big-bang rewrite. Every step is one pull request into the current release branch, keeps the tool contract and the
wire protocol unchanged, and passes `npm run verify` and the E2E lane for what it touched.

| Step | What | Why first |
|---|---|---|
| M1 | `core/` registry + manifest type; the four switchboards learn to call registered features **alongside** their existing code | nothing moves yet; proves the seam |
| M2 | Move **comments** (newest, most self-contained) | template for the rest |
| M3 | Move **chat** (0.8 work goes straight into a feature folder) | new work never lands in a switchboard |
| M4 | **devtools**, **files** | small, few cross-links |
| M5 | **approvals**, **handoff** | safety-critical: their rules stay in core, only UI and wiring move |
| M6 | **workflows** (bridge side is the largest: `workflows.js` 1,446 lines) | split runner / recorder / store — done on the bridge side: `workflow-{schema,store,runner,history,recorder}.js` |
| M7 | **tabs**, **targeting**; the switchboards shrink to the core | last, because everything depends on them |
| M8 | INV-9 lint: no cross-feature imports; a test that every feature has a README and tests | locks the shape in |

After M8 a new idea ("explain this element") is: copy a small feature folder, fill its manifest, add a panel slot
button, add one tool on the bridge side, write its tests. Nothing else changes.

## Not changing

The product's behaviour, the 34 public tools and their schemas, protocol 4, the security invariants, the store
permissions, the file locations users rely on (config folder, logs, feedback, workflows).
