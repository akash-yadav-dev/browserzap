import type { Metadata } from 'next';
import Script from 'next/script';
import './globals.css';
import { SiteHeader } from '@/components/site-header';
import { SiteFooter } from '@/components/site-footer';

export const metadata: Metadata = {
  metadataBase: new URL('https://browserzap.com'),
  title: {
    default: 'BrowserZap: MCP browser automation in your own Chrome (coming soon)',
    template: '%s · BrowserZap',
  },
  description:
    'BrowserZap is coming soon. An MCP browser automation tool: Claude Code, Codex or any AI agent works in your own logged-in Chrome, with exact clicks, your approval for anything risky, slow-site diagnosis and record-once workflows.',
  icons: { icon: '/favicon.svg', apple: '/apple-touch-icon.png' },
  openGraph: {
    type: 'website',
    siteName: 'BrowserZap',
    url: 'https://browserzap.com/',
    images: [{ url: '/og.png', width: 1200, height: 630 }],
  },
  twitter: { card: 'summary_large_image', creator: '@akashyadav_dev' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Loaded as a file, never inline: the site's CSP is script-src 'self'. */}
        <script src="/theme.js" />
        <link rel="preload" href="/fonts/newsreader-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="" />
        <link rel="preload" href="/fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="" />
        <meta name="theme-color" content="#fafafa" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#0d0d0d" media="(prefers-color-scheme: dark)" />
        {/* Self-hosted analytics: allowed by the CSP in public/_headers. */}
        <Script
          defer
          data-website-id="5b101t4z4l2b4c2l"
          src="https://minilytics.akashdev.pro/js/script.js"
          strategy="afterInteractive"
        />
      </head>
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <div className="border-b border-line bg-soft px-4 py-2 text-center text-[13px]">
          <p className="text-muted">
            <span className="font-medium text-fg">Coming soon.</span> BrowserZap is not available yet —{' '}
            <a href="/#early-access">get notified at launch</a>.
          </p>
        </div>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
