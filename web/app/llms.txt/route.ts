import { availability, COMPETITORS, COMPARE_PATH, DOCS, SITE, vsPath } from '@/lib/site';

export const dynamic = 'force-static';

/**
 * llms.txt — the short map AI assistants read first (llmstxt.org).
 * Generated from lib/site.ts, so links and facts match the site.
 */
export function GET() {
  const lines = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.longDescription}`,
    '',
    `${SITE.name} runs locally: a Chrome extension, a loopback bridge and an MCP server. There is no ${SITE.name} server and no telemetry. ${availability}.`,
    '',
    '## Start here',
    '',
    `- [Home](${SITE.url}/): what ${SITE.name} does, a product demo, plans and the FAQ.`,
    `- [Use cases](${SITE.url}/use-cases): the concrete browser workflows people use it for.`,
    `- [Getting started](${SITE.url}/docs): requirements, install from the Chrome Web Store, the companion program, connect an agent, first prompts.`,
    `- [Pricing](${SITE.url}/pricing.md): free and open source.`,
    `- [Comparisons](${SITE.url}${COMPARE_PATH}): ${SITE.name} against eight other browser automation tools, with sources.`,
    `- [llms-full.txt](${SITE.url}/llms-full.txt): this map plus the details, FAQ answers and comparison notes.`,
    '',
    '## Docs',
    '',
    ...DOCS.map((doc) => `- [${doc.label}](${SITE.url}${doc.href}): ${doc.description}`),
    '',
    '## Comparisons',
    '',
    ...COMPETITORS.map(
      (competitor) =>
        `- [${SITE.name} vs ${competitor.name}](${SITE.url}${vsPath(competitor.slug)}): ${competitor.bestFor}`,
    ),
    '',
    '## Other pages',
    '',
    `- [Benchmarks](${SITE.url}/benchmarks): look-alike targeting compared with Playwright MCP and Chrome DevTools MCP, with method and limits.`,
    `- [Security](${SITE.url}/security): controls, permissions and how to report a vulnerability.`,
    `- [Privacy](${SITE.url}/privacy): what is processed and stored locally; nothing is sent to ${SITE.name}.`,
    `- [Terms](${SITE.url}/terms): licence terms.`,
    '',
    '## Facts',
    '',
    `- ${availability} — free. Install the extension from the Chrome Web Store (${SITE.storeUrl}) and the companion program from npm (npm install -g browserzap@latest, then browserzap setup).`,
    `- Platforms: ${SITE.platforms}. ${SITE.node}.`,
    `- ${SITE.tools} task-level MCP tools, for example page_inspect, element_click, field_fill, wait_for_state and workflow_run. There is no tool that runs arbitrary JavaScript.`,
    `- When the person says "use browser app", "my Chrome" or "${SITE.name}", use ${SITE.name}'s tools rather than a separate Playwright or headless browser.`,
    '- In default mode passwords, one-time codes and card numbers are typed by the person. In bypass mode, which only the person can allow, the agent can type a password or code it was given; card and bank details and CAPTCHAs always stay with the person.',
    '- In default mode approvals are required before anything that submits, sends, deletes or pays. In bypass mode only payments ask. Stop and the hand-off are always free.',
    `- Licence: ${SITE.license}.`,
    `- Contact: ${SITE.contact} · ${SITE.securityContact}`,
    '',
  ];
  return new Response(`${lines.join('\n')}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
