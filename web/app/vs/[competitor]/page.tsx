import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd } from '@/components/json-ld';
import { articleSchema, breadcrumbSchema, faqSchema } from '@/lib/schema';
import {
  BROWSERZAP_VALUES,
  COMPARISON_UPDATED,
  COMPETITORS,
  COMPARE_PATH,
  MATRIX,
  SITE,
  ZAP_LIMITS,
  vsPath,
} from '@/lib/site';

export const dynamicParams = false;

export function generateStaticParams() {
  return COMPETITORS.map((competitor) => ({ competitor: competitor.slug }));
}

type Props = { params: Promise<{ competitor: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { competitor } = await params;
  const entry = COMPETITORS.find((item) => item.slug === competitor);
  if (!entry) return {};
  const title = `BrowserZap vs ${entry.name}: 2026 comparison`;
  const path = vsPath(entry.slug);
  return {
    title: { absolute: title },
    description: entry.metaDescription,
    alternates: { canonical: `${SITE.url}${path}` },
    openGraph: { type: 'article', title, description: entry.metaDescription, url: `${SITE.url}${path}` },
  };
}

export default async function ComparisonPage({ params }: Props) {
  const { competitor } = await params;
  const entry = COMPETITORS.find((item) => item.slug === competitor);
  if (!entry) notFound();

  const path = vsPath(entry.slug);
  const headline = `BrowserZap vs ${entry.name}`;
  const crumbs = [
    { name: 'Home', path: '/' },
    { name: 'Comparisons', path: COMPARE_PATH },
    { name: entry.name, path },
  ];
  const others = COMPETITORS.filter((item) => item.slug !== entry.slug).slice(0, 3);

  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <JsonLd
        data={[
          breadcrumbSchema(crumbs),
          articleSchema({
            headline,
            description: entry.metaDescription,
            path,
            about: [SITE.name, entry.name],
          }),
          faqSchema(entry.faqs),
        ]}
      />
      <article className="prose-doc max-w-4xl">
        <p className="eyebrow">Comparison · {entry.vendor}</p>
        <h1>{headline}</h1>
        <p className="lede">{entry.summary}</p>
        <p className="text-[13px] text-muted">
          Last checked {COMPARISON_UPDATED} · By {SITE.author.name}, the maker of BrowserZap (affiliation
          disclosed) · Sources at the end.
        </p>

        <h2>The short answer</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="ring-card p-5">
            <p className="font-semibold">Choose {entry.name} if…</p>
            <p className="mt-2 text-muted">{entry.chooseThem}</p>
          </div>
          <div className="ring-card p-5">
            <p className="font-semibold">Choose BrowserZap if…</p>
            <p className="mt-2 text-muted">{entry.chooseZap}</p>
          </div>
        </div>

        <h2>{entry.name} at a glance</h2>
        <table>
          <tbody>
            <tr>
              <th>Vendor</th>
              <td>{entry.vendor}</td>
            </tr>
            <tr>
              <th>Licence</th>
              <td>{entry.license}</td>
            </tr>
            <tr>
              <th>Price</th>
              <td>{entry.price}</td>
            </tr>
            <tr>
              <th>Best for</th>
              <td>{entry.bestFor}</td>
            </tr>
            <tr>
              <th>Runs in</th>
              <td>{entry.runsIn}</td>
            </tr>
          </tbody>
        </table>

        <h2>What {entry.name} does well</h2>
        <ul>
          {entry.competitorWins.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <h2>Where BrowserZap is different</h2>
        <ul>
          {entry.browserzapWins.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <h2>Side by side</h2>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Feature</th>
                <th>BrowserZap</th>
                <th>{entry.name}</th>
              </tr>
            </thead>
            <tbody>
              {MATRIX.map((feature, row) => (
                <tr key={feature}>
                  <td>{feature}</td>
                  <td><strong>{BROWSERZAP_VALUES[row]}</strong></td>
                  <td>{entry.values[row]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[13px] text-muted">
          Checked against {entry.name}&rsquo;s documentation on {COMPARISON_UPDATED}. A qualifier means the capability
          depends on a flag, a plan or the client, not that it is absent.
        </p>

        <h2>How {entry.name} works</h2>
        <p>{entry.howItWorks}</p>

        <h2>In practice</h2>
        <p>{entry.practice}</p>

        <h2>Where BrowserZap is not the right choice</h2>
        <ul>
          {ZAP_LIMITS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <h2>Pricing</h2>
        <p>
          <strong>BrowserZap:</strong> the core is free on npm ({SITE.npmUrl}). Pro — many rows in one run, reports,
          history — is planned and not on sale yet; safety controls are never paid features.
        </p>
        <p>
          <strong>{entry.name}:</strong> {entry.price} ({entry.license}). Prices and terms can change; the source
          links below are the authority.
        </p>

        <h2>Questions</h2>
        {entry.faqs.map((item) => (
          <details key={item.q}>
            <summary>{item.q}</summary>
            <p>{item.a}</p>
          </details>
        ))}

        <h2>Other comparisons</h2>
        <ul>
          {others.map((item) => (
            <li key={item.slug}>
              <a href={vsPath(item.slug)}>BrowserZap vs {item.name}</a>
            </li>
          ))}
          <li>
            <a href={COMPARE_PATH}>All MCP browser tools compared</a>
          </li>
        </ul>

        <h2>Sources</h2>
        <ul>
          {entry.sources.map((source) => (
            <li key={source.url}>
              <a href={source.url} rel="noopener noreferrer">{source.label}</a>
            </li>
          ))}
        </ul>

        <h2>Try BrowserZap</h2>
        <p>
          Free on npm, about five minutes to set up on Windows, macOS or Linux. The <a href="/docs">getting-started guide</a> covers
          install, setup, connecting your first agent and your first prompt.
        </p>
        <p>
          <a className="btn-primary" href="/docs" data-ml-goal="signup_click">Get started</a>
        </p>
      </article>
    </main>
  );
}
