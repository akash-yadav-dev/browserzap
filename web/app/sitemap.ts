import type { MetadataRoute } from 'next';
import { COMPETITORS, COMPARE_PATH, DOCS, SITE, vsPath } from '@/lib/site';

// Static export: generated once at build time.
export const dynamic = 'force-static';

type Page = { path: string; priority: number; changeFrequency: 'weekly' | 'monthly' | 'yearly' };

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date(SITE.lastUpdated);
  const pages: Page[] = [
    { path: '/', priority: 1, changeFrequency: 'weekly' },
    { path: '/use-cases', priority: 0.8, changeFrequency: 'monthly' },
    { path: COMPARE_PATH, priority: 0.8, changeFrequency: 'monthly' },
    ...COMPETITORS.map((competitor) => ({
      path: vsPath(competitor.slug),
      priority: 0.8,
      changeFrequency: 'monthly' as const,
    })),
    ...DOCS.map((doc) => ({ path: doc.href, priority: 0.8, changeFrequency: 'weekly' as const })),
    { path: '/benchmarks', priority: 0.7, changeFrequency: 'monthly' },
    { path: '/ideas', priority: 0.6, changeFrequency: 'weekly' },
    { path: '/security', priority: 0.6, changeFrequency: 'monthly' },
    { path: '/privacy', priority: 0.4, changeFrequency: 'yearly' },
    { path: '/terms', priority: 0.3, changeFrequency: 'yearly' },
  ];

  return pages.map((page) => ({
    url: `${SITE.url}${page.path === '/' ? '/' : page.path}`,
    lastModified,
    changeFrequency: page.changeFrequency,
    priority: page.priority,
  }));
}
