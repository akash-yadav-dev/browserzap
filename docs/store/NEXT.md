# Next Chrome Web Store submission — draft

> For the next submission, include the [source repository](https://github.com/akash-yadav-dev/browserzap) and AGPL-3.0-only licence. Settings → Help links to issues and private security reports. Workflow history, batches and reports are included without activation.

**For:** 0.9.3 (draft). 0.9.2 was approved and published on 2026-12-12; its listing as submitted
is [0.9.2/LISTING.md](0.9.2/LISTING.md). This file starts fresh for the next release and is filled in as features land
(docs/store/README.md, rule 4): every pull request that changes what a user sees adds its row here, in the same PR.

Start from `TEMPLATE.md` and the tag vocabulary (**NEW**, **CHANGED**, **REPLACE**, **REMOVED**); only the fields that
change carry a tag. Nothing planned goes in (rule 5).

## What changes against 0.9.2's listing

| Tag | Field | Change |
|---|---|---|
| CHANGED | Extension package | 0.9.3 candidate, pending owner review and packaging |
| REPLACE | Description, second paragraph | Replace the 0.9.2 paragraph with the text below |
| NEW | Description, after the second paragraph | Bypass mode (D-0.10-1): add the paragraph below |
| PENDING | Description | Typing in Excel Online and Google Sheets: say nothing until it is checked on the real sites |
| REPLACE | Description, the "Free during early access … Pro (planned)" bullet | Pro is retired (D-0.9-5); use the bullet below |

No new extension permissions. Keep the current images and other listing fields.

## Store listing tab

**REPLACE** the second paragraph of the 0.9.2 description with this text.

> New in 0.9.3. BrowserZap keeps your Stop and handoff choices across extension worker restarts, handles approval prompts more reliably on busy pages, and tells you when Chrome could not fully reset a device preview. You can retry Reset from the side panel.

**NEW** paragraph after it.

> Bypass mode, off by default, lets your agent act without asking each time. Only you can turn it on, in Settings, and it ends when Chrome closes. Actions you block stay blocked, payments still ask, and passwords are never typed by an agent.

**REPLACE** the bullet that starts "Free during early access" with this one.

> • Free and open source, with no limit on saved workflows. Run one workflow over many rows, unattended, with a report of anything that needs your attention.

## Privacy practices tab — rows that change

No changes proposed to the 0.9.2 privacy answers.

## Review

| Item | Value |
|---|---|
| Status | Draft — no package submitted |
| Decided on | — |
| Reviewer notes | — |
| Live on | — |
