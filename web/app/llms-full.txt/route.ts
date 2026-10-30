import { COMPETITORS, COMPARE_PATH, DOCS, FAQS, SITE, vsPath } from '@/lib/site';

export const dynamic = 'force-static';

/** llms-full.txt — the long, self-contained version for assistants that want detail. */
export function GET() {
  const lines = [
    `# ${SITE.name} — full context`,
    '',
    `> ${SITE.longDescription}`,
    '',
    '## What it is',
    '',
    `${SITE.name} is an MCP server plus a Chrome extension and a local bridge. An MCP client (Claude Code, Codex CLI, Cursor, Claude Desktop, Windsurf, Gemini CLI, Cline or another) connects to the MCP server over stdio. The server talks to the extension over an authenticated loopback WebSocket, and the extension acts in Chrome with the debugger. Everything runs on the person's computer; there is no ${SITE.name} account, cloud browser or telemetry.`,
    '',
    '## Install',
    '',
    '```',
    'npm install -g browserzap',
    'browserzap setup',
    '```',
    '',
    'Then load the extension from the folder setup prints (chrome://extensions -> Developer mode -> Load unpacked) and restart the agent. `browserzap doctor` checks the helper, the Node path, Chrome policy and the bridge.',
    '',
    '## Docs',
    '',
    ...DOCS.map((doc) => `- [${doc.label}](${SITE.url}${doc.href}): ${doc.description}`),
    '',
    '## Comparisons',
    '',
    `- [All comparisons](${SITE.url}${COMPARE_PATH}): one table across Playwright MCP, Chrome DevTools MCP, Browser MCP, Browser Use and Puppeteer MCP.`,
    ...COMPETITORS.map(
      (competitor) =>
        `- [${SITE.name} vs ${competitor.name}](${SITE.url}${vsPath(competitor.slug)}): ${competitor.summary} Best for: ${competitor.bestFor}`,
    ),
    '',
    '## FAQ',
    '',
    ...FAQS.flatMap((item) => [`### ${item.q}`, '', item.a, '']),
    '## Facts',
    '',
    `- Version ${SITE.version}, released ${SITE.released}; npm: ${SITE.npmUrl}.`,
    `- Platforms: ${SITE.platforms}. ${SITE.node}.`,
    `- ${SITE.tools} task-level MCP tools. No arbitrary JavaScript execution tool (no eval, no execute_js).`,
    '- Target matching is semantic (role + accessible name, label, href, exact text, container scope). More than one match is refused with candidates; nothing is clicked.',
    '- Consequential actions (submit, send, delete, pay) wait for a one-time approval in the side panel. Passwords, one-time codes and card fields are handed to the person.',
    '- Workflows: record a task once and replay it with new values from the side panel, the agent or the terminal. Replays go through the same tool path, are confined to the recorded origins and verify postconditions. The free plan keeps up to 10 workflows; Pro (planned) adds many rows, background runs, history and reports.',
    '- Safety controls (approvals, hand-off, Stop) are never paid features.',
    '- The bridge is loopback-only and authenticated with a per-install secret; the extension requests debugger, scripting, tabs, tabGroups, sidePanel, storage, notifications, alarms and nativeMessaging.',
    `- Licence: ${SITE.license}. Pro is planned and not on sale yet.`,
    `- Contact: ${SITE.contact} · Security: ${SITE.securityContact}`,
    '',
    '## Other files',
    '',
    `- [llms.txt](${SITE.url}/llms.txt) — the short map.`,
    `- [pricing.md](${SITE.url}/pricing.md) — structured pricing and limits.`,
    `- [security.txt](${SITE.url}/.well-known/security.txt) — vulnerability reporting.`,
    '',
  ];
  return new Response(`${lines.join('\n')}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
