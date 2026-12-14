/**
 * The docs sidebar and the "new" badge.
 *
 * The page list lives in lib/site.ts so the sitemap, llms.txt and the sidebar
 * cannot drift apart.
 */

import { DOCS, SITE } from '@/lib/site';
import { JsonLd } from '@/components/json-ld';
import { articleSchema, breadcrumbSchema } from '@/lib/schema';

export { DOCS };

/** The release these docs features shipped in. Kept separate from the site version. */
const FEATURE_RELEASE = '0.5.5';

export function NextBadge({ short = false, since = FEATURE_RELEASE }: { short?: boolean; since?: string }) {
  return (
    <span className="ml-1.5 inline-block whitespace-nowrap rounded-full bg-brand-soft px-2 py-px align-middle font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-brand">
      {short ? since : `since ${since}`}
    </span>
  );
}

/** A note at the top of a page whose feature became available in its release. */
export function NextReleaseNote({ since = FEATURE_RELEASE }: { since?: string }) {
  return (
    <p className="rounded-xl bg-brand-soft px-4 py-3 text-[14px] text-fg">
      <strong>Available since {since}.</strong> Update the companion with <code>npm install -g browserzap@latest</code> and{' '}
      <code>browserzap setup</code>; Chrome updates the store extension automatically.
    </p>
  );
}

export function DocsNav({ current }: { current: string }) {
  return (
    <nav aria-label="Docs" className="text-[14px]">
      <p className="eyebrow mb-3">Docs</p>
      <ul className="space-y-0.5">
        {DOCS.map((item) => (
          <li key={item.href}>
            <a
              href={item.href}
              aria-current={item.href === current ? 'page' : undefined}
              className={
                item.href === current
                  ? 'block rounded-lg bg-soft px-3 py-1.5 font-medium text-fg no-underline'
                  : 'block rounded-lg px-3 py-1.5 text-muted no-underline hover:bg-soft hover:text-fg'
              }
            >
              {item.label}
              {item.next ? <NextBadge short /> : null}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Page frame: sidebar on wide screens, a link list above the article on small ones. */
export function DocsPage({ current, children }: { current: string; children: React.ReactNode }) {
  const page = DOCS.find((item) => item.href === current);
  const crumbs = [{ name: 'Home', path: '/' }, { name: 'Docs', path: '/docs' }];
  if (page && page.href !== '/docs') crumbs.push({ name: page.label, path: page.href });

  return (
    <main id="main" className="wrap py-12 sm:py-16">
      <JsonLd
        data={[
          breadcrumbSchema(crumbs),
          ...(page
            ? [articleSchema({
                headline: `${page.label} — ${SITE.name} docs`,
                description: page.description,
                path: page.href,
              })]
            : []),
        ]}
      />
      <div className="grid gap-10 lg:grid-cols-[220px_1fr]">
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <DocsNav current={current} />
        </aside>
        <article className="prose-doc min-w-0 max-w-3xl">
          {children}
          <p className="mt-12 border-t border-line pt-6 text-[14px] text-muted">
            <a href="/compare">Compare BrowserZap with Playwright MCP, Chrome DevTools MCP and other MCP browser tools →</a>
          </p>
        </article>
      </div>
    </main>
  );
}
