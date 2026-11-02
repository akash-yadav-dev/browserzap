# ADR-001 — Upstream base and fork strategy

**Status:** Proposed — **pending owner approval** (blocking decision B1)
**Date:** 2026-10-16
**Deciders:** project owner, lead engineer
**Evidence:** `docs/archive/REPOSITORY_AUDIT.md`, `docs/DEPENDENCY_AND_LICENSE_AUDIT.md`

---

## Context

The product requires a bridge that drives the user's *already-running* browser session. That is a
hard requirement, and it eliminates whole categories of tooling: anything that launches its own
browser, and anything that needs a `--remote-debugging-port` on a default-profile Chrome ≥136.

Four candidate bases were evaluated against real files, not marketing copy:

| Candidate | Licence | Same-session? | Forkable? | Verdict |
|---|---|---|---|---|
| `smankoo/open-browser-control` @ `4e6c262` | MIT | **Yes** — `chrome.debugger` (CDP) on the live tab | Yes, verified by a real clone + build | **Chosen** |
| `BrowserMCP/mcp` | Apache-2.0 | Yes (extension) | **No in practice** — its own README states it cannot be built standalone (monorepo-internal `utils`/`types`) | Rejected |
| `eyalzh/browser-control-mcp` | MIT | Yes, but Firefox-first | Yes | Rejected — Firefox is out of scope for a Chrome-first Windows MVP |
| `kierandrewett/browser-control-mcp` | **No licence** | — | No — all rights reserved | Rejected — must never be vendored |

Upstream's weaknesses are known and enumerated (SEC-01 critical unauthenticated 0.0.0.0 bind,
SEC-02 `execute_js`, a vulnerable `ws`, Unix-only build scripts, no tests). They are all **fixable
in our own tree**, and the total code volume is small (one runtime dependency; ~86 KiB of
first-party extension source).

## Decision

**Hard-fork upstream, pinned to a specific commit, and own the codebase.**

- Pin to `4e6c2622447f8cbe57aba25e5f5b010e72e1ec74` (tag `v0.2.0`). Never track `main` implicitly.
- Rebrand and rename the package to BrowserZap; keep the upstream MIT notice in the tree **and** in the
  shipped bundle (`THIRD_PARTY_NOTICES.md`).
- Land the seven Phase-1 hardening changes (architecture §11) as the very first commits, before any
  feature work.
- Track upstream as a read-only remote for cherry-picking security fixes. A quarterly review decides
  whether any upstream change is still worth pulling; assume it is not, and budget accordingly.
- Replace upstream's assets: the icon set has **no stated licence**, so BrowserZap ships its own.

## Alternatives considered

1. **Vendor only `bridge-server/` and write our own extension.** Rejected: we would re-implement the
   CDP action layer for no gain, and the extension is the harder half.
2. **Depend on upstream as an npm package and patch it.** Rejected: the changes needed are invasive
   (bind, auth, tool surface removal, script replacement); a patch-layer would be more fragile than a
   fork and would hide the delta.
3. **Build on Playwright MCP with `--extension`.** Kept as a *test-tooling* option, rejected as the
   product base: it would make a large third-party MCP server the user-facing surface, and its
   session story is not the one we need to own.
4. **Clean-room rewrite.** Rejected on cost: the plan explicitly wants a fast, safe foundation, and
   MIT already gives us what a rewrite would.

## Consequences

**Positive:** we control the security-critical path; the audit surface is tiny (one runtime
dependency); the delta from upstream is small enough to document precisely.

**Negative:** we inherit a project with no tests, no lint, no health check and a single maintainer
who has not shipped since April 2026. **BrowserZap owns the test suite, the lint config and the
release process from day one** — none of that comes for free.

**Risk accepted:** the upstream project may be abandoned. Mitigation is the hard pin plus a
documented fork delta, not optimism.

## Revisit condition

Revisit if (a) upstream ships a materially better security posture we can rebase onto cheaply, or
(b) the fork delta grows so large that upstream updates stop being mergeable at all.
