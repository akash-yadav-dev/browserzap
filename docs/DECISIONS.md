# Decisions that are easy to undo by accident

Short records of choices that look odd out of context, or that another change could quietly reverse. Each says what
was decided, why, and what not to do. Larger design decisions stay in `docs/ADR/`. Code that depends on one of these
cites its id (e.g. `D-0.8-3`) in a comment.

## D-0.8-1 · No cap on saved workflows during early access (2026-11-03, owner)

`FREE_LIMITS` in `bridge-server/entitlements.js` is empty: the free plan saves any number of workflows. The website
promises that every shipped feature is free during early access (`SITE.earlyAccess` in `web/lib/site.ts`).

- Do not reintroduce a limit without the website saying so first; the promise is public.
- The limit mechanism (`limits.workflows`, `proGate('workflow.unlimited')`) stays, so a cap can return in one line.
- Bulk, background and history features are still Pro (`FEATURE_REQUIRES_PRO`): they ship in `@browserzap/pro`, which
  is not distributed, so the free package does not contain them. That is "planned", not "taken away".

## D-0.8-2 · Two-way chat ships in 0.8 and every message is addressed (2026-11-03, owner)

`chat_reply` and `feedback_wait` are ordinary tools (no `BROWSERZAP_EXPERIMENTAL`). The 2026-11-02 "chat is Pro" plan
is on hold with the rest of Pro (D-0.8-1).

- A message or note batch carries `session`: the agent session that owned the panel's tab when it was sent (null when
  no agent owned it). `feedback_get`, `feedback_list`, `feedback_wait` and the "call feedback_get" reminder only see
  this session's batches plus unaddressed ones. Do not drop the filter: with two agents connected, one would read the
  other's messages.
- A reply (`chat_reply`) is logged against the tab the person last wrote from (`session.chatTabId`), so it shows in
  that tab group's panel.
- `feedback_wait` is a bounded poll of the local folder (ADR-007), at most 300 s per call, with progress. It is not a
  push channel; do not add a socket from the MCP server to the panel for it.

## D-0.8-3 · Choosing a tab, radio or option never needs approval because of its label (2026-11-03)

`riskOf` (`src/engine/entries.ts`) returns `reversible` for `tab`, `radio`, `option` and `menuitemradio` roles and for a
`<label>` of a radio: selecting one of several choices is not an action, whatever its words ("Approve", "Delete my data").

- Checkboxes and switches are **not** exempt: "I accept the terms", "Share my data" are consents and keep the word
  rules (`scenarios.e2e.mjs` pins both sides with `fixtures/site/choices.html`).
- Buttons and links keep the word rules even when they toggle (`aria-pressed`): the page cannot prove a toggle is harmless.

## D-0.8-4 · Profile names are stored per install, on disk (2026-11-03)

`bridge-server/profile-labels.js` keeps `install id → label` in `<config dir>/profiles.json`. An unnamed profile gets
"Profile N" once and keeps it across reconnects and bridge restarts; a named install takes no number (clearing
its name gives it the next one); a rename or a clear changes only that install.

- The old counter lived in the bridge process, so every bridge restart (now automatic, B-10) renumbered profiles in
  connect order. Do not go back to an in-memory counter.
- Tests that pass their own `secret` keep names in memory unless they pass `profileLabelsFile`.

## D-0.8-5 · 0.8.0 is a public release (2026-11-03, owner)

The 2026-11-02 plan made 0.8.x internal only. 0.8.0 ships to the store and npm instead, because it carries the fix for
the panel stuck on "Connecting…" and the bridge that did not come back after an extension update — both hit every
public 0.7.0 user. Feature folders (M1–M8, `docs/design/FEATURE_MODULES.md`) move to 0.9, before 1.0.

## D-0.8-6 · The website stays on the store's version until the store publishes (2026-11-03)

`web/lib/site.ts` (`version`, `tools`) describes what users can install. It changes to 0.8.0 only after the Chrome Web
Store shows 0.8.0 Published; `npm run release:public` fails until it does, on purpose.
