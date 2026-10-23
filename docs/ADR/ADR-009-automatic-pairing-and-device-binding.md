# ADR-009 — Automatic pairing, device binding, and the licence UI in the extension

**Status:** Accepted — implemented 2026-10-23
**Supersedes part of:** ADR-006 (the blanket ban on licence logic in `src/`)
**Date:** 2026-10-23

---

## Context

Three problems, all created by the same assumption — that licensing lives entirely
outside the extension:

1. **Pairing was the only manual step in the product.** The user had to run
   `npm run bridge -- --print-token`, copy 64 hex characters, open the side panel,
   and paste them. Everything else already worked automatically: the extension polls
   the bridge every two seconds, and the bridge generates its own secret.
2. **A paying customer had no way to activate.** `--license <token>` is a CLI command.
   There was no licence field, plan badge or upgrade path in the side panel at all.
3. **A token could be copied between machines** with nothing to stop it, because the
   only claim in the payload was the expiry date.

## Decision

### 1. The extension may ask to pair itself

On a fresh install the extension sends `hello` with `pair: true` and no token. The
bridge accepts it **only** when one of these holds (`bridge-server/pairing.js`):

- this exact Chrome profile has paired before, or
- **no** profile has ever paired on this install, or
- a pairing window is open (`npm run bridge -- --pair`, 5 minutes).

It then hands the install token back in a single `{ event: "paired" }` frame, which the
extension stores where a pasted token used to go. Pairing is recorded per instance id.

### 2. Every install has an identity, created automatically

`bridge-server/device.js` writes `<config dir>/device.json` (`0600`) on first use:
a random 128-bit id and a timestamp. No user action. The side panel shows a short form
(`a1b2…9f3c`) because a buyer has to be able to quote it.

### 3. A licence can be bound to one install

The token payload may carry `"device": "<install id>"`. If it does, any other install
resolves to the free plan with `licenseStatus: "wrong_device"` and a reason the panel
shows. This needs no network call, so it does not weaken the offline promise.
Tokens without the claim keep working everywhere — binding is opt-in per customer.

### 4. The side panel may display and submit a licence, but not verify one

The panel shows plan, status and expiry, and posts a token through the existing
`panel_request` channel. It verifies nothing, stores nothing, and reaches no network:
the token goes straight to the bridge, which writes it `0600` and re-checks it on every
call. Activation of a token bound to another install is refused and the token is not kept.

### 5. INV-7 is narrowed, not removed

`scripts/lint.mjs` still forbids `fetch`, `XMLHttpRequest`, `sendBeacon`, `EventSource`
and extra `WebSocket`s anywhere in `src/`. The word-ban on "licence" now exempts
`src/sidepanel/` only, because that directory is the one place that must render plan
state. Enforcement — `verifyLicense`, `activateLicense`, the public keys — remains
in `bridge-server/entitlements.js` and appears nowhere in the extension.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Extension reads `bridge-secret` from disk | Extensions have no filesystem access. Impossible |
| Bridge serves the secret on an unauthenticated loopback HTTP endpoint | Open forever, not just at first run. Any local page script could claim the bridge |
| **Native messaging host** | The correct long-term answer: Chrome hands the extension a real OS-level channel. Needs an installer to register the host manifest and registry key, which does not exist yet. Revisit when there is one |
| Keep pasting the token | It is the single biggest setup failure, and it blocks a consumer-grade install |
| New plan name for lifetime tiers | `PLAN_FEATURES` accepts only `free` and `pro`; a new name is a change to code users already have. Lifetime is `plan: "pro"` + a far-future `exp` |

## Consequences

- **A trust-on-first-use window now exists on a fresh install.** Between installing the
  bridge and the first extension pairing, a local process running as the same user could
  claim the bridge. That process can already read `bridge-secret` from the same folder,
  so the marginal risk is small — but it is real and it is recorded as **T-14** in
  `docs/SECURITY.md`.
- After one profile has paired, the door is shut: a second profile needs `--pair` or the
  token. Multi-profile pairing is one command, not a copy-paste.
- A determined user can still patch the local check. Device binding raises the effort
  for sharing; it does not make bypass impossible. ADR-006's conclusion stands.
- `device.json` joins the local files listed in `PRIVACY.md`. It never leaves the machine.

## Revisit condition

Replace the trust-on-first-use window with native messaging as soon as there is an
installer to register a messaging host.
