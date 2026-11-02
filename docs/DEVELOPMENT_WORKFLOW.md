# Development workflow — branches, pull requests, verification

**Applies from:** 2026-10-22 · Agents working on this repository must follow it (see AGENTS.md).

## 1. Branches

- `main` is the only long-lived branch. It must always pass the full verification below.
- **Every phase, feature or fix gets its own branch off the latest `main`.** Nothing is committed straight to `main`.

| Kind | Name |
|---|---|
| Feature or phase | `feature/<short-name>`, e.g. `feature/site-lists`, `feature/phase-6-packaging` |
| Fix | `fix/<short-name>` |
| Docs only | `docs/<short-name>` |

- One branch, one purpose. Unrelated changes found along the way get their own branch.
- Commits are small, reviewable steps with plain messages ("Wait for late targets by polling…"), authored by the
  repository owner. **No AI or agent attribution** in commits, PR titles or PR bodies.

## 2. Before opening a pull request

```cmd
npm run verify                 :: lint (8 invariants) + typecheck + unit/integration tests
npm run build
npm run build:e2e              :: the test build (three long timers at 2–3 s; never shipped)
npm run test:e2e               :: real Chromium: scenarios, stress, workflows, duplicates, slow sites (docs/TESTING.md)
npm run demo                   :: headed: required after any change to clicking, keys, tabs or waiting
npm run audit && npm run license:scan
```

When the change touches the tool surface, also run `npm run test:clients` (real MCP clients; spends model calls) and,
for targeting changes, `npm run compare:duplicates`.

Update the docs in the same branch: `docs/STATUS.md` (status, defect log, pending), the feature's own doc,
`docs/TOOL_CONTRACT.md` for tool changes, `docs/TESTING.md` for test counts, and `README.md` / `AGENTS.md` when
commands or counts change.

## 3. Pull request

- Title: what the change does, in plain words.
- Body: **Summary** (what and why), **Changes** (by area), **Verification** (each command above and its result, with
  counts), **Docs updated**, **Not done / follow-ups**. Say plainly if something was skipped.
- Merge into `main` only when verification passed on the final commit. Prefer a merge commit, which keeps the
  reviewable steps.
- Delete the branch after merging.

## 4. Secrets and private code

- Never commit the licence signing key (`%USERPROFILE%\.browserzap-licensing\`), pairing tokens, licence tokens or `.env`
  files.
- `pro/` is proprietary. It must move to a private repository before the core repository is made public
  (docs/PRO.md §5).
- `artifacts/` is generated and git-ignored; regenerate it with the commands in AGENTS.md.
