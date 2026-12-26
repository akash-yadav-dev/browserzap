/**
 * JSON-LD builders. Every page that emits structured data uses these, so the
 * Organization, the product and the FAQ stay identical across the site.
 */

import { FILM, SITE, type Faq } from './site';

const ORG_ID = `${SITE.url}/#organization`;
const SITE_ID = `${SITE.url}/#website`;
const SOFTWARE_ID = `${SITE.url}/#software`;

const ORGANIZATION = {
  '@type': 'Organization',
  '@id': ORG_ID,
  name: SITE.name,
  url: SITE.url,
  logo: `${SITE.url}/logo.svg`,
  image: `${SITE.url}/og.png`,
  email: SITE.contact,
  sameAs: [SITE.social.x, SITE.npmUrl, SITE.storeUrl],
  founder: { '@type': 'Person', name: SITE.author.name, url: SITE.author.url },
};

export function organizationSchema() {
  return { '@context': 'https://schema.org', ...ORGANIZATION };
}

export function websiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': SITE_ID,
    name: SITE.name,
    url: `${SITE.url}/`,
    description: SITE.description,
    inLanguage: 'en',
    publisher: { '@id': ORG_ID },
  };
}

export function filmSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: FILM.name,
    description: FILM.description,
    thumbnailUrl: `${SITE.url}${FILM.poster}`,
    contentUrl: `${SITE.url}${FILM.file}`,
    uploadDate: FILM.date,
    duration: FILM.duration,
    inLanguage: 'en',
    publisher: { '@id': ORG_ID },
  };
}

export function softwareApplicationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    '@id': SOFTWARE_ID,
    name: SITE.name,
    applicationCategory: 'DeveloperApplication',
    applicationSubCategory: 'Browser automation',
    operatingSystem: SITE.platforms,
    description: SITE.longDescription,
    url: `${SITE.url}/`,
    downloadUrl: SITE.npmUrl,
    softwareVersion: SITE.version,
    datePublished: SITE.releasedAt,
    dateModified: SITE.lastUpdated,
    releaseNotes: `${SITE.url}/docs/changelog`,
    license: `${SITE.url}/terms`,
    publisher: { '@id': ORG_ID },
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
      description: SITE.earlyAccess,
    },
    featureList: [
      'MCP browser automation in the user\'s own Chrome',
      'Exact element targeting that refuses ambiguity',
      'Approval before submits, sends, deletions and payments',
      'Password and one-time-code hand-off',
      'Record and replay workflows with new values',
      'Slow-site diagnosis and structured errors',
      'No arbitrary JavaScript execution tool',
      'Drag and drop, canvas editors and cookie banners (0.9)',
      'One request’s headers and response, live streams, HAR and matched CSS, credentials redacted (0.9.1)',
    ],
  };
}

export function faqSchema(faqs: Faq[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };
}

export function breadcrumbSchema(items: Array<{ name: string; path: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: `${SITE.url}${item.path}`,
    })),
  };
}

export function articleSchema({
  headline,
  description,
  path,
  datePublished = SITE.releasedAt,
  dateModified = SITE.lastUpdated,
  about,
}: {
  headline: string;
  description: string;
  path: string;
  datePublished?: string;
  dateModified?: string;
  about?: string[];
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline,
    description,
    url: `${SITE.url}${path}`,
    mainEntityOfPage: `${SITE.url}${path}`,
    image: `${SITE.url}/og.png`,
    datePublished,
    dateModified,
    inLanguage: 'en',
    author: { '@type': 'Person', name: SITE.author.name, url: SITE.author.url },
    publisher: { '@id': ORG_ID },
    ...(about
      ? { about: about.map((name) => ({ '@type': 'SoftwareApplication', name })) }
      : {}),
  };
}

export function itemListSchema({
  name,
  description,
  path,
  items,
}: {
  name: string;
  description: string;
  path: string;
  items: Array<{ name: string; path: string }>;
}) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    description,
    url: `${SITE.url}${path}`,
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      url: `${SITE.url}${item.path}`,
    })),
  };
}
