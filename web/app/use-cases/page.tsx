import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { articleSchema, breadcrumbSchema, itemListSchema } from '@/lib/schema';
import { OG_IMAGES, SITE, USE_CASES } from '@/lib/site';

const TITLE = 'BrowserZap use cases: real browser work for AI agents';
const DESCRIPTION =
  'Concrete workflows for Claude Code, Codex and Cursor: fill a form for every row, switch accounts, use legacy portals, review a UI and debug a page, with approvals.';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: `${SITE.url}/use-cases` },
  openGraph: { type: 'article', images: OG_IMAGES, title: TITLE, description: DESCRIPTION, url: `${SITE.url}/use-cases` },
};

const CRUMBS = [
  { name: 'Home', path: '/' },
  { name: 'Use cases', path: '/use-cases' },
];

export default function UseCasesPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <JsonLd
        data={[
          breadcrumbSchema(CRUMBS),
          articleSchema({
            headline: 'BrowserZap use cases',
            description: DESCRIPTION,
            path: '/use-cases',
          }),
          itemListSchema({
            name: 'BrowserZap use cases',
            description: DESCRIPTION,
            path: '/use-cases',
            items: USE_CASES.map((useCase) => ({
              name: useCase.title,
              path: `/use-cases#${useCase.slug}`,
            })),
          }),
        ]}
      />
      <article className="prose-doc max-w-4xl">
        <p className="eyebrow">Use cases</p>
        <h1>What people use BrowserZap for</h1>
        <p className="lede">
          BrowserZap is a browser control layer for an MCP agent. It is most useful when the work happens in a real
          account, on a site without an API, or on the same form again and again — and when a person must stay in
          control of anything that changes data.
        </p>
        <p className="text-[13px] text-muted">
          Every example below runs through the same tool path as a live agent call: approvals, hand-offs and Stop
          apply.
        </p>

        {USE_CASES.map((useCase) => (
          <section key={useCase.slug} id={useCase.slug}>
            <h2>{useCase.title}</h2>
            <p className="text-[13px] uppercase tracking-[0.08em] text-muted">{useCase.audience}</p>
            <p>{useCase.body}</p>
            <blockquote>
              <p>“{useCase.example}”</p>
            </blockquote>
            <p>
              <a href={useCase.docs}>How it works in the docs</a>
            </p>
          </section>
        ))}

        <h2>Works with the agent you already use</h2>
        <p>
          Any MCP client over stdio can drive BrowserZap. Claude Code and the Codex CLI are tested end to end;
          configuration snippets are included for Cursor, Claude Desktop, Windsurf, Gemini CLI, Cline and others.
        </p>

        <h2>What stays the same in every use case</h2>
        <ul>
          <li>One exact element is targeted; an ambiguous match is refused with candidates.</li>
          <li>Submits, sends, deletions and payments wait for your approval. In bypass mode, only payments do.</li>
          <li>Card and bank details are handed to you, never typed. So are passwords and one-time codes in default mode.</li>
          <li>Stop takes control at any moment; there is no arbitrary JavaScript tool.</li>
          <li>Everything runs locally: no cloud browser, no telemetry.</li>
        </ul>

        <h2>Try it</h2>
        <p>
          Free on npm, about five minutes on Windows, macOS or Linux. The <a href="/docs">getting-started guide</a> covers install,
          setup, connecting your first agent and your first prompt. You can also see how it{' '}
          <a href="/compare">compares with other tools</a>.
        </p>
        <p>
          <a className="btn-primary" href="/docs" data-ml-goal="signup_click">Get started</a>
        </p>
      </article>
    </main>
  );
}
