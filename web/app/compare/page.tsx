import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbSchema, faqSchema, itemListSchema } from '@/lib/schema';
import {
  BROWSERZAP_VALUES,
  COMPARISON_UPDATED,
  COMPETITORS,
  COMPARE_PATH,
  MATRIX,
  OG_IMAGES, SITE,
  type Faq,
  vsPath,
} from '@/lib/site';

const TITLE = 'BrowserZap vs other browser automation tools: 2026 comparison';
const DESCRIPTION =
  'Compare BrowserZap with Playwright MCP, Chrome DevTools MCP, Browser MCP, Browser Use, Puppeteer MCP, Claude in Chrome, Gemini in Chrome and Stagehand.';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: `${SITE.url}${COMPARE_PATH}` },
  openGraph: { type: 'article', images: OG_IMAGES, title: TITLE, description: DESCRIPTION, url: `${SITE.url}${COMPARE_PATH}` },
};

const FAQS: Faq[] = [
  {
    q: 'Which browser automation tool should I use?',
    a: 'It depends on the job. Playwright MCP is best for cross-browser testing; Chrome DevTools MCP for performance and debugging; Browser MCP for a minimal local setup; Browser Use and Stagehand when you are building an agent or automation in code; Claude in Chrome and Gemini in Chrome when you already pay for that assistant; BrowserZap when an MCP agent must work in your own signed-in Chrome with approvals and replayable workflows.',
  },
  {
    q: 'Do these tools work with Claude Code, Codex and Cursor?',
    a: 'The six MCP servers do: Playwright MCP, Chrome DevTools MCP, Browser MCP, Browser Use, Puppeteer MCP and BrowserZap. Claude in Chrome is Claude-only, Gemini in Chrome is Google-only, and Stagehand is a code SDK rather than an MCP server.',
  },
  {
    q: 'Which is safest for actions that spend money or send data?',
    a: 'BrowserZap is built around that case: in default mode a click that submits, sends, deletes or pays waits for your approval and passwords and one-time codes are handed to you, card and bank details are yours to type in every mode, and a consequential action is never retried automatically. Claude in Chrome, Gemini in Chrome and the MCP servers rely on their own safeguards, the model or your code for that control.',
  },
  {
    q: 'Why is BrowserZap not open source?',
    a: 'BrowserZap is free and open source under AGPL-3.0-only. The comparison pages link to each project’s documentation.',
  },
];

const CRUMBS = [
  { name: 'Home', path: '/' },
  { name: 'Comparisons', path: COMPARE_PATH },
];

const GROUPS = [
  {
    title: 'MCP browser servers',
    blurb: 'An agent connects over the Model Context Protocol. These are the closest alternatives to BrowserZap.',
    items: COMPETITORS.filter((competitor) => competitor.group === 'MCP browser tools'),
  },
  {
    title: 'Built-in AI browsers',
    blurb: 'The assistant is built into the browser and tied to one vendor. No MCP client can connect to it.',
    items: COMPETITORS.filter((competitor) => competitor.group === 'Built-in AI browsers'),
  },
  {
    title: 'Automation frameworks',
    blurb: 'A code library for developers building an automation or their own agent, not an MCP tool surface.',
    items: COMPETITORS.filter((competitor) => competitor.group === 'Automation frameworks'),
  },
];

export default function ComparePage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <JsonLd
        data={[
          breadcrumbSchema(CRUMBS),
          faqSchema(FAQS),
          itemListSchema({
            name: 'BrowserZap compared with browser automation tools',
            description: DESCRIPTION,
            path: COMPARE_PATH,
            items: COMPETITORS.map((competitor) => ({
              name: `BrowserZap vs ${competitor.name}`,
              path: vsPath(competitor.slug),
            })),
          }),
        ]}
      />
      <article className="prose-doc max-w-5xl">
        <p className="eyebrow">Comparisons</p>
        <h1>BrowserZap vs other browser automation tools</h1>
        <p className="lede">
          There are three kinds of tool here. MCP browser servers let any agent drive a browser; built-in AI
          browsers put one vendor’s assistant in Chrome; automation frameworks give developers a code library. They
          are not interchangeable, and BrowserZap competes in the first group.
        </p>
        <p className="text-[13px] text-muted">
          Last checked {COMPARISON_UPDATED} · Written by {SITE.author.name}, the maker of BrowserZap (affiliation
          disclosed) · Every competitor claim links to its own documentation on the detail page.
        </p>

        {GROUPS.map((group) => (
          <section key={group.title}>
            <h2>{group.title}</h2>
            <p>{group.blurb}</p>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>Feature</th>
                    <th>BrowserZap</th>
                    {group.items.map((competitor) => (
                      <th key={competitor.slug}>
                        <a href={vsPath(competitor.slug)}>{competitor.name}</a>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {MATRIX.map((feature, row) => (
                    <tr key={feature}>
                      <td>{feature}</td>
                      <td><strong>{BROWSERZAP_VALUES[row]}</strong></td>
                      {group.items.map((competitor) => (
                        <td key={competitor.slug}>{competitor.values[row]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul>
              {group.items.map((competitor) => (
                <li key={competitor.slug}>
                  <a href={vsPath(competitor.slug)}>BrowserZap vs {competitor.name}</a> — {competitor.summary}
                </li>
              ))}
            </ul>
          </section>
        ))}

        <p className="text-[13px] text-muted">
          &ldquo;Yes&rdquo; means the capability is part of the product. &ldquo;Partial&rdquo; or a qualifier means
          it depends on configuration, the plan or the agent. Prices are the projects&rsquo; published terms on the
          date above; check each source before buying.
        </p>

        <h2>How this comparison was made</h2>
        <p>
          Each tool was checked against its own documentation on {COMPARISON_UPDATED}. The rows cover the
          questions that change the choice: does it run in your existing Chrome profile, can a person approve a
          risky action, is there a hand-off for passwords, can it stop, how does it handle an ambiguous target, can
          it replay a task, and does it expose arbitrary JavaScript. Where a capability depends on a flag, a plan or
          a client, the table says so instead of claiming a plain yes.
        </p>
        <p>
          BrowserZap is one of the products compared, so treat the verdict as an informed opinion, not a neutral
          review. The competitor strengths are listed on every page, and the sources are one click away. Our own
          targeting benchmark, including its limits, is on the <a href="/benchmarks">benchmarks page</a>.
        </p>

        <h2>Questions</h2>
        {FAQS.map((item) => (
          <details key={item.q}>
            <summary>{item.q}</summary>
            <p>{item.a}</p>
          </details>
        ))}

        <h2>Try BrowserZap</h2>
        <p>
          BrowserZap is free on npm. Install it, run one setup command, and ask your agent to open a page. The{' '}
          <a href="/docs">getting-started guide</a> takes about five minutes on Windows, macOS or Linux.
        </p>
        <p>
          <a className="btn-primary" href="/docs" data-ml-goal="signup_click">Get started</a>
        </p>
      </article>
    </main>
  );
}
