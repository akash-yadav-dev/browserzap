import { Mark } from '@/components/mark';

const PRODUCT = [
  { href: '/#demo', label: 'How it works' },
  { href: '/compare', label: 'Compare' },
  { href: '/docs', label: 'Docs' },
  { href: '/benchmarks', label: 'Benchmarks' },
  { href: '/#pricing', label: 'Pricing' },
];

const TRUST = [
  { href: '/security', label: 'Security' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="wrap grid gap-10 py-14 text-[14px] sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr]">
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
              href="https://x.com/akashyadav_dev"
              rel="me noopener noreferrer"
              aria-label="Follow BrowserZap's maker on X (@akashyadav_dev)"
              className="text-muted"
            >
              X @akashyadav_dev
            </a>
          </p>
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

        <nav aria-label="Legal">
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
          <p className="eyebrow mb-3">Contact</p>
          <ul className="space-y-2">
            <li>
              <a className="text-muted no-underline hover:text-fg" href="mailto:hello@browserzap.com">
                hello@browserzap.com
              </a>
            </li>
            <li>
              <a className="text-muted no-underline hover:text-fg" href="mailto:security@browserzap.com">
                security@browserzap.com
              </a>
            </li>
          </ul>
        </div>
      </div>

      <div className="wrap border-t border-line py-6 text-[13px] text-muted">© 2026 BrowserZap. All rights reserved.</div>
    </footer>
  );
}
