# Chrome Web Store submission — <version>

Copy this file to `docs/store/<version>/LISTING.md` when you submit, fill every field with what you actually entered,
and put the uploaded images in `docs/store/<version>/images/`. Start from `docs/store/NEXT.md`.

## Submission

| Item | Value |
|---|---|
| Extension version | `<version>` (`src/manifest.json`) |
| Release commit | `<sha>` on `main` (the `v<version>` tag follows only after the store shows it Published) |
| Package | `browserzap-extension-<version>.zip` from the `store-package.yml` run `<run id>` |
| Package sha256 | `<hex>` (local `npm run package:store` gives the same) |
| Submitted on | `<YYYY-MM-DD>` by `<who>` |
| Visibility | Public / Unlisted / Private |
| Publish after review | Automatically / Deferred (owner presses Publish) |
| Permissions changed since the last submission | No / Yes: `<which, and why>` |

## Store listing tab

| Field | Value |
|---|---|
| Name | |
| Summary (≤ 132 characters) | |
| Category | |
| Language | |
| Homepage | |
| Support | |
| Privacy policy | |

**Description** (exactly as pasted):

```text

```

**Images uploaded** (in `images/`):

| File | Size | Shows |
|---|---|---|
| | 1280×800 | |
| | 440×280 | Promo tile |

## Privacy practices tab

**Single purpose:**

**Permission justifications:** (one row per permission in `src/manifest.json`)

| Permission | Justification |
|---|---|

**Remote code:** Yes / No — why.

**Data usage disclosures:** what was ticked, and the three certifications.

## What changed since the last submission

- Features users will notice:
- Listing text changes:
- Images changed:

## Review

| Item | Value |
|---|---|
| Status | In review / Approved / Rejected / Published |
| Decided on | |
| Reviewer notes | |
| Published on | |
| Follow-up | |
