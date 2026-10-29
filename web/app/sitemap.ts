import type { MetadataRoute } from 'next';
import { DOCS } from '@/components/docs-nav';

// Static export: generated once at build time.
export const dynamic = 'force-static';

const BASE = 'https://browserzap.com';

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ['/', ...DOCS.map((d) => d.href), '/benchmarks', '/security', '/privacy', '/terms'];
  return pages.map((path) => ({
    url: `${BASE}${path === '/' ? '/' : path}`,
    changeFrequency: path.startsWith('/docs') || path === '/' ? 'weekly' : 'monthly',
    priority: path === '/' ? 1 : path === '/docs' ? 0.9 : 0.6,
  }));
}
