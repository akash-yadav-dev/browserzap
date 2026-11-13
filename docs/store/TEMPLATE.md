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

Tag every line, so nothing is missed and `docs/store/index.html` can show it at a glance. The tags are bold words in
Markdown; the page renders each one as a colored badge. They never go into the dashboard.

| Tag | Means | Badge |
|---|---|---|
| **NEW** | a line, bullet or field the dashboard does not have yet | green |
| **CHANGED** | an existing line to replace, or a field to edit | amber |
| **REPLACE** | an asset to upload again under the same name | blue |
| **REMOVED** | something to delete from the listing | red |
| **UNCHANGED** | checked and left as it is (say why, briefly) | grey |

Start with one row per dashboard area, then itemise: every description line (with the section it sits in and the live
text it replaces), every permission justification, every image. A paste-ready block in the record already contains the
final text; the tables are there to review it and to find what changed.

| What | Tag | Scope | Action |
|---|---|---|---|
| Description field | **CHANGED** | the whole field | Paste the block above over it |
| Privacy practices tab | **NEW** | 1 clause | Add … |
| Images | **REPLACE** | 1 of 5 | Same name, new content |
| Everything else | **UNCHANGED** | — | Name, Summary, Category, Language, Homepage, Support, Privacy policy, other permissions |

## Review

| Item | Value |
|---|---|
| Status | In review / Approved / Rejected / Published |
| Decided on | |
| Reviewer notes | |
| Published on | |
| Follow-up | |
