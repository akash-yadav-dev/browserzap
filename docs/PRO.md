# BrowserZap Pro — plans, licensing and operations

**Since:** 0.3.0 · **Decision record:** [ADR-006](ADR/ADR-006-free-pro-boundary.md) · **Code:** `bridge-server/entitlements.js`
(core), `pro/` (`@browserzap/pro`); both proprietary (LICENSE) · **Tests:** `tests/entitlements.test.mjs`, `tests/workflows-mcp.test.mjs`,
`tests/e2e/workflows.e2e.mjs`

---

## 1. Plans

| | Free plan | Pro |
|---|---|---|
| Every browser tool (inspect, navigate, click, fill, select, wait, keys, scroll, screenshot, tabs) | ✓ | ✓ |
| Safety: exact matching, approvals, sensitive-field refusal, CAPTCHA/MFA handoff, origin allowlist, honest errors | ✓ | ✓ |
| Record, save, list, run, delete workflows | ✓ (up to 10 saved) | ✓ unlimited |
| Workflow version history, run an old version, restore (`workflow.history`) | — | ✓ |
| Bulk runs: one workflow over up to 50 parameter sets per call, unattended, with a batch report of what needs attention (`workflow.bulk`, WORKFLOWS.md §5a) | — | ✓ |
| Background runs (`background: true`, `workflow_status`), re-run failed, "Run for many" in the side panel and `browserzap run --params` with more than one row (all `workflow.bulk`, WORKFLOWS.md §5b) | — | ✓ |
| Local run reports (`workflow.reports`) | — | ✓ |
| More than 10 saved workflows (`workflow.unlimited`) | — | ✓ |

**Never paywalled:** any safety check, basic local control, honest failure reporting, or access to data the user
already saved. Optional steps (`onFail: "skip"`), the failure screenshot and the retry after a dropped connection
apply to every run, free or Pro: they are reliability and diagnosis, not features. When a licence lapses, nothing is deleted. Saved workflows (all of them, even beyond 10) still list,
show, run and delete; only Pro-only actions stop, and history and reports stay on disk.

**Pricing hypothesis (from the plan, still to be validated):** $8–12 / month for Pro. Test it with a paid pilot
before building more billing (plan §10, milestone M20).

## 2. For users

```cmd
node bridge-server\index.js --license <token>     :: activate (verified before it is saved)
node bridge-server\index.js --license-status      :: plan, expiry, features
node bridge-server\index.js --license-remove      :: back to free
npm run health                                     :: includes a "Plan and licence" line
```

`browser_status` reports `evidence.plan` (`plan`, `licenseStatus`, `features`, `limits`, `expiresAt`, `notice`,
`proPackage`). The licence is re-read on every call, so activation takes effect immediately.

Pro needs two things: a licence **and** the `@browserzap/pro` package. In this repository the package is the `pro/`
folder, which the core finds automatically. A customer install gets it as a separate private package next to
BrowserZap (see §5).

When a Pro feature is used without them, the tool returns `FEATURE_REQUIRES_PRO` (state `needs_user`) with the
feature name and the plan. Nothing is done, and the agent is told to explain this to the user.

## 3. Licence tokens

```
browserzap-lic-1.<base64url(JSON payload)>.<base64url(Ed25519 signature over "browserzap-lic-1.<payload>")>

payload = { "v": 1, "kid": "k1", "lid": "lic_0001", "plan": "pro",
            "features": [...optional subset...], "iat": <epoch s>, "exp": <epoch s> }
```

- **Verified offline** against `TRUSTED_KEYS` in `bridge-server/entitlements.js`. No network call, ever; the licence
  service never sees page content, URLs or workflows.
- **Status:** `valid` until `exp`; `grace` for **14 days** after `exp` (Pro stays on, with a renewal notice); then
  `expired` (free plan). Forged, tampered or unknown-key tokens are `invalid` and are never written to disk.
- **`lid` is not an email.** It is visible to the user and appears in `--license-status`. Keep the mapping
  `lid → customer` in your billing system.
- **Stored** at `<config dir>\license` (0600), next to the bridge secret, and never logged.

## 4. Issuing licences (seller side)

The signing key was generated on 2026-10-22 and lives **outside the repository**:

```
%USERPROFILE%\.browserzap-licensing\signing-key-k1.pem     (Ed25519, PKCS#8)
```

> **Back it up now, encrypted:** `node pro/scripts/backup-signing-key.mjs --out <file on a USB drive or in your
> password manager>`. It asks for a passphrase (12+ characters), writes an scrypt + AES-256-GCM encrypted file,
> and verifies that it decrypts to the key BrowserZap trusts. Restore with `--restore <file>` (never overwrites).
> The key is never printed.
>
> **Back this file up somewhere safe and private (password manager or offline storage).** Anyone with it can mint
> Pro licences; losing it means rotating keys (below) and reissuing every customer licence. Never commit it, paste it
> into a chat, or copy it to a shared drive.

```cmd
node pro\scripts\issue-license.mjs --id lic_0001 --days 31
node pro\scripts\issue-license.mjs --id lic_0002 --until 2027-01-31
node pro\scripts\issue-license.mjs --id lic_0003 --days 31 --features workflow.history,workflow.reports
```

The script prints only the token, so it can be piped. Before printing, it checks that the token verifies against the
keys the product trusts, so a wrong `--key` or `--kid` is caught by you rather than by a customer.

### Monthly subscriptions

Issue each token for the paid period (e.g. `--days 31`) and issue a new one on every successful renewal. The 14-day
grace period absorbs late renewals and webhook delays. Today the customer pastes the new token; automatic refresh
(the bridge fetching a fresh token) is the next step and is designed in ADR-006 §"Later".

### Automating payment → licence

Use a **merchant of record** (Paddle or Lemon Squeezy) rather than raw Stripe at first. They collect payment,
handle sales tax and VAT worldwide and send receipts, which matters when selling internationally. The flow:

1. The checkout page sells "BrowserZap Pro — monthly".
2. On `subscription_created` / `subscription_payment_success`, the provider calls your webhook (a small serverless
   function).
3. The webhook verifies the provider's signature, then signs a token exactly as `issue-license.mjs` does
   (`--days 31`, `lid` = your subscription id), and emails it or shows it on a "your licence" page.
4. On cancellation, do nothing: the token simply expires, and the grace period follows.

The webhook is the only place the signing key leaves your machine. Store it in the platform's secret store (for
example a Vercel environment variable), never in code.

### Rotating the signing key

1. Generate a new key: `k2`. Add its **public** key to `TRUSTED_KEYS` and release.
2. Issue new licences with `--kid k2 --key <k2.pem>`.
3. Remove `k1` from `TRUSTED_KEYS` only once every `k1` licence has expired (plus grace).

If a private key leaks: remove its `kid` at once in a release, and reissue affected customers with the new key.

## 5. Packaging and distribution

| Package | Licence | Contents | Where |
|---|---|---|---|
| `browserzap` (core) | Proprietary (`LICENSE`; Free plan) | `bridge-server/`, `extension/`, docs | Private repository; distributed as builds and the Chrome Web Store listing |
| `@browserzap/pro` | Proprietary (`UNLICENSED`, Pro licence) | `pro/index.js` and the issuer script | **Private** registry or download for customers |

- `package.json` `files` excludes `pro/`, and lint invariant **INV-8** fails the build if it is ever added.
- The repository stays **private** (licensing decision 2026-10-23, ADR-006). `pro/` lives here so everything builds and
  tests in one place, and stays a separate package so Pro code is never in a Free build. The core loads
  `@browserzap/pro` from `node_modules` first, then `../pro`.
- Customers install `@browserzap/pro` from a private npm scope (or a tarball you send), next to the core.

## 6. How enforcement works — and its honest limits

- Gating happens in the **Node MCP server**, never in the Chrome extension. Lint invariant **INV-7** keeps every
  network API and any licensing code out of `src/`, so the extension's "no network of its own" promise holds.
- A local check in shipped JavaScript can always be removed by someone determined to; the licence forbids it, and the design accepts the risk.
  Pro value lives in a separate closed package plus a signed licence, which stops casual sharing, and the features
  that matter most later (sync, team policy, hosted AI) will need a server and cannot be unlocked locally.
  `trustKeyForTests()` exists for the test suite; it is no weaker than editing the file.
- Pro never changes a safety decision. Free and Pro go through the same approval, sensitive-field and origin checks.

## 7. Roadmap for Pro (not built)

| Candidate | Why it sells | Needs |
|---|---|---|
| Automatic licence refresh | Removes "paste a new token each month" | A small HTTPS endpoint; bridge-side fetch with consent |
| Workflow sync across machines | Cannot be unlocked locally, so it is defensible | A hosted store; end-to-end encryption |
| Per-site policy packs and audit export | Teams; fixes the "button named Go that pays" risk | Policy schema; side-panel UI |
| Side-panel workflow library | Usability: run and inspect workflows without an agent | Extension UI only (no network) |
| Hosted AI fallback with a monthly allowance | Convenience | **Defer:** cost can exceed revenue; bring-your-own-key first |

## 8. Validation before more billing work (plan M20)

1. Ship the free core and Pro side by side to a small pilot (5–20 users).
2. Measure: workflows saved per user per week, replays per workflow, bulk-run usage, stop reasons.
3. Offer Pro at $8–12/month to pilot users with manual tokens (`issue-license.mjs`).
4. Automate checkout (§4) only after several pilot users pay.
