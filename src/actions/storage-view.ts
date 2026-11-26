/**
 * `page_storage` (0.9.1): what the session tab stores — as metadata only, never
 * values.
 *
 * The question behind it is "is the login actually set?", which a token answers
 * no better than its name, domain, path and size do. So:
 *
 *   - `cookies` reads Network.getCookies for the tab's own URL and keeps each
 *     cookie's name, domain, path, expiry, httpOnly, secure, sameSite and size.
 *     The cookie's value is never read, never held, never returned: the CDP
 *     cookie shape this module uses has no `value` field at all.
 *   - `local` / `session` run one fixed function in the page's isolated world
 *     (`storageKeySizes`) that returns each key with its value's size in bytes.
 *     The value is measured inside the page and never leaves it.
 *
 * Read-only, bounded (50 entries by default, 100 at most), through the debugger
 * BrowserZap already holds. Nothing here writes to the page or its storage.
 */

import type { ActionResult } from '../types/protocol';
import { originAllowed, originOf, pageState, type ActionContext, type Params } from './context';
import { cdp, ensureDebuggerAttached, ensureNetworkDomain } from './input';
import { ActionFailure, completed, failed } from './results';

/** Rows returned when the call does not ask: 50, as in the schema (bridge-server/limits.js DEFAULT_STORAGE_ITEMS). */
const DEFAULT_LIMIT = 50;
/** The schema's own maximum (bridge-server/limits.js MAX_STORAGE_ITEMS). */
const MAX_LIMIT = 100;
/** Entries whose size is measured before the answer is cut: a page with thousands of keys is not re-read. */
const MAX_SCANNED = 1000;
const KEY_MAX = 200;

type StorageKind = 'cookies' | 'local' | 'session';

/** A CDP cookie, of what is kept. There is deliberately no `value` field here. */
interface CdpCookie {
  name?: string;
  domain?: string;
  path?: string;
  expires?: number;
  size?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  sameSite?: string;
}

export interface CookieMeta {
  name: string;
  domain: string;
  path: string;
  /** Seconds since the epoch, or −1 for a session cookie (as Chrome reports it). */
  expires: number;
  session: boolean;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  /** The cookie's size in bytes, as Chrome computed it. */
  size: number;
}

export interface ItemMeta {
  key: string;
  /** Bytes of the stored value — its size, never its content. */
  size: number;
  /** Whether this key is exactly the one the call named. Only present when `key` was given. */
  matches?: boolean;
}

/**
 * Runs in the page's isolated world (chrome.scripting): key names and value sizes in bytes, never a value.
 * Self-contained — it may not reference anything outside its own body.
 */
function storageKeySizes(local: boolean, max: number): { ok: boolean; entries?: Array<[string, number]>; error?: string } {
  try {
    const store = local ? window.localStorage : window.sessionStorage;
    const encoder = new TextEncoder();
    const entries: Array<[string, number]> = [];
    for (let i = 0; i < store.length && entries.length < max; i += 1) {
      const name = store.key(i);
      if (name === null) continue;
      entries.push([name, encoder.encode(store.getItem(name) ?? '').length]);
    }
    return { ok: true, entries };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function clip(text: string, max = KEY_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Chrome reports Strict/Lax/None; lower case reads better and matches the page's own API. */
function sameSiteOf(value: string | undefined): string | null {
  return typeof value === 'string' && value ? value.toLowerCase() : null;
}

/** The page must be a real http(s) page the session may act on — the same gate every page action uses. */
async function requirePage(ctx: ActionContext): Promise<{ url: string; origin: string }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(ctx.tabId);
  } catch {
    throw new ActionFailure('NO_ACTIVE_TAB', 'The session tab no longer exists.');
  }
  const url = tab.url ?? '';
  if (!/^https?:/i.test(url)) {
    throw new ActionFailure(
      'UNSUPPORTED_PAGE',
      url === 'about:blank' || !url
        ? 'This tab has no web page yet.'
        : `BrowserZap only reads storage on http(s) pages; this tab shows ${url.split(':')[0]}:.`,
      { nextAction: 'Call browser_navigate with an http(s) URL.' },
    );
  }
  const origin = originOf(url);
  if (!originAllowed(ctx, origin)) {
    throw new ActionFailure('POLICY_BLOCKED', `${origin} is outside the allowed origins for this session.`);
  }
  return { url, origin };
}

/** Every cookie Chrome would send to this URL — without their values. */
async function readCookies(tabId: number, url: string): Promise<CdpCookie[]> {
  const read = async (): Promise<CdpCookie[]> => {
    const result = await cdp<{ cookies?: CdpCookie[] }>(tabId, 'Network.getCookies', { urls: [url] });
    return result.cookies ?? [];
  };
  try {
    return await read();
  } catch (first) {
    // The Network domain comes on with the debugger. A session attached by a path
    // that skipped it (an old worker, another extension's tab) gets it here — through
    // input.ts's one owner, never with a bare Network.enable: that would replace the
    // response buffers page_request and page_har read a body back from.
    const enabled = await ensureNetworkDomain(tabId).then(() => true).catch(() => false);
    if (!enabled) throw first;
    return read();
  }
}

/**
 * `page_storage { kind, key?, limit? }`.
 *
 * `cookies` → name, domain, path, expires, httpOnly, secure, sameSite and size.
 * `local` / `session` → key and size, and whether a key is the one named.
 * No cookie value and no stored value is ever read into the result or logged.
 */
export async function doStorage(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  // No kind: cookies, the usual question ("is the login set?"); one call fewer for the agent.
  const kindParam = params.kind ?? 'cookies';
  const kind: StorageKind | null = kindParam === 'cookies'
    ? 'cookies'
    : kindParam === 'local'
      ? 'local'
      : kindParam === 'session'
        ? 'session'
        : null;
  if (!kind) {
    return failed(id, 'INVALID_ARGUMENT', 'page_storage needs kind "cookies", "local" or "session".', {
      nextAction: 'Call page_storage with kind "cookies" (cookie metadata), "local" (localStorage keys) or "session" (sessionStorage keys).',
    }, await pageState(ctx.tabId));
  }
  const key = typeof params.key === 'string' && params.key !== '' ? params.key : null;
  const requested = Number(params.limit);
  const limit = Number.isFinite(requested) && requested >= 1
    ? Math.min(Math.floor(requested), MAX_LIMIT)
    : DEFAULT_LIMIT;

  const page = await requirePage(ctx);
  try {
    await ensureDebuggerAttached(ctx.tabId);
  } catch (err) {
    return failed(id, 'PERMISSION_REQUIRED',
      `Chrome refused BrowserZap's debugger, so nothing was read (${err instanceof Error ? err.message : String(err)}).`, {
        nextAction: 'Ask the user to allow BrowserZap to control this tab, or to hand control back in the side panel.',
      }, await pageState(ctx.tabId));
  }

  if (kind === 'cookies') {
    let cookies: CdpCookie[] = [];
    try {
      cookies = await readCookies(ctx.tabId, page.url);
    } catch (err) {
      return failed(id, 'INTERNAL',
        `Chrome could not read this tab's cookies: ${err instanceof Error ? err.message : String(err)}.`, {
          nextAction: 'The page may have navigated while it was read. Repeat page_storage once it is quiet.',
        }, await pageState(ctx.tabId));
    }
    const matched = key === null ? cookies : cookies.filter((cookie) => cookie.name === key);
    const entries: CookieMeta[] = matched.slice(0, limit).map((cookie) => ({
      name: clip(String(cookie.name ?? '')),
      domain: clip(String(cookie.domain ?? '')),
      path: clip(String(cookie.path ?? ''), 120),
      expires: Number(cookie.expires ?? -1),
      session: cookie.session === true || Number(cookie.expires ?? -1) <= 0,
      httpOnly: cookie.httpOnly === true,
      secure: cookie.secure === true,
      sameSite: sameSiteOf(cookie.sameSite),
      size: Number(cookie.size ?? 0),
    }));
    const truncated = matched.length > entries.length;
    return completed(id, [
      `${entries.length} cookie${entries.length === 1 ? '' : 's'} for this page`,
      key === null ? '' : ` matching "${clip(key, 60)}"`,
      `: name, domain, path, expiry, flags and size — never the value.`,
      truncated ? ` Showing ${entries.length} of ${matched.length}.` : '',
      entries.length
        ? ''
        : key === null
          ? ' No cookie at all, which is a real answer: the page stores nothing while it is not logged in.'
          : ' No cookie has that name, which is a real answer: the name is missing, or the cookie is for another domain or path.',
    ].join(''), {
      evidence: { kind, returned: entries.length, total: matched.length, valuesReturned: false },
      payload: {
        storage: { kind, origin: page.origin, entries, total: matched.length, truncated, valuesReturned: false },
      },
      nextAction: 'A cookie that is missing (or for the wrong domain or path) is why a login does not stick. Values are never read; to see the page itself, use page_console or a screenshot_capture.',
    }, await pageState(ctx.tabId));
  }

  // localStorage / sessionStorage of the tab's own origin. Chrome does not give an extension's debugger the
  // DOMStorage domain ("'DOMStorage.enable' wasn't found"), so the keys are read by a fixed function in the page's
  // isolated world, which shares the page's storage. It returns key names and byte sizes only: the values are
  // measured inside the page and never leave it.
  let raw: Array<[string, number]> = [];
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: ctx.tabId, frameIds: [0] },
      func: storageKeySizes,
      args: [kind === 'local', MAX_SCANNED + 1],
    });
    const result = frame?.result as { ok: boolean; entries?: Array<[string, number]>; error?: string } | undefined;
    if (!result?.ok) throw new Error(result?.error ?? 'no answer from the page');
    raw = Array.isArray(result.entries) ? result.entries : [];
  } catch (err) {
    return failed(id, 'INTERNAL',
      `Chrome could not read this tab's ${kind === 'local' ? 'localStorage' : 'sessionStorage'}: ${err instanceof Error ? err.message : String(err)}.`, {
        nextAction: 'The page may have navigated while it was read, or this origin keeps no storage for the tab. Repeat page_storage once the page is quiet.',
      }, await pageState(ctx.tabId));
  }

  const entries: ItemMeta[] = [];
  let total = 0;
  let scanned = 0;
  for (const entry of raw) {
    if (scanned >= MAX_SCANNED) break;
    scanned += 1;
    if (!Array.isArray(entry)) continue;
    const name = String(entry[0] ?? '');
    if (key !== null && name !== key) continue;
    total += 1;
    if (entries.length >= limit) continue;
    // Measured in the page (storageKeySizes): no value ever reached this worker.
    const size = Number.isFinite(entry[1]) ? Number(entry[1]) : 0;
    entries.push({ key: clip(name), size, ...(key === null ? {} : { matches: name === key }) });
  }
  const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
  const truncated = total > entries.length || raw.length > scanned;
  const store = kind === 'local' ? 'localStorage' : 'sessionStorage';
  return completed(id, [
    entries.length
      ? `${store} holds ${entries.length} key${entries.length === 1 ? '' : 's'} for ${page.origin}${key === null ? '' : ` matching "${clip(key, 60)}"`} (${bytes} bytes in all): key and size, never the value.`
      : `${store} holds no key for ${page.origin}${key === null ? '' : ` matching "${clip(key, 60)}"`}, which is a real answer: nothing is stored there.`,
    truncated ? ` Showing ${entries.length} of ${total}${raw.length > scanned ? ` (stopped after ${scanned} entries)` : ''}.` : '',
  ].join(''), {
    evidence: { kind, returned: entries.length, total, valuesReturned: false },
    payload: {
      storage: {
        kind,
        origin: page.origin,
        entries,
        total,
        bytes,
        truncated,
        valuesReturned: false,
      },
    },
    nextAction: 'A key that is missing (or empty) is why a session does not resume. Values are never read; to see how the page behaves, use page_console.',
  }, await pageState(ctx.tabId));
}
