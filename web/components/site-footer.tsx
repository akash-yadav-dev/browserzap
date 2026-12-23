import { Mark } from '@/components/mark';
import { COMPETITORS, COMPARE_PATH, SITE, vsPath } from '@/lib/site';

const PRODUCT = [
  { href: '/#demo', label: 'How it works' },
  { href: '/use-cases', label: 'Use cases' },
  { href: '/docs', label: 'Docs' },
  { href: '/benchmarks', label: 'Benchmarks' },
  { href: '/#pricing', label: 'Pricing' },
  { href: '/ideas', label: 'Roadmap and ideas' },
];

const TRUST = [
  { href: '/security', label: 'Security' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
];

const AGENT_FILES = [
  { href: '/llms.txt', label: 'llms.txt' },
  { href: '/llms-full.txt', label: 'llms-full.txt' },
  { href: '/pricing.md', label: 'pricing.md' },
  { href: '/sitemap.xml', label: 'sitemap.xml' },
  { href: '/robots.txt', label: 'robots.txt' },
  { href: '/.well-known/security.txt', label: 'security.txt' },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="wrap grid gap-10 py-14 text-[14px] sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1.4fr_1fr_1fr]">
        <div>
          <p className="flex items-center gap-2.5 text-[17px] font-semibold">
            <Mark className="size-7 shrink-0" />
            BrowserZap
          </p>
          <p className="mt-2 max-w-xs text-muted">
            Local-first browser control for AI agents. Your Chrome, your logins, your approval.
          </p>
          <p className="mt-4">
            <a
              href={SITE.social.x}
              rel="me noopener noreferrer"
              aria-label={`Follow BrowserZap's maker on X (${SITE.social.handle})`}
              className="text-muted"
            >
              X {SITE.social.handle}
            </a>
          </p>
          <p className="mt-2">
            <a className="text-muted" href={`mailto:${SITE.contact}`}>{SITE.contact}</a>
          </p>
          {/* Extension Club badge, in the page source (their listing goes live when it finds the link; never add
              rel="nofollow" or render it from JavaScript). Dark theme: their snippet exactly. Light theme: the same
              link with theme=light. The image host is allowed in public/_headers (img-src). */}
          <div className="mt-5">
            <span className="hidden dark:inline-block">
              <a href="https://www.extensionclub.com/extension/browserzap?ref=badge" target="_blank" rel="noopener">
                <img src="https://www.extensionclub.com/api/badge/browserzap?theme=dark" alt="Featured on Extension Club" width="176" height="54" loading="lazy" />
              </a>
            </span>
            <span className="inline-block dark:hidden">
              <a href="https://www.extensionclub.com/extension/browserzap?ref=badge" target="_blank" rel="noopener">
                <img src="https://www.extensionclub.com/api/badge/browserzap?theme=light" alt="Featured on Extension Club" width="176" height="54" loading="lazy" />
              </a>
            </span>
          </div>
        </div>

        <nav aria-label="Product">
          <p className="eyebrow mb-3">Product</p>
          <ul className="space-y-2">
            {PRODUCT.map((link) => (
              <li key={link.href}>
                <a className="text-muted no-underline hover:text-fg" href={link.href}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label="Compare">
          <p className="eyebrow mb-3">Compare</p>
          <ul className="space-y-2">
            <li>
              <a className="font-medium text-fg no-underline hover:text-brand" href={COMPARE_PATH}>
                All comparisons
              </a>
            </li>
            {COMPETITORS.map((competitor) => (
              <li key={competitor.slug}>
                <a className="text-muted no-underline hover:text-fg" href={vsPath(competitor.slug)}>
                  vs {competitor.name}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label="Trust">
          <p className="eyebrow mb-3">Trust</p>
          <ul className="space-y-2">
            {TRUST.map((link) => (
              <li key={link.href}>
                <a className="text-muted no-underline hover:text-fg" href={link.href}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div>
          <p className="eyebrow mb-3">For agents</p>
          <ul className="space-y-2">
            {AGENT_FILES.map((file) => (
              <li key={file.href}>
                <a className="font-mono text-[13px] text-muted no-underline hover:text-fg" href={file.href}>
                  {file.label}
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-muted">Machine-readable pages for assistants and crawlers.</p>
        </div>
      </div>

      <div className="wrap flex flex-col gap-2 border-t border-line py-6 text-[13px] text-muted sm:flex-row sm:items-center sm:justify-between">
        <p>© 2026 BrowserZap. Open source under {SITE.license}.</p>
        <p>
          <a className="text-muted" href={`mailto:${SITE.securityContact}`}>{SITE.securityContact}</a>
        </p>
      </div>
    </footer>
  );
}
