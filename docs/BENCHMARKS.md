# Benchmarks — method, versions and how to reproduce

**Purpose:** one stable, reproducible set of benchmarks that can be published, re-run by anyone, and compared across
releases. Change a benchmark only by adding a new version of it (and say so here), never by quietly editing one.

| Benchmark | Command | Output | Question it answers |
|---|---|---|---|
| **Speed and safety** (v1) | `npm run benchmark` | `artifacts/benchmark.json` | How fast are common tasks, and does each tool stop on ambiguity, field values and submits? |
| **Duplicate-content targeting** (v1) | `npm run compare:duplicates` | `artifacts/duplicates-<label>.json` | On a page full of look-alikes, does each tool hit the intended element? |
| **Automation fingerprints** (v1) | `npm run bench:fingerprints` (`BENCH_HEADED=1` for visible windows) | `artifacts/fingerprints[-headed].json` | Which common bot-detection signals does a page see when each tool clicks? |
| **Your own Chrome** | `npm run check:chrome` | `artifacts/real-chrome-check.json` | Does BrowserZap work in the person's real profile, and what signals does a page see there? |

## Fixed inputs (do not change within a version)

| Item | Value |
|---|---|
| Compared tools | BrowserZap (this repository), `@playwright/mcp@0.0.83`, `chrome-devtools-mcp@1.11.0`. All pinned |
| Browser | Playwright's Chromium (currently build 1243), the same binary for all three tools |
| Pages | Local fixtures only: `fixtures/site/*.html`, served on 127.0.0.1 by `fixtures/server.mjs` |
| Runs | Speed: 10 runs per task after 1 warm-up. Duplicates: 5 per case and agent style (`DUP_RUNS`). Fingerprints: 1 click per tool and variant |
| Outcome | Always read from the page itself (click logs, field values, `window.__signals`), never from a tool's own reply |
| Agents | Duplicates: deterministic simulated agents (careful, careless, snapshot-first) as defined in `tests/e2e/duplicates.mjs` |

Every JSON report records the date, Chromium path, Node version, whether the run was headed, and per-sample timings,
so any number can be traced to its run.

## Automation fingerprints (v1)

`fixtures/site/signals.html` only **reads** the signals bot-detection scripts commonly inspect, and records how the
"Run check" click arrived:

| Signal | Meaning |
|---|---|
| `webdriver` | `navigator.webdriver`; true when Chrome was started with automation or remote-debugging flags |
| `headlessUserAgent` | "HeadlessChrome" in the user agent |
| `automationGlobals` | Page globals that some tools inject (`__playwright…`, `cdc_…`, `__puppeteer…`, …) |
| `clickTrusted` | The click arrived as genuine input (`event.isTrusted`) |
| `pointerDownBeforeClick`, `mouseMovesBeforeClick` | Pointer events and pointer movement that precede a real click |

**Result (2026-10-22, headed; before 0.8.5, see ²):**

| Tool | webdriver | headless UA | injected globals | trusted click | pointer events | pointer moved |
|---|---|---|---|---|---|---|
| BrowserZap, tab in front | true ¹ | no | none | **yes** | yes | yes |
| BrowserZap, background tab | true ¹ | no | none | **no** ² | yes | no |
| Playwright MCP 0.0.83 | false | no | none | yes | yes | yes |
| Chrome DevTools MCP 1.11.0 | true | no | none | yes | yes | yes |

¹ **A harness artifact, not BrowserZap.** The benchmark harness launches Chromium with `--remote-debugging-port` to
check results, which sets `navigator.webdriver`. In real use, BrowserZap runs inside the person's everyday Chrome,
started normally, where it is `false`. `npm run check:chrome` measures this in your own browser and records it in its
report.
² **Stale since 0.8.5 (F-3).** At the time Chrome did not deliver trusted input to a hidden tab, so a background
click was dispatched inside the page (`clickVia: "dom"`). Since 0.8.5 the debugger turns on focus emulation when it
attaches, and background clicks, keys and typing are trusted; the in-page fallback is used only when the debugger is
refused. This row has not been re-measured yet; re-run `npm run bench:fingerprints` before quoting it. The Playwright
MCP and Chrome DevTools MCP rows are pinned to 0.0.83 and 1.11.0; Playwright MCP 0.0.86 writes the post-action
snapshot to a file instead of the response, so any response-size comparison with it needs a re-run too.

### How to describe this publicly

Say: **"Runs in your own, normally-started Chrome, with your profile and logins. No automation launch flags, no
injected page globals, and genuine input when the tab is in front, so sites see your browser, not a bot farm."**

Do not say "avoids", "bypasses" or "evades" bot detection. BrowserZap adds no evasion of any kind (plan non-goals,
RESPONSIBILITY.md): it does not spoof signals, solve CAPTCHAs or hide itself, and Chrome's debugging bar stays visible.
When a site asks for a human, BrowserZap hands over to the person.

## Results to date

| Benchmark | Latest |
|---|---|
| Speed and safety | docs/archive/PHASE_2_7_REPORT.md §4.1 (2026-10-19) |
| Duplicate-content targeting | docs/TARGETING_COMPARISON.md: BrowserZap 10/10 with 0 wrong clicks for every agent style; the others 10/10 careful, 6 wrong of 10 careless |
| Automation fingerprints | Table above |

## Before publishing

1. Re-run all three on a quiet machine, headed and headless, and attach the JSON files.
2. Run `npm run check:chrome` in a normal Chrome profile and publish its `signals` block next to the harness numbers.
3. State the tool versions and this document's version; link the fixtures so anyone can reproduce the runs.
