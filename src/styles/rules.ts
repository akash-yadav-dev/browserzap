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
  /** Set on previously saved fixes disabled by tightened security rules (external url() / @keyframes) so they are kept visible instead of dropped. */
  disabledReason?: string;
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

const HEX = /[0-9a-fA-F]/;
const NEWLINE = /[\n\r\f]/;
const SPACE = /[ \t\n\r\f]/;

/** One CSS escape starting at the backslash at `i` (not before a newline): the character it stands for and where the text goes on. */
function escapeAt(css: string, i: number): { char: string; next: number } {
  const after = css[i + 1];
  if (after === undefined) return { char: '�', next: i + 1 };
  if (!HEX.test(after)) {
    const point = css.codePointAt(i + 1)!;
    return { char: String.fromCodePoint(point), next: i + 1 + (point > 0xffff ? 2 : 1) };
  }
  let j = i + 1;
  while (j < css.length && j < i + 7 && HEX.test(css[j])) j += 1;
  const code = parseInt(css.slice(i + 1, j), 16);
  // One white space after a hex escape belongs to it ("\64 ata" is "data"); CRLF counts as one.
  if (css[j] === '\r' && css[j + 1] === '\n') j += 2;
  else if (css[j] !== undefined && SPACE.test(css[j])) j += 1;
  const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return { char: valid ? String.fromCodePoint(code) : '�', next: j };
}

/** A backslash that starts an escape: not at the end of the text and not before a newline. */
const isEscape = (css: string, i: number): boolean => css[i] === '\\' && css[i + 1] !== undefined && !NEWLINE.test(css[i + 1]);

/** A character a CSS name is made of (ASCII letters, digits, `_`, `-`, anything non-ASCII). */
const isNameChar = (c: string | undefined): boolean => c !== undefined && (/[A-Za-z0-9_-]/.test(c) || c.charCodeAt(0) >= 0x80);

/**
 * The end of the string that starts at `i` (a quote), as a CSS tokenizer finds it: the closing quote, or a bare
 * newline (a bad string; the newline is not part of it), or the end. A backslash before a newline continues the string
 * and CR LF is one newline.
 */
function stringEnd(css: string, i: number): number {
  const quote = css[i];
  let j = i + 1;
  while (j < css.length) {
    const c = css[j];
    if (c === quote) return j + 1;
    if (NEWLINE.test(c)) return j;
    if (c === '\\') {
      if (css[j + 1] === undefined) return j + 1;
      j = NEWLINE.test(css[j + 1]) ? j + (css[j + 1] === '\r' && css[j + 2] === '\n' ? 3 : 2) : escapeAt(css, j).next;
      continue;
    }
    j += 1;
  }
  return j;
}

/**
 * The end of an unquoted `url(` body that starts at `i`: the first `)` that is not escaped. A bad url (a quote, a
 * parenthesis or white space inside) is consumed up to that same `)`.
 */
function urlEnd(css: string, i: number): number {
  let j = i;
  while (j < css.length && css[j] !== ')') j = isEscape(css, j) ? escapeAt(css, j).next : j + 1;
  return Math.min(j + 1, css.length);
}

/**
 * The CSS as its tokens read, in one pass: comments gone, strings and unquoted `url()` bodies emptied (their text is
 * a value, never a selector), escapes decoded (inside names too, so `u\72 l(` is the `url(` function), so what is left
 * is names and punctuation as the browser sees them. Nothing here depends on rules, blocks or nesting: `;`, `{`, `}`
 * and `/*` inside a string, a decoded `\64 ata-…`, an `@scope` prelude and a nested rule are all just text.
 */
function cleanCss(css: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
      out.push(' ');
    } else if (c === '"' || c === "'") {
      i = stringEnd(css, i);
      out.push('""');
    } else if (isNameChar(c) || isEscape(css, i)) {
      // A name (an identifier, a number's unit, a hash or at-keyword's name): read whole, escapes decoded.
      const start = i;
      let name = '';
      while (i < css.length) {
        if (isNameChar(css[i])) { name += css[i]; i += 1; }
        // Escaped punctuation is part of the name (`[a\=|data-…]`), so it must not read as the real `=` or `]` later.
        else if (isEscape(css, i)) { const e = escapeAt(css, i); name += isNameChar(e.char) ? e.char : '\uFFFD'; i = e.next; }
        else break;
      }
      out.push(name);
      // `url(` followed by something other than a quote is one token that runs to the closing parenthesis. After a
      // `#` or `@` the name belongs to a hash or at-keyword instead and is not a function.
      const before = css[start - 1];
      if (name.toLowerCase() === 'url' && css[i] === '(' && before !== '#' && before !== '@') {
        let j = i + 1;
        while (j < css.length && SPACE.test(css[j])) j += 1;
        if (css[j] !== '"' && css[j] !== "'") {
          i = urlEnd(css, j);
          out.push('()');
        }
      }
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join('');
}

/**
 * True when the CSS names one of BrowserZap's overlay hosts: an attribute selector whose name starts with
 * `data-browserzap-` (possibly behind a namespace, spaces, comments or escapes), anywhere — in a selector list, an
 * `@media` or `@scope` prelude, `:is()` / `:has()`, a nested rule. A selector can only match a host through its
 * attribute name (a prefix or substring operator tests the value), so the name is what is looked for; a string or a
 * comment that merely mentions it is not a selector. Linear: one pass over the tokens, remembering whether a `[` is open.
 */
export function selectorTargetsOverlay(css: string, clean = cleanCss(css)): boolean {
  const text = clean.toLowerCase();
  const NAME = 'data-browserzap-';
  let open = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    // Every attribute operator contains `=`, so what stands between `[` and the first `=` is the name (and namespace).
    if (c === '[') open = true;
    else if (c === ']' || c === '=') open = false;
    else if (open && c === 'd' && text.startsWith(NAME, i)) return true;
  }
  return false;
}

/** `@import` pulls in CSS this check cannot read, and the early path (insertCSS) would load it. */
function importsCss(clean: string): boolean {
  return /@import\b/i.test(clean);
}

/** Decode a CSS string starting at quote index `i` (handling escapes and `\\\r?\n` line continuations). */
function readCssString(css: string, i: number): { value: string; next: number } {
  const quote = css[i];
  let j = i + 1;
  let value = '';
  while (j < css.length) {
    const c = css[j];
    if (c === quote) return { value, next: j + 1 };
    if (NEWLINE.test(c)) return { value, next: j };
    if (c === '\\') {
      if (css[j + 1] === undefined) return { value, next: j + 1 };
      if (NEWLINE.test(css[j + 1])) {
        j += css[j + 1] === '\r' && css[j + 2] === '\n' ? 3 : 2;
      } else {
        const e = escapeAt(css, j);
        value += e.char;
        j = e.next;
      }
      continue;
    }
    value += c;
    j += 1;
  }
  return { value, next: j };
}

/** Decode an unquoted CSS `url(...)` argument starting at `i` up to the closing `)`. */
function readUnquotedUrl(css: string, i: number): { value: string; next: number } {
  let j = i;
  let value = '';
  while (j < css.length && css[j] !== ')') {
    if (isEscape(css, j)) {
      const e = escapeAt(css, j);
      value += e.char;
      j = e.next;
    } else {
      value += css[j];
      j += 1;
    }
  }
  return { value, next: Math.min(j + 1, css.length) };
}

/**
 * Whether a url() value would make a request to another place: anything but `data:`, a fragment (`#id`) and a path on
 * the page's own site. Read the way a URL parser reads it: tabs and newlines are dropped anywhere, spaces and control
 * characters at the start are dropped, and a backslash is a slash (`\\host` and `/\host` name another host).
 */
function isExternalUrl(value: string): boolean {
  const url = value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '');
  if (/^[\\/]{2}/.test(url)) return true;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  return scheme !== null && scheme[1].toLowerCase() !== 'data';
}

/** Functions whose result is only known in the page, so an address built with them inside `image-set()` cannot be checked. */
const UNREADABLE_IN_IMAGE_SET = /^(?:var|attr|env|if|--.*)$/;

/**
 * True when CSS contains an external network URL in `url(...)`, `src(...)` or `image-set(...)` (including escapes,
 * comments and `\\\n` string continuations), or an `image-set()` whose address cannot be read here, while ignoring plain
 * strings like `content: "url(https://...)"`.
 */
function hasExternalUrl(css: string): boolean {
  let i = 0;
  let imageSetDepth = 0;
  while (i < css.length) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
    } else if (c === '"' || c === "'") {
      const str = readCssString(css, i);
      i = str.next;
      if (imageSetDepth > 0 && isExternalUrl(str.value)) return true;
    } else if (c === '(') {
      if (imageSetDepth > 0) imageSetDepth += 1;
      i += 1;
    } else if (c === ')') {
      if (imageSetDepth > 0) imageSetDepth -= 1;
      i += 1;
    } else if (isNameChar(c) || isEscape(css, i)) {
      const start = i;
      let name = '';
      while (i < css.length) {
        if (isNameChar(css[i])) { name += css[i]; i += 1; }
        else if (isEscape(css, i)) { const e = escapeAt(css, i); name += isNameChar(e.char) ? e.char : '\uFFFD'; i = e.next; }
        else break;
      }
      const before = css[start - 1];
      const lower = name.toLowerCase();
      if (css[i] === '(' && before !== '#' && before !== '@') {
        if (lower === 'url' || lower === 'src') {
          i += 1;
          // White space only: after `url(` a `/*` is not a comment but the start of the address, which ends at the next `)`.
          // `src(` is an ordinary function, so its comments are skipped like anywhere else.
          for (;;) {
            if (i < css.length && SPACE.test(css[i])) i += 1;
            else if (lower === 'src' && css[i] === '/' && css[i + 1] === '*') {
              const end = css.indexOf('*/', i + 2);
              i = end < 0 ? css.length : end + 2;
            } else break;
          }
          if (css[i] === '"' || css[i] === "'") {
            // Balance the matching `)` of `url("...")` when nested inside `image-set(...)`.
            if (imageSetDepth > 0) imageSetDepth += 1;
            const str = readCssString(css, i);
            i = str.next;
            if (isExternalUrl(str.value)) return true;
          } else {
            const raw = readUnquotedUrl(css, i);
            i = raw.next;
            // `src(var(--x))`: an address only known in the page.
            if (isExternalUrl(raw.value) || (lower === 'src' && raw.value.includes('('))) return true;
          }
        } else if (lower === 'image-set' || lower === '-webkit-image-set') {
          imageSetDepth += 1;
          i += 1;
        } else if (imageSetDepth > 0 && UNREADABLE_IN_IMAGE_SET.test(lower)) {
          return true;
        }
      }
    } else {
      i += 1;
    }
  }
  return false;
}

/** `@keyframes` can animate `<html>` off-screen after the synchronous `rootLook()` check finishes. */
function hasKeyframes(clean: string): boolean {
  return /@(?:-webkit-)?keyframes\b/i.test(clean);
}

export type CssChecked = { ok: true; css: string } | { ok: false; message: string };

/** Accepted CSS with its `cleanCss` text, so the checks after it do not scan up to 64 KB again. */
type CssStructure = { ok: true; css: string; clean: string } | { ok: false; message: string };

/** Extra restriction message for CSS rules disallowed in style fixes (external url() or @keyframes), or null. */
function restrictedCssReason(css: string, clean = cleanCss(css)): string | null {
  if (hasExternalUrl(css)) return 'A style fix may only use data: addresses, #fragments and paths on the same site in url(), src() and image-set().';
  if (hasKeyframes(clean)) return '@keyframes is not allowed in a style fix.';
  return null;
}

/** Structural check: non-empty string, within 64 KB, no @import, never targeting our overlays. */
function validateCssStructure(raw: unknown): CssStructure {
  if (typeof raw !== 'string') return { ok: false, message: 'css must be a string of CSS.' };
  const css = raw.trim();
  if (!css) return { ok: false, message: 'The CSS is empty.' };
  if (cssBytes(css) > MAX_CSS_BYTES) {
    return { ok: false, message: `The CSS is larger than ${MAX_CSS_BYTES / 1024} KB.` };
  }
  const clean = cleanCss(css);
  if (importsCss(clean)) {
    return { ok: false, message: '@import is not allowed in a style fix: write the rules out here.' };
  }
  if (selectorTargetsOverlay(css, clean)) {
    return {
      ok: false,
      message: "The CSS targets BrowserZap's own overlays (data-browserzap-*), which must stay visible. Use another selector.",
    };
  }
  return { ok: true, css, clean };
}

/** What `style_apply` accepts: non-empty CSS, within the cap, never aimed at our overlays or external URLs. */
export function validateCss(raw: unknown): CssChecked {
  const base = validateCssStructure(raw);
  if (!base.ok) return base;
  const restricted = restrictedCssReason(base.css, base.clean);
  if (restricted) return { ok: false, message: restricted };
  return { ok: true, css: base.css };
}

function normalizeFix(raw: unknown): StyleFix | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) return null;
  const checked = validateCssStructure(entry.css);
  if (!checked.ok) return null;
  const restricted = restrictedCssReason(checked.css, checked.clean);
  const createdAt = Number(entry.createdAt);
  return {
    id: entry.id,
    css: checked.css,
    label: normalizeLabel(entry.label),
    enabled: restricted ? false : entry.enabled !== false,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    ...(restricted ? { disabledReason: `Disabled after security update: ${restricted}` } : {}),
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
    let bytes = 0;
    for (const item of list) {
      const origin = (item as { origin?: unknown } | null)?.origin;
      const fix = normalizeFix(item);
      if (!fix || !isStyleOrigin(origin) || fixes.some((f) => f.id === fix.id)) continue;
      // The same 64 KB in total as a site (D-0.9-1): twenty fixes of 64 KB each is not a bounded tab.
      const size = cssBytes(fix.css);
      if (bytes + size > MAX_CSS_BYTES) continue;
      bytes += size;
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
  if (enabled && restrictedCssReason(found.fix.css)) return store;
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

