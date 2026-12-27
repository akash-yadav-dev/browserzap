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
| CHANGED | Extension package | `browserzap-extension-0.9.3.zip` from the `store-package.yml` run on the release commit: fill in the run, the commit and the sha256 after `feature/release-0.9.3` is merged. **Do not upload the package built from `e4eddf1`**: it has no session mode and not the new look |
| REPLACE | Description, second paragraph | Replace the 0.9.2 paragraph with the text below |
| NEW | Description, after the second paragraph | The two modes (D-0.10-1, D-0.10-3): add the paragraph below |
| REPLACE | Description, YOU STAY IN CONTROL, the bullet "BrowserZap never types into password…" | Passwords can be typed in bypass mode (D-0.10-5) and the agent waits (D-0.10-6): use the bullet below |
| REPLACE | Screenshots, all five | New pictures with the new look (D-0.10-4): `npm run build && node scripts/store-screenshots.mjs` on the final build writes `artifacts/store/1-agent-in-your-chrome.png`, `2-it-asks-first.png`, `3-two-modes.png`, `4-your-turn.png` and `5-drag-and-drop.png`. Copy them to `docs/store/0.9.3/images/` when submitting. Picture 2 shows an email being sent, not a payment: an agent never completes a payment on its own |
| — | Description | Say nothing about Excel Online: not checked on the live site yet. Google Sheets typing is checked and in the second paragraph |
| REPLACE | Description, the "Free during early access … Pro (planned)" bullet | Pro is retired (D-0.9-5); use the bullet below |

No new extension permissions. Keep the other listing fields.

## Store listing tab

**REPLACE** the second paragraph of the 0.9.2 description with this text.

> New in 0.9.3. Your agent types rows into Google Sheets and waits for each cell to open. BrowserZap keeps your Stop and handoff choices across extension worker restarts, handles approval prompts more reliably on busy pages, and tells you when Chrome could not fully reset a device preview. You can retry Reset from the side panel.

**NEW** paragraph after it.

> Two modes. In default mode your agent asks before it submits, sends, deletes or pays. In bypass mode it goes ahead without asking, except for payments. Only you can say yes to bypass mode, and your agent cannot change the mode once it has started. Actions you block stay blocked. In default mode you type passwords and one-time codes yourself; in bypass mode your agent can type the ones you gave it, such as a test login. Fields for card and bank details are yours to type in both modes.
>
> When a step needs you, your agent waits. Approve once, Always allow on this site or Done, and it carries on by itself.
>
> Payments, card fields and bank fields are recognised by their words or by a card field in the same form, so keep an eye on checkouts in bypass mode.
>
> The side panel, Settings and the approval card now come in light and dark, to match the page you are on and your browser.

**REPLACE** the bullet that starts "Free during early access" with this one.

> • Free and open source, with no limit on saved workflows. Run one workflow over many rows, unattended, with a report of anything that needs your attention.

**REPLACE** the bullet that starts "BrowserZap never types into password" with this one.

> • In default mode BrowserZap never types into password, one-time-code or card fields. When the agent reaches one, the page says "Your turn". The agent waits while you type and press Done, then carries on. What you type is never seen or logged. In bypass mode it can type a password, code or ID number you gave it; fields for card and bank details stay with you.

## Privacy practices tab — rows that change

Two more data boxes, because bypass mode can type a password or an ID number: see [0.9.3/LISTING.md](0.9.3/LISTING.md#privacy-practices-tab).

## Review

| Item | Value |
|---|---|
| Status | Ready: the text to paste, the package and the pictures are in [0.9.3/LISTING.md](0.9.3/LISTING.md) |
| Decided on | — |
| Reviewer notes | — |
| Live on | — |
