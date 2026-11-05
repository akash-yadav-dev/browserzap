/**
 * Live style fixes (0.9): the rules, before anything reaches a page.
 *
 * A fix is CSS the agent (or the person, in Settings → Style fixes) writes to
 * try a change without editing a site's code (docs/releases/0.9-backlog.md §ST).
 * Three guardrails live here, pure and tested (tests/style-fixes.test.mjs):
 * - CSS only. The value is inserted as a style sheet and never evaluated, so
 *   there is no JavaScript path to add.
 * - 64 KB per site, measured in UTF-8 bytes across every fix for that origin,
 *   and at most 20 fixes per site.
 * - A selector may not name a BrowserZap overlay host (`data-browserzap-*`), so
 *   a fix can never hide the Stop pill or an approval card. The overlays also
 *   re-assert display/visibility inline (src/engine/overlay.ts, D-0.9-1).
 *
 * `tab` fixes live in the browser session (chrome.storage.session, one list per
 * tab); `site` fixes live in chrome.storage.local under STYLES_KEY, per origin,
 * and are applied again on every page load of that origin.
 */

export type StyleScope = 'tab' | 'site';

export interface StyleFix {
  id: string;
  css: string;
  label: string;
  enabled: boolean;
  createdAt: number;
}

/**
 * A tab fix keeps the origin it was written for: the record lasts until the
 * tab closes, but the CSS only applies on that site, so a fix made for one
 * site never styles whatever else the person opens in the same tab.
 */
export interface TabStyleFix extends StyleFix {
  origin: string;
}

export interface StyleStore {
  version: 1;
  sites: Record<string, StyleFix[]>;
}

/** chrome.storage.local key: site fixes, per origin. */
export const STYLES_KEY = 'bz_styles';
/** chrome.storage.session key: tab fixes, one list per tab id. */
export const TAB_STYLES_KEY = 'bz_styles_tabs';

export const MAX_CSS_BYTES = 64 * 1024;
export const MAX_FIXES_PER_SITE = 20;
export const MAX_LABEL_LENGTH = 80;

const ID_PATTERN = /^st_[a-z0-9]+$/;
const encoder = new TextEncoder();

export function cssBytes(css: string): number {
  return encoder.encode(css).length;
}

export function isStyleOrigin(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\/[^/?#]+$/.test(value);
}

export function newStyleId(now = Date.now()): string {
  return `st_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeLabel(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH) : '';
}

/** Comments are stripped first: prose may mention an attribute that no selector names. */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/**
 * True when a rule's selector names one of BrowserZap's overlay hosts. Every
 * rule is read as "the text before its `{`"; an at-rule prelude starts with `@`
 * and its body is read the same way, so `@media … { [data-browserzap-control]
 * { … } }` is caught. Declarations are skipped (`;` and `}` reset the text).
 */
export function selectorTargetsOverlay(css: string): boolean {
  let prelude = '';
  for (const char of withoutComments(css)) {
    if (char === '{') {
      const selector = prelude.trim();
      if (!selector.startsWith('@') && /data-browserzap-/i.test(selector)) return true;
      prelude = '';
      continue;
    }
    if (char === '}' || char === ';') {
      prelude = '';
      continue;
    }
    prelude += char;
  }
  return false;
}

export type CssChecked = { ok: true; css: string } | { ok: false; message: string };

/** What `style_apply` accepts: non-empty CSS, within the cap, never aimed at our overlays. */
export function validateCss(raw: unknown): CssChecked {
  if (typeof raw !== 'string') return { ok: false, message: 'css must be a string of CSS.' };
  const css = raw.trim();
  if (!css) return { ok: false, message: 'The CSS is empty.' };
  if (cssBytes(css) > MAX_CSS_BYTES) {
    return { ok: false, message: `The CSS is larger than ${MAX_CSS_BYTES / 1024} KB.` };
  }
  if (selectorTargetsOverlay(css)) {
    return {
      ok: false,
      message: "The CSS targets BrowserZap's own overlays (data-browserzap-*), which must stay visible. Use another selector.",
    };
  }
  return { ok: true, css };
}

function normalizeFix(raw: unknown): StyleFix | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) return null;
  const checked = validateCss(entry.css);
  if (!checked.ok) return null;
  const createdAt = Number(entry.createdAt);
  return {
    id: entry.id,
    css: checked.css,
    label: normalizeLabel(entry.label),
    enabled: entry.enabled !== false,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
  };
}

/** Whatever is stored, a valid store comes out: bad origins, fixes and duplicates are dropped. */
export function normalizeStyles(raw: unknown): StyleStore {
  const sites: Record<string, StyleFix[]> = {};
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as { sites?: unknown }).sites
    : undefined;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    for (const [origin, list] of Object.entries(source as Record<string, unknown>)) {
      if (!isStyleOrigin(origin) || !Array.isArray(list)) continue;
      const fixes: StyleFix[] = [];
      let bytes = 0;
      for (const item of list) {
        const fix = normalizeFix(item);
        if (!fix || fixes.some((f) => f.id === fix.id)) continue;
        const size = cssBytes(fix.css);
        if (fixes.length >= MAX_FIXES_PER_SITE || bytes + size > MAX_CSS_BYTES) continue;
        bytes += size;
        fixes.push(fix);
      }
      if (fixes.length) sites[origin] = fixes;
    }
  }
  return { version: 1, sites };
}

/** The per-tab lists of tab-scope fixes; keys that are not tab ids, and entries without an origin, are dropped. */
export function normalizeTabStyles(raw: unknown): Record<string, TabStyleFix[]> {
  const out: Record<string, TabStyleFix[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+$/.test(key) || !Array.isArray(list)) continue;
    const fixes: TabStyleFix[] = [];
    for (const item of list) {
      const origin = (item as { origin?: unknown } | null)?.origin;
      const fix = normalizeFix(item);
      if (!fix || !isStyleOrigin(origin) || fixes.some((f) => f.id === fix.id)) continue;
      fixes.push({ ...fix, origin });
      if (fixes.length >= MAX_FIXES_PER_SITE) break;
    }
    if (fixes.length) out[key] = fixes;
  }
  return out;
}

export function siteStyles(store: StyleStore, origin: string): StyleFix[] {
  return store.sites[origin] ?? [];
}

export function siteStyleBytes(store: StyleStore, origin: string): number {
  return siteStyles(store, origin).reduce((sum, fix) => sum + cssBytes(fix.css), 0);
}

export type AddStyle =
  | { ok: true; store: StyleStore; fix: StyleFix }
  | { ok: false; message: string };

/** Add one site fix, enforcing the per-site cap. The caller saves the returned store. */
export function addSiteStyle(
  store: StyleStore,
  origin: string,
  input: { css: unknown; label?: unknown },
  now = Date.now(),
): AddStyle {
  if (!isStyleOrigin(origin)) return { ok: false, message: 'Style fixes are saved per site; this page has no http(s) origin.' };
  const checked = validateCss(input.css);
  if (!checked.ok) return checked;
  const fixes = siteStyles(store, origin);
  if (fixes.length >= MAX_FIXES_PER_SITE) {
    return { ok: false, message: `This site already has ${MAX_FIXES_PER_SITE} style fixes; remove one first.` };
  }
  const size = cssBytes(checked.css);
  if (siteStyleBytes(store, origin) + size > MAX_CSS_BYTES) {
    return { ok: false, message: `This site's style fixes are limited to ${MAX_CSS_BYTES / 1024} KB in total.` };
  }
  const fix: StyleFix = {
    id: newStyleId(now),
    css: checked.css,
    label: normalizeLabel(input.label),
    enabled: true,
    createdAt: now,
  };
  return { ok: true, store: { version: 1, sites: { ...store.sites, [origin]: [...fixes, fix] } }, fix };
}

export function findStyle(store: StyleStore, id: string): { origin: string; fix: StyleFix } | null {
  for (const [origin, fixes] of Object.entries(store.sites)) {
    const fix = fixes.find((f) => f.id === id);
    if (fix) return { origin, fix };
  }
  return null;
}

export function setStyleEnabled(store: StyleStore, id: string, enabled: boolean): StyleStore {
  const found = findStyle(store, id);
  if (!found) return store;
  return {
    version: 1,
    sites: {
      ...store.sites,
      [found.origin]: store.sites[found.origin].map((fix) => (fix.id === id ? { ...fix, enabled } : fix)),
    },
  };
}

export function removeStyle(store: StyleStore, id: string): StyleStore {
  const sites: Record<string, StyleFix[]> = {};
  for (const [origin, fixes] of Object.entries(store.sites)) {
    const kept = fixes.filter((fix) => fix.id !== id);
    if (kept.length) sites[origin] = kept;
  }
  return { version: 1, sites };
}

