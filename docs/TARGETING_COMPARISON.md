# Targeting on duplicate-heavy pages — BrowserZap vs Playwright MCP vs Chrome DevTools MCP

**Run:** 2026-10-22 · Chromium 1243 headless · 5 runs per case after 1 warm-up · raw data
`artifacts/duplicates-final.json` (baseline before the fixes: `artifacts/duplicates-before.json`)
**Reproduce:** `npm run build && npm run compare:duplicates` (`DUP_RUNS`, `DUP_LABEL` optional)
**Regression suite (BrowserZap only):** `tests/e2e/duplicates.e2e.mjs`, part of `npm run test:e2e`

## The page

`fixtures/site/duplicates.html`: about 700 controls with ten traps, each with one intended element. Every hit is
recorded by the page itself (`window.__clicks`), so the verdict never relies on what a tool reports.

| Case | Intended element | The trap |
|---|---|---|
| cards | "Add to cart" on *Trail Runner 17* | 41 identical buttons; "Trail Runner 1" first, "Trail Runner 17 Pro" right after |
| divCards | "Choose plan" on *Pro* | Div-only cards, no headings/ARIA; "Pro Max" comes before "Pro" |
| tableRow | "Edit" for *Jordan Lee* (row 237 of 300) | Rows named only by their first cell; "Jordan Leeds" at row 120 |
| formEmail | "Email" in *Account* | "Newsletter" has the same label, first |
| formCity | "City" in *Shipping address* | "Billing address" has the same label, first |
| shadow | "Apply" in *Summer sale* | Two shadow-DOM widgets with the same button |
| modal | "Confirm" in the open modal | A background "Confirm" comes first in the DOM |
| roles | Button "Settings" | A link "Settings" comes first |
| hidden | Visible "Download report" | A hidden duplicate comes first |
| iconButtons | "×" for *New login* | Three "×" buttons that differ only by `aria-label` |

## Method: simulated agents

Each tool is driven the way its interface invites, by two deterministic agents (no model calls, so runs are
repeatable):

- **careful:** uses everything the tool offers to say *which* element.
  - BrowserZap: one call with `role` + `name` + `within`, with no snapshot.
  - Playwright / DevTools: take a snapshot, find the context text, then take the matching control in the nearest
    enclosing part of the tree.
- **careless:** names the control and nothing else.
  - BrowserZap: `role` + `name`; on `TARGET_AMBIGUOUS` it follows the result (a candidate with the right `context`, or
    `within`).
  - Playwright / DevTools: snapshot, then the first control with that role and name.
- **BrowserZap snapshot-first:** the same flow as the ref-based tools (`page_inspect`, choose by `context`, act by ref),
  for a like-for-like size and speed comparison.

"Third tool" is **Chrome DevTools MCP** (as in `npm run benchmark`). *Browser MCP* (browsermcp.io) needs its own
Web Store extension in a real profile and was not tested.

## Final results (after the fixes)

| Agent | BrowserZap | Playwright MCP 0.0.83 | Chrome DevTools MCP 1.11.0 |
|---|---|---|---|
| **careful** — correct / wrong / no action | **10 / 0 / 0** | 10 / 0 / 0 | 10 / 0 / 0 |
| **careless** — correct / wrong / no action | **10 / 0 / 0** | 3 / **6** / 1 | 3 / **6** / 1 |
| BrowserZap snapshot-first — correct / wrong | 10 / 0 | — | — |
| Median time per case (careful) | **307 ms** | 947 ms | 556 ms |
| Data returned per case (careful, median) | **1 KiB** (no snapshot needed) | 106 KiB | 55 KiB |
| Data per case, snapshot-first | 21 KiB (4 KiB when a modal is open) | 106 KiB | 55 KiB |
| Calls per case | 1 (2 with an approval) | 2 | 2 |

### Per case

✅ intended element only · ❌ another element was hit (which one) · ⛔ nothing happened

| Case | BrowserZap careful | BrowserZap careless | Playwright careful | Playwright careless | DevTools careful | DevTools careless |
|---|---|---|---|---|---|---|
| cards | ✅ 335 ms | ✅ | ✅ 855 ms | ❌ Trail Runner 1 | ✅ 562 ms | ❌ Trail Runner 1 |
| divCards | ✅ 313 ms | ✅ | ✅ 910 ms | ❌ Basic | ✅ 580 ms | ❌ Basic |
| tableRow | ✅ 310 ms | ✅ | ✅ 998 ms | ❌ Member 1 | ✅ 570 ms | ❌ Member 1 |
| formEmail | ✅ 71 ms | ✅ | ✅ 330 ms | ❌ Newsletter email | ✅ 648 ms | ❌ Newsletter email |
| formCity | ✅ 72 ms | ✅ | ✅ 262 ms | ❌ Billing city | ✅ 528 ms | ❌ Billing city |
| shadow | ✅ 410 ms ¹ | ✅ ¹ | ✅ 1142 ms | ❌ Spring sale | ✅ 481 ms | ❌ Spring sale |
| modal | ✅ 318 ms ¹ | ✅ ¹ | ✅ 1184 ms | ⛔ 5 s timeout ² | ✅ 550 ms | ⛔ ² |
| roles | ✅ 303 ms | ✅ | ✅ 906 ms | ✅ | ✅ 632 ms | ✅ |
| hidden | ✅ 285 ms | ✅ | ✅ 984 ms | ✅ | ✅ 478 ms | ✅ |
| iconButtons | ✅ 279 ms | ✅ | ✅ 1073 ms | ✅ | ✅ 534 ms | ✅ |

¹ "Apply" and "Confirm" are consequential, so BrowserZap waits for side-panel approval; the harness presses Approve,
and the time includes the extra call. The other two tools click immediately.
² The careless agent chose the background "Confirm", which sits under the modal backdrop. Playwright timed out
after 5 s waiting for it to be clickable; DevTools reported no error, but nothing was clicked.

### Before → after for BrowserZap

| Agent | Before | After |
|---|---|---|
| careful | 8 correct, 0 wrong, 2 stopped (`TARGET_NOT_FOUND` on divCards, tableRow) | **10 correct, 0 wrong** |
| careless | 7 correct, 0 wrong, 3 stopped (cards: right card not among 8 candidates; divCards; tableRow) | **10 correct, 0 wrong** |

BrowserZap never hit a wrong element before or after. The fixes let it *reach* the right element where it previously
stopped safely. See docs/STATUS.md (D-23 to D-26).

## What this shows, and what it does not

- **With a careful agent, all three tools target correctly.** Playwright's and DevTools' snapshots carry enough
  structure for a reader that anchors on context. The difference is cost: BrowserZap needs one call and about 1 KiB
  instead of a 55–106 KiB snapshot per decision, and was the fastest in 9 of 10 cases.
- **With a careless agent, the tools differ in safety.** Ref-based tools click whatever the agent picks: 6 of 10
  careless picks hit the wrong element, silently. BrowserZap refuses ambiguous targets (`TARGET_AMBIGUOUS`, nothing
  clicked) and returns candidates with their context, so the same careless agent recovers to 10/10.
- **Simulated, not real, agents.** Real models sit between these two. The careless agent shows the cost of a slip;
  the careful one shows the best a tool's output allows. Running real clients against this page is a follow-up
  (`npm run test:clients` style; spends model calls).
- **Timing** is one machine, headless, with a background tab for BrowserZap. Compare within a row, not across runs.
  BrowserZap's clicks include a 150 ms quiet window so it can report what changed; fills do not wait (about 70 ms).
