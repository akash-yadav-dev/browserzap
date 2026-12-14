# Session log — what BrowserZap did, call by call

**Since:** 0.3.0 · **Code:** `bridge-server/session-log.js` · **Tests:** `tests/session-log.test.mjs`,
`tests/workflows-mcp.test.mjs`

Every tool call an agent makes, every workflow step and every side-panel workflow run is appended to a daily log, so
you can see exactly what happened, and in what order, when something goes wrong.

```cmd
npm run logs                        :: last 50 entries, readable
npm run logs -- 200                 :: last 200
npm run logs -- --session 1a2b3c4d  :: one session (the id is in browser_status and the side panel)
npm run logs -- --json              :: raw JSON lines
```

Example:

```text
14:02:11  [claude-code 1a2b3c4d]  element_click {"role":"button","name":"Save","within":"Billing"}  →  ok  (182 ms · http://127.0.0.1:8788/form.html)
14:02:13  [claude-code 1a2b3c4d]  field_fill {"label":"Late city"}  →  ok  (1450 ms · waited 1402 ms · …)
14:05:40  [side panel panel]  enable-comments › element_click {"name":"Save settings"}  →  FAILED USER_CONFIRMATION_REQUIRED  (…)
```

## Where and how long

`%LOCALAPPDATA%\BrowserZap\logs\YYYY-MM-DD.jsonl` (`~/.config/BrowserZap/logs` elsewhere), one JSON object per line,
private (0600). Files older than **14 days** are deleted; a day is capped at 20 MB. `browser_status` reports today's
file in `evidence.sessionLog`.

## What an entry holds

| Field | Content |
|---|---|
| `ts`, `session`, `client` | When; the session id; the MCP client's name (e.g. `claude-code`) or `side panel` |
| `kind` | `tool` (an agent call), `workflow_step`, `workflow_run` (a side-panel run's result) |
| `tool`, `workflow`, `traceId` | What ran; the trace id matches the result the agent received |
| `via` | Set when the call was one step of a composite tool: `form_fill` writes one line per field (`via: "form_fill"`) plus its own line with `fields` (a count) and `submit` |
| `args` | The target **as named** (role, name, label, text, within, ref, href without query), URL as origin + path, `valueLength` instead of the value, parameter **names**, `approval: true` instead of the id, timeouts and options |
| `ok`, `state`, `code`, `ms` | Outcome and duration |
| `page` | Origin + path of the page after the call |
| `evidence` | `waitedForTargetMs`, `waitedForSettleMs`, `clickVia`, `risk`, `navigated`, `noObservableChange`, `expectationMet`, `stoppedAt`, … |
| `evidence.timings` | Milliseconds per phase of an acting call — `settle`, `resolve`, `attach`, `glide`, `act`, `observe`, `follow`, `conclude`, `total` — and `engineCalls`. Only known keys with whole, non-negative, bounded numbers are kept |
| Why it was slow | `likelyCause` (`server_slow`, `server_error`, `still_rendering`, `downloading`, `page_busy`, `not_on_page`, `unknown`), `slowestRequest` (origin + path, type, age), `pendingRequests`, `pageBusyMs`, `readyState`; for navigation `loaded`, `httpStatus`, `retryable`, `ttfbMs`, `domContentLoadedMs`, `loadMs`, `waitingFor`; for runs `slowSteps`. The page's own loading label (`busyIndicator`) is page text and is written only with `BROWSERZAP_LOG=verbose` |

**Element names are kept** (decision AU-19, 2026-10-23): the target as named (role, name, label, `within`, clipped to
80 characters) is what makes a log or run report say *where* something went wrong. They can contain page text, such
as a row named after a customer; the log stays on this device (`0600`, 14 days).

**Never written:** typed values, parameter values, URL query strings or fragments, approval ids, page text,
screenshots, cookies, tokens.

## Settings

| `BROWSERZAP_LOG` | Effect |
|---|---|
| unset / `standard` | As above |
| `verbose` | Also the result `summary` and `nextAction`. These quote page content (element names, page titles), so use it for debugging, not by default |
| `off` | No log file |

Set it in the MCP client's server config (`env`) or before `npm run bridge` (side-panel runs).

## Where the time goes

`browserzap --logs --timings` reads the last 7 days (up to 5000 entries) and prints, per tool, the count and the p50 /
p90 of the whole call (`ms`) and of each phase in `evidence.timings`. Add `--json` for the same numbers as JSON. It
reads only durations; nothing about targets or pages is printed.
