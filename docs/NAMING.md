# Product name — BrowserZap

**Decided:** 2026-10-22 · **Previous names:** Browsio (until 0.3.0), TabHand (never shipped)

## Why the name changed

| Name | Problem found |
|---|---|
| **Browsio** | An existing product and site already use the name (raised by the owner). |
| BrowsBuddy (proposed) | One letter from **BrowserBuddy**, an MCP server + browser extension in exactly this category (AI acts in the real browser, records and replays tasks). Several "Browse/Browser Buddy" AI extensions also exist. |
| TabHand (applied, then withdrawn) | An open-source product with the **same purpose** already publishes `tabhand` on npm and has the `tabhand` GitHub organisation (both from 2026-10-20). A web search missed it; the npm and GitHub check caught it. |
| Other "browse/tab + pal/buddy" names | TabPal, PagePal, BrowzyAI, Tabbit, Browy and BrowsePal are all existing browser extensions; that naming pattern is saturated. |

## How BrowserZap was checked (2026-10-22)

| Check | Result |
|---|---|
| `browserzap.com` (instantdomainsearch.com, via the Chrome browser tools) | Available to register |
| npm `browserzap`, `@browserzap/pro` | Not taken |
| GitHub repositories named `browserzap`; GitHub user/org `browserzap` | None |
| Web search (products, Chrome Web Store, Firefox add-ons) | No product with this name. Nearest: "Zapdroid" and "Zap" (AI writing and note extensions, different names) |

Other names that passed the same checks, in case they are needed: ClickLyte, ClickSwing, BrowserHood, TabLumen.

## Still to do before a public launch

These checks reduce the risk; they are not legal clearance.

1. **Register `browserzap.com` now.** Availability can change at any time. Consider `.app` / `.dev` as well.
2. **Formal trademark search** in the markets you sell to: IP India, USPTO (US), EUIPO (EU), WIPO Global Brand Database.
   "Zap" is a common mark element (e.g. Zapier), so classes 9 and 42 (software / SaaS) need a professional look.
3. Reserve the name on npm (`browserzap`, `@browserzap` scope), GitHub (organisation) and X.

## Process rule (for any future rename)

A name is only proposed after **all** of these pass: `.com` availability, npm (exact package and scope), GitHub (exact
repository and account), and a web plus extension-store search. A web search alone is not enough: it missed TabHand.

## What the rename touched

Product name, extension name, MCP server id (`browserzap`), env vars (`BROWSERZAP_*`), config folder
(`%LOCALAPPDATA%\BrowserZap`, `~/.config/BrowserZap`), Pro package (`@browserzap/pro`), licence prefix
(`browserzap-lic-1`, so earlier test tokens are invalid), engine global, signing-key folder
(`~/.browserzap-licensing`) and all documentation. Existing installs keep their pairing: on first run, a `Browsio`
config folder is moved to `BrowserZap` once, and never over an existing folder (`bridge-server/secret.js`,
`tests/secret.test.mjs`). MCP client configs need the server re-added under the new name: `npm run config`.
Upstream attribution (*Open Browser Control*, MIT) is unchanged.
