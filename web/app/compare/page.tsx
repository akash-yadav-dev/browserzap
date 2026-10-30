import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbSchema, faqSchema, itemListSchema } from '@/lib/schema';
import {
  BROWSERZAP_VALUES,
  COMPARISON_UPDATED,
  COMPETITORS,
  COMPARE_PATH,
  MATRIX,
  SITE,
  type Faq,
  vsPath,
} from '@/lib/site';

const TITLE = 'BrowserZap vs other MCP browser tools: 2026 comparison';
const DESCRIPTION =
  'Compare BrowserZap with Playwright MCP, Chrome DevTools MCP, Browser MCP, Browser Use and Puppeteer MCP: real Chrome, approvals, workflows and price.';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: `${SITE.url}${COMPARE_PATH}` },
  openGraph: { type: 'article', title: TITLE, description: DESCRIPTION, url: `${SITE.url}${COMPARE_PATH}` },
};

const FAQS: Faq[] = [
  {
    q: 'Which MCP browser server should I use?',
    a: 'It depends on the job. Playwright MCP is best for cross-browser testing; Chrome DevTools MCP for performance and debugging; Browser MCP for a minimal local setup; Browser Use for autonomous cloud agents; BrowserZap when the agent must work in your own signed-in Chrome with approvals and replayable workflows.',
  },
  {
    q: 'Do these tools work with Claude Code, Codex and Cursor?',
    a: 'Yes. All five speak the Model Context Protocol, so the same client can run any of them. The differences are how they reach the browser, what they let the agent do, and what safety controls sit around it.',
  },
  {
    q: 'Which is safest for actions that spend money or send data?',
    a: 'BrowserZap is built around that case: a click that submits, sends, deletes or pays waits for your approval, passwords and one-time codes are handed to you, and a consequential action is never retried automatically. The other tools rely on the agent and the client for that control.',
  },
  {
    q: 'Why is BrowserZap not open source?',
    a: 'BrowserZap is proprietary software with a free core and a Pro plan planned for heavy automation. The comparison pages say what that means honestly, and every competitor claim links to its own documentation.',
  },
];

const CRUMBS = [
  { name: 'Home', path: '/' },
  { name: 'Comparisons', path: COMPARE_PATH },
];

export default function ComparePage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <JsonLd
        data={[
          breadcrumbSchema(CRUMBS),
          faqSchema(FAQS),
          itemListSchema({
            name: 'BrowserZap vs other MCP browser tools',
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
        <h1>BrowserZap vs other MCP browser tools</h1>
        <p className="lede">
          There are five common ways to give an AI agent a browser over MCP. They are not interchangeable:
          Playwright MCP and Chrome DevTools MCP are aimed at testing and debugging, Browser MCP and Browser Use
          at getting a browser quickly, and BrowserZap at real work in your own Chrome with approval before
          anything risky.
        </p>
        <p className="text-[13px] text-muted">
          Last checked {COMPARISON_UPDATED} · Written by {SITE.author.name}, the maker of BrowserZap (affiliation
          disclosed) · Every competitor claim links to its own documentation on the detail page.
        </p>

        <h2>At a glance</h2>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Feature</th>
                <th>BrowserZap</th>
                {COMPETITORS.map((competitor) => (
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
                  {COMPETITORS.map((competitor) => (
                    <td key={competitor.slug}>{competitor.values[row]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[13px] text-muted">
          &ldquo;Yes&rdquo; means the capability is part of the product. &ldquo;Partial&rdquo; or a qualifier means
          it depends on configuration or on the agent. Prices are the projects&rsquo; published terms on the date
          above; check each source before buying.
        </p>

        <h2>The five comparisons</h2>
        <ul>
          {COMPETITORS.map((competitor) => (
            <li key={competitor.slug}>
              <a href={vsPath(competitor.slug)}>BrowserZap vs {competitor.name}</a> — {competitor.summary}
            </li>
          ))}
        </ul>

        <h2>How this comparison was made</h2>
        <p>
          Each tool was checked against its own documentation on {COMPARISON_UPDATED}. The rows cover the
          questions that change the choice: does it run in your existing Chrome profile, can a person approve a
          risky action, is there a hand-off for passwords, can it stop, how does it handle an ambiguous target, can
          it replay a task, and does it expose arbitrary JavaScript. Where a capability depends on a flag or a
          client, the table says so instead of claiming a plain yes.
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
          <a href="/docs">getting-started guide</a> takes about five minutes on Windows.
        </p>
        <p>
          <a className="btn-primary" href="/docs" data-ml-goal="signup_click">Get started</a>
        </p>
      </article>
    </main>
  );
}
