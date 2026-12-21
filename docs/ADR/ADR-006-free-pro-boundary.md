# ADR-006 — Free/Pro boundary, licensing and where enforcement lives

**Status:** Accepted — implemented in 0.3.0 (local licensing); hosted parts deferred
**Date:** 2026-10-22

---

## Context

BrowserZap started as one free tool. It will also be sold as a monthly Pro subscription. The plan (§10, Phase 8) sets
the rules: keep the core open source and useful; never paywall safety; implement entitlements without collecting page
contents; keep working when the licence service is down, within a grace policy.

Two facts shape the design:

1. The core is **MIT and runs locally**. Any check in open code can be removed by anyone who wants to.
2. The product's strongest promise is that **page data never leaves the machine through BrowserZap**, and that the
   extension makes no network request of its own.

## Revision 2026-10-23: proprietary, not open source

The owner decided BrowserZap is **not open source**: the whole product (core and Pro) is proprietary under `LICENSE`,
with a Free plan and a paid Pro plan, and the repository stays private. The core features stay free on the Free plan,
but plans, limits and prices may change with notice; nothing is promised as "free forever".

- Legal basis: the upstream (Open Browser Control) is MIT, which permits a closed, proprietary derivative provided its
  copyright and permission notice ship with every copy (`LICENSE-UPSTREAM`, `THIRD_PARTY_NOTICES.md`).
- Unchanged: the free/Pro *boundary* below (what is free, what is Pro, never paywalling safety), offline licences, and
  the packaging rule that `pro/` never ships in a Free build (INV-8).
- Changed: wording of "open core" / "MIT core" everywhere; `package.json` `license` is `SEE LICENSE IN LICENSE`;
  the website and terms describe a proprietary Free plan.
- Accepted risk, as before: a determined user can strip a local check; the licence forbids it.

The text below is the original decision; read "core" for "open core" and "Free plan" for "MIT".

## Decision

### Open core plus a separate Pro package

| Layer | Licence | Holds |
|---|---|---|
| Core (`bridge-server/`, `src/`) | MIT | All browser tools, safety, free workflows, **entitlement verification**, the public Pro tool schemas, the `FEATURE_REQUIRES_PRO` gate |
| `@browserzap/pro` (`pro/`) | Proprietary | Implementations of history, bulk runs and reports; the licence issuer |

The Pro tool *schemas* are in the public contract, so agents can discover them and get a precise
`FEATURE_REQUIRES_PRO` instead of a missing tool. The *implementations* ship separately. The core loads
`@browserzap/pro` if it is installed and calls it only when the licence grants the feature.

### Offline, signed licences with a grace period

Ed25519-signed tokens, verified locally against public keys in `entitlements.js`, with a key id for rotation. A
token carries a plan, an optional feature subset and a paid-through date. Pro stays on for 14 days past expiry, then
the install falls back to free. Expiry never deletes anything.

Rejected alternatives:

- **Online check on every call:** breaks offline use, adds latency and an outage dependency, and would be BrowserZap's
  first outbound call.
- **Machine-locked licences:** high support cost for little protection in open-source software.
- **Gating inside the extension:** would add licence logic and potentially network calls to the component that sees
  the user's pages. INV-7 now forbids both.

### Enforcement lives in the MCP server

`proGate()` in `workflow-service.js` is the single place a feature is allowed or refused. The free workflow limit
(10 saved) is enforced only when saving a *new* name, so a lapsed subscriber keeps using what they already have.

### What is never gated

Every browser tool; every safety rule (approvals, sensitive fields, CAPTCHA/MFA, ambiguity, origin allowlist); honest
errors; listing, viewing, running and deleting saved workflows. A Pro request takes the same safety path as a free one.

## Consequences

- Casual sharing is prevented, determined bypass is not. The defence for the long term is server-backed Pro value
  (sync, team policy, hosted AI) that a local edit cannot unlock.
- The signing private key is now a critical secret. See docs/PRO.md §4 for storage, backup and rotation.
- `pro/` must move to a private repository before the core is published (lint INV-8 already keeps it out of the npm
  package).
- Privacy docs now cover a licence file, workflow files and run reports, all local.

## Later (designed, not built)

- **Automatic refresh:** the bridge asks the licence service for a fresh token near expiry. It sends only the
  current token and a version string, over HTTPS, from the Node process, with a documented opt-out. Off by default
  until the privacy docs and Web Store disclosures are updated.
- **Hosted features** get their own ADR (data minimisation, encryption, consent).

## Revisit condition

Revisit when automatic refresh or any hosted feature is built, or if pilot data shows the free/Pro split is wrong
(for example, history matters more to free users than expected).
