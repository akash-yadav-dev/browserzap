/**
 * The docs sidebar and the "next release" badge.
 *
 * Features merged after 0.5.0 are documented now but marked, because npm still
 * serves 0.5.0 until the next release is tested and published.
 */

export const DOCS = [
  { href: '/docs', label: 'Getting started' },
  { href: '/docs/how-it-works', label: 'How it works' },
  { href: '/docs/tools', label: 'Tools' },
  { href: '/docs/comment-mode', label: 'Comment mode', next: true },
  { href: '/docs/workflows', label: 'Workflows' },
  { href: '/docs/debugging', label: 'Console & network', next: true },
  { href: '/docs/files', label: 'Uploads & downloads', next: true },
  { href: '/docs/profiles', label: 'Chrome profiles' },
  { href: '/docs/platforms', label: 'Edge, WSL, macOS' },
  { href: '/docs/configuration', label: 'Configuration' },
  { href: '/docs/troubleshooting', label: 'Troubleshooting' },
  { href: '/docs/changelog', label: 'Changelog' },
];

export function NextBadge({ short = false }: { short?: boolean }) {
  return (
    <span className="ml-1.5 inline-block whitespace-nowrap rounded-full bg-brand-soft px-2 py-px align-middle font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-brand">
      {short ? 'next' : 'next release'}
    </span>
  );
}

/** A note at the top of a page whose feature is merged but not yet on npm. */
export function NextReleaseNote() {
  return (
    <p className="rounded-xl bg-brand-soft px-4 py-3 text-[14px] text-fg">
      <strong>Next release.</strong> This is built and tested, and ships in the next version.
      Version 0.5.0 on npm does not have it yet; this page will drop the note when it does.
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
  return (
    <main id="main" className="wrap py-12 sm:py-16">
      <div className="grid gap-10 lg:grid-cols-[220px_1fr]">
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <DocsNav current={current} />
        </aside>
        <article className="prose-doc min-w-0 max-w-3xl">{children}</article>
      </div>
    </main>
  );
}
