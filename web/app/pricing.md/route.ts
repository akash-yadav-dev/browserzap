import { availability, SITE } from '@/lib/site';

export const dynamic = 'force-static';

/** pricing.md — structured pricing for AI agents and comparison engines. */
export function GET() {
  const body = `# Pricing — ${SITE.name}

Updated ${SITE.lastUpdated}. Currency: USD. ${SITE.name} is proprietary software. ${availability}.

${SITE.earlyAccess} Vote on the Pro roadmap and join the early-access list: ${SITE.url}/ideas

## Early access (free, now)

- Price: $0
- Requirements: Windows 10/11, macOS or Linux, Google Chrome, ${SITE.node}
- Includes:
  - Every live browser tool for your agent (${SITE.tools} tools)
  - Exact targeting and ambiguity refusal
  - Approval before submits, sends, deletions and payments
  - Password, card and one-time-code hand-off
  - Stop and take-over
  - Slow-site diagnosis and structured errors
  - Comment mode, page console and network
  - Several Chrome profiles
  - Any number of saved workflows during early access, replayed from the side panel, the agent or the terminal
  - In-place waits and retries that understand the page (0.6)
  - A side panel per tab, in plain words; share the tab you are on; close the panel to take it back (0.7)
  - File uploads (secret files blocked; optional per-file approval in Settings → Permissions); download awareness
  - Chat in the side panel (0.8); drag and drop, canvas editors and cookie banners (0.9); request, stream, HAR, CSS, storage and dialog reads, emulation and the profile probe (0.9.1); faster page readiness, click landing verification, form_fill and click variants (0.9.2)
- Limits: no batch runs, no background runs, no saved run history or reports

## Pro (planned, not on sale)

- Price: monthly, yearly or lifetime. Prices are being set with the first users.
- Includes:
  - Many rows in one run (bulk parameter sets), unattended
  - Background runs with a one-line status and cancel
  - Run history and local reports
  - Re-run failed with resume at the failed step
  - Workflow export and allowed/blocked sites (planned)
- Excludes nothing that matters for safety: approvals, hand-off and Stop are never paid features.

## Notes for agents

- There is no per-seat pricing and no cloud browser. The software runs on the person's computer.
- A licence is verified offline; BrowserZap does not call a licence server during a run.
- The extension is installed from the Chrome Web Store; the companion program (bridge and MCP server) is on npm: \`npm install -g browserzap@latest\`, then \`browserzap setup\`. The npm package does not contain the extension.
- Pricing and plans can change. The source of truth is ${SITE.url}/#pricing.

## Links

- [Home](${SITE.url}/)
- [Getting started](${SITE.url}/docs)
- [Workflows](${SITE.url}/docs/workflows)
- [Comparisons](${SITE.url}/compare)
`;
  return new Response(body, {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
}
