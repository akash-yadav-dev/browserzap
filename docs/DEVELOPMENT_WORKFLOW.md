# Development workflow — branches, pull requests, verification

**Applies from:** 2026-10-22 · Agents working on this repository must follow it (see AGENTS.md).

## 1. Branches

- `main` holds what is public (or about to be). It must always pass the full verification below.
- **`release/<minor>`** (e.g. `release/0.8`) collects an internal release (docs/RELEASE_CHECKLIST.md). Work for it
  branches off `release/<minor>` and merges back into it; it reaches `main` in one pull request when the release goes
  public. These two are the only long-lived branches.
- **Every phase, feature or fix gets its own branch** off `main` (public work) or off `release/<minor>` (internal
  work). Nothing is committed straight to `main` or a release branch.

| Kind | Name |
|---|---|
| Feature or phase | `feature/<short-name>`, e.g. `feature/site-lists`, `feature/phase-6-packaging` |
| Fix | `fix/<short-name>` |
| Docs only | `docs/<short-name>` |

- One branch, one purpose. Unrelated changes found along the way get their own branch.

### Keeping branches and folders from piling up (owner rule 2026-11-02)

- **A merged branch is deleted, on GitHub and locally.** GitHub does it on merge ("Automatically delete head
  branches" is on); locally run `git fetch --prune` and `git branch -d <branch>` (never `-D` on a branch that is not
  merged).
- **One worktree per active branch, removed when the branch merges:** `git worktree remove <folder>` (without
  `--force`: git refuses when something is not saved). Agents put worktrees under `D:/projects/bz-wt/<name>` and delete that folder when the last one is removed, never
  next to the repository.
- **Batch pushes for an internal release.** Every push to a branch with an open pull request runs CI and spends the
  owner's free minutes. Commit locally while working; push and open the pull request once, when the branch is
  verified locally; push fixes in one go. An internal release is pushed together, not branch by branch.
- **Before deleting anything in bulk, keep a bundle:** `git bundle create artifacts/backups/all-branches-<date>.bundle --all` (inside the repo; `artifacts/` is ignored)
  (restores any branch with `git fetch <bundle> <branch>:<branch>`).
- Commits are small, reviewable steps with plain messages ("Wait for late targets by polling…"), authored by the
  repository owner. **No AI or agent attribution** in commits, PR titles or PR bodies.

## 2. Before opening a pull request

```cmd
npm run verify                 :: lint (8 invariants) + typecheck + unit/integration tests
npm run build
npm run build:e2e              :: the test build (four long timers at 2–5 s; never shipped)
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

## 4. Secrets and contributions

Outside changes require review by @akash-yadav-dev. See [Contributing](../CONTRIBUTING.md).

- Keep tokens, signing keys, private data and environment files out of Git.

- `artifacts/` is generated and git-ignored; regenerate it with the commands in AGENTS.md.

## 5. Dependency updates and the lockfile

- **Never resolve a `package-lock.json` conflict by hand**, GitHub's web editor included. One such merge left invalid JSON
  and `npm ci` failed on every runner (#116).
- On a Dependabot pull request, comment `@dependabot rebase`. If the branch has commits of its own, use
  `@dependabot recreate`, which replaces them.
- On your own branch: `git checkout origin/main -- package-lock.json`, then `npm install --package-lock-only`, then `npm ci`.
- For a build-tool update, compare the sha256 of `npm run package:store` with the one from `main`'s latest *Store package*
  run. The same hash means the extension did not change.
- A package bundled into the extension must be in `BUNDLED_PACKAGES` (`webpack.config.js`) so its licence ships too.
