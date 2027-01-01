/**
 * Which requests are not the page's own work, and so never explain a slow page.
 *
 * Antivirus web protection and other extensions inject requests into every page
 * they see. Kaspersky's
 * `https://gc.kes.v2.scr.kaspersky-labs.com/<guid>/<guid>/longpooling` is a
 * long-poll that never completes; a pending one of those made a perfectly
 * loaded page report `likelyCause: "server_slow"` and named the antivirus host
 * as the `slowestRequest` (defect D-32, docs/AUDIT.md AU-12).
 *
 * The page is not waiting on those connections, so diagnosis ignores them. Keep
 * every injected host, scheme, path token and resource type in this one list:
 * tests/request-filter.test.mjs pins it down.
 */

/**
 * Hosts, and their subdomains, of security suites that inject their own
 * long-poll or beacon traffic into pages. Suffix match, so
 * `gc.kes.v2.scr.kaspersky-labs.com` is covered by `kaspersky-labs.com`.
 */
export const INJECTED_HOSTS: readonly string[] = [
  'kaspersky-labs.com',
  'kaspersky.com',
  'avast.com',
  'avg.com',
  'bitdefender.com',
  'bitdefender.net',
  'eset.com',
  'mcafee.com',
  'norton.com',
  'symantec.com',
];

/** Schemes a page cannot load its own content from: another program's code. */
const INJECTED_SCHEMES = new Set(['chrome-extension:', 'moz-extension:', 'safari-web-extension:']);

/** Path tokens of long-lived connections that are deliberately never finished. */
export const STREAMING_PATH_TOKENS: readonly string[] = ['longpoll', 'longpooling', 'eventsource', 'socket'];

/** Resource types that are streams rather than work (CDP spells them EventSource and WebSocket). */
const STREAMING_TYPES = new Set(['eventsource', 'websocket']);

/**
 * Is this resource a stream — a WebSocket or an EventSource?
 *
 * A stream is never "the page still loading": an open socket would otherwise
 * hold every step up for ever, so it is excluded from settle and from the
 * `page_network` list. It is still captured, in its own ring buffer
 * (`devlog.ts` streams) and read by `page_stream`, because what comes down a
 * socket is exactly what an agent debugging a live app needs to see.
 */
export function isStreamType(type: string): boolean {
  return STREAMING_TYPES.has(type.toLowerCase());
}

/**
 * Hosts that are not the page's work and never explain a slow page: analytics
 * and telemetry beacons. They are kept in `page_network` for debugging, but they
 * never count as "the page is still busy" — a dashboard that reports every few
 * seconds would otherwise never look quiet.
 */
export const TELEMETRY_HOSTS: readonly string[] = [
  'google-analytics.com',
  'analytics.google.com',
  'googletagmanager.com',
  'doubleclick.net',
  'segment.io',
  'segment.com',
  'mixpanel.com',
  'amplitude.com',
  'hotjar.com',
  'fullstory.com',
  'posthog.com',
  'sentry.io',
  'bat.bing.com',
  'connect.facebook.net',
  // Ad networks: an ad that keeps loading is not the page working (a drop on SortableJS's demo waited the full 5 s
  // settle for Carbon ads, backlog E-22).
  'carbonads.net',
  'carbonads.com',
  'buysellads.com',
  'buysellads.net',
  'googlesyndication.com',
  'adservice.google.com',
  'googleadservices.com',
  'amazon-adsystem.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'casalemedia.com',
];

export function isTelemetry(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return TELEMETRY_HOSTS.some((known) => host === known || host.endsWith(`.${known}`));
}

/**
 * Does a request path match a recorded fragment? Case-insensitive, and a `*` in
 * the fragment stands for any characters: the recorder replaces id-looking path
 * segments with `*` (`/api/orders/10172` → `/api/orders/*`), so replay can name
 * the request without keeping its id (0.6.0 step expectations).
 */
export function requestPathMatches(path: string, pattern: string): boolean {
  const hay = path.toLowerCase();
  const needle = pattern.toLowerCase();
  if (!needle.includes('*')) return hay.includes(needle);
  let at = 0;
  for (const part of needle.split('*')) {
    if (!part) continue;
    const found = hay.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

function injectedSource(url: URL): boolean {
  if (INJECTED_SCHEMES.has(url.protocol.toLowerCase())) return true;
  const host = url.hostname.toLowerCase();
  return INJECTED_HOSTS.some((known) => host === known || host.endsWith(`.${known}`));
}

/**
 * Retry safety needs a narrower exception than page readiness. A normal
 * site can submit to a vendor API. Ignore only the observed injection host
 * on unrelated pages, never the general list of security vendor domains.
 */
export function isInjectedRequest(rawUrl: string, documentURL?: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (INJECTED_SCHEMES.has(url.protocol)) return true;
    if (!documentURL || url.host !== 'gc.kes.v2.scr.kaspersky-labs.com') return false;
    const page = new URL(documentURL);
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return false;
    return url.protocol === page.protocol && !injectedSource(page);
  } catch {
    return false;
  }
}

export function isInjectedOrStreaming(rawUrl: string, type: string): boolean {
  if (isStreamType(type)) return true;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (injectedSource(url)) return true;
  const path = url.pathname.toLowerCase();
  return STREAMING_PATH_TOKENS.some((token) => path.includes(token));
}
