import type { Metadata } from 'next';
import Script from 'next/script';
import './globals.css';
import { SiteHeader } from '@/components/site-header';
import { SiteFooter } from '@/components/site-footer';
import { JsonLd } from '@/components/json-ld';
import { organizationSchema, websiteSchema } from '@/lib/schema';
import { availability, SITE } from '@/lib/site';

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: {
    default: `${SITE.name}: ${SITE.tagline}`,
    template: `%s · ${SITE.name}`,
  },
  description: SITE.description,
  applicationName: SITE.name,
  authors: [{ name: SITE.author.name, url: SITE.author.url }],
  creator: SITE.author.name,
  publisher: SITE.name,
  category: 'Developer tools',
  icons: { icon: '/favicon.svg', apple: '/apple-touch-icon.png' },
  openGraph: {
    type: 'website',
    siteName: SITE.name,
    url: `${SITE.url}/`,
    locale: 'en_US',
    title: `${SITE.name}: ${SITE.tagline}`,
    description: SITE.description,
    images: [{ url: '/og.png', width: 1200, height: 630, alt: `${SITE.name} — ${SITE.tagline}` }],
  },
  twitter: {
    card: 'summary_large_image',
    creator: SITE.social.handle,
    title: `${SITE.name}: ${SITE.tagline}`,
    description: SITE.description,
    images: ['/og.png'],
  },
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
        <JsonLd data={[organizationSchema(), websiteSchema()]} />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <div className="border-b border-line bg-soft px-4 py-2 text-center text-[13px]">
          <p className="text-muted">
            <span className="font-medium text-fg">{availability}</span> · Chrome on Windows (Edge works too; macOS and Linux in testing) · free during early access ·{' '}
            <a href="/compare">Compare tools</a> · <a href="/docs">Get started</a>
          </p>
        </div>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
