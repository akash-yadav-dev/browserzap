# Next Chrome Web Store submission — draft

**For:** the release after 0.9.3 (draft). 0.9.3 was approved and published on 2026-12-28; its listing as submitted is
[0.9.3/LISTING.md](0.9.3/LISTING.md). This file starts fresh and is filled in as features land (docs/store/README.md,
rule 4): every pull request that changes what a user sees adds its row here, in the same PR.

Start from `TEMPLATE.md` and the tag vocabulary (**NEW**, **CHANGED**, **REPLACE**, **REMOVED**); only the fields that
change carry a tag. Nothing planned goes in (rule 5).

## What changes against 0.9.3's listing

| Tag | Field | Change |
|---|---|---|
| CHANGED | Description, approvals | BrowserZap recognizes help questions in common accordions and links to headings on the same page. A question about paying or deleting can open without a prompt. The page and side panel explain what the action may do. Payments still require approval or stay blocked. |
| CHANGED | Privacy, local workflow reports | New run reports omit targets, messages and screenshot paths. Batch reports use row numbers instead of custom labels. |
| CHANGED | Description, speed | BrowserZap can report an accordion opening or closing sooner while it still checks for delayed navigation before another action. |
| CHANGED | Description, page checks | Measure and check the page while BrowserZap waits for possible navigation after an accordion click. |
| CHANGED | Description, Stop | Repeated clicks beneath Stop wait for the user’s opportunity to stop the agent before aiming again. |
