# Next Chrome Web Store submission — draft

**For:** 0.9.2, the submission after 0.9.1. 0.9.1 was approved and published on 2026-11-27; its listing as submitted is
[0.9.1/LISTING.md](0.9.1/LISTING.md). This file starts fresh for the next release and is filled in as features land
(docs/store/README.md, rule 4): every pull request that changes what a user sees adds its row here, in the same PR.

Start from `TEMPLATE.md` and the tag vocabulary (**NEW**, **CHANGED**, **REPLACE**, **REMOVED**); only the fields that
change carry a tag. Nothing planned goes in (rule 5).

## What changes against 0.9.1's listing

No permission change, no new host permission, no change to the data the extension handles. Only the description's
"what's new" text and the version change; screenshots stay (the side panel looks the same apart from the higher-contrast
"never run" pill).

| Field | Tag | Text |
|---|---|---|
| Version | **CHANGED** | 0.9.2 |
| What's new (top of the description) | **REPLACE** | Faster and surer in 0.9.2: pages are ready sooner, a click in a web app returns with the content it loaded, an alert opened after a click is answered at once, every press is checked where it lands so a button that slides under the pointer is not clicked, and a whole form fills in one call. |

## Store listing tab

Only the "What's new" line above changes; every other field stays as in [0.9.1/LISTING.md](0.9.1/LISTING.md).

## Privacy practices tab — rows that change

None. The extension reads and sends nothing new (protocol 4, the same permissions as 0.9.1).

## Review

| Item | Value |
|---|---|
| Status | Prepared as [0.9.2/LISTING.md](0.9.2/LISTING.md) on 2026-12-11 (zip from `store-package.yml` run 48724685888 on `release/0.9.2`) |
| Decided on | — |
| Reviewer notes | — |
| Live on | — |
