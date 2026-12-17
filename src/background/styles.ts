/**
 * Live style fixes (0.9): how a fix reaches a tab.
 *
 * The rules (what is accepted, the 64 KB cap, the overlay selector guard) are
 * pure and live in src/styles/rules.ts; the in-page half is
 * src/engine/style-sheets.ts. This module is the chrome half:
 *
 * - `tab` fixes are kept in chrome.storage.session, one list per tab, so they
 *   survive a service-worker restart and end when the tab or the browser does.
 * - `site` fixes are kept in chrome.storage.local under STYLES_KEY, per origin.
 * - A page gets its fixes as constructed style sheets adopted by the document
 *   (the page engine's `styleSync`), the way DevTools' inspector-stylesheet
 *   works: after every sheet of the page, normal cascade, no `!important`, no
 *   debugger, no new permission. `syncStyles` sends the complete list a tab
 *   should have, so applying, removing, turning off and re-loading are one path.
 * - A site fix is synced again on every page load of its origin
 *   (chrome.tabs.onUpdated, status `complete`).
 *
 * Nothing leaves this computer, and no fix is ever evaluated as code.
 */

import { engine } from '../actions/engine-client';
import type { StyleOutcome } from '../engine/style-sheets';
import {
  STYLES_KEY,
  TAB_STYLES_KEY,
  normalizeStyles,
  normalizeTabStyles,
  selectorTargetsOverlay,
  siteStyles,
  type StyleStore,
  type TabStyleFix,
} from '../styles/rules';

export async function readStyles(): Promise<StyleStore> {
  const stored = await chrome.storage.local.get(STYLES_KEY);
  return normalizeStyles(stored[STYLES_KEY]);
}

export async function writeStyles(store: StyleStore): Promise<void> {
  await chrome.storage.local.set({ [STYLES_KEY]: store });
}

async function readAllTabStyles(): Promise<Record<string, TabStyleFix[]>> {
  const stored = await chrome.storage.session.get(TAB_STYLES_KEY);
  return normalizeTabStyles(stored[TAB_STYLES_KEY]);
}

export async function readTabStyles(tabId: number): Promise<TabStyleFix[]> {
  return (await readAllTabStyles())[String(tabId)] ?? [];
}

export async function writeTabStyles(tabId: number, fixes: TabStyleFix[]): Promise<void> {
  const all = await readAllTabStyles();
  if (fixes.length) all[String(tabId)] = fixes;
  else delete all[String(tabId)];
  await chrome.storage.session.set({ [TAB_STYLES_KEY]: all });
}

export async function forgetTabStyles(tabId: number): Promise<void> {
  await writeTabStyles(tabId, []);
}

function originOf(url: string | undefined): string {
  try {
    const parsed = new URL(url ?? '');
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : '';
  } catch {
    return '';
  }
}

/** The enabled fixes this tab's page should have: its site's, then this tab's own for the same site. */
async function wantedFor(tabId: number, url?: string): Promise<{ origin: string; fixes: Array<{ id: string; css: string }> }> {
  const target = url ?? (await chrome.tabs.get(tabId).catch(() => null))?.url;
  const origin = originOf(target);
  if (!origin) return { origin, fixes: [] };
  const site = siteStyles(await readStyles(), origin).filter((fix) => fix.enabled);
  // A tab fix is only for the site it was written on, even though its record lasts until the tab closes.
  const tab = (await readTabStyles(tabId)).filter((fix) => fix.enabled && fix.origin === origin);
  return { origin, fixes: [...site, ...tab].map((fix) => ({ id: fix.id, css: fix.css })) };
}

/**
 * Make the tab's page show exactly its enabled fixes. `check` asks the page to
 * report each new fix's effect (style_apply). `onlyIfAny` skips pages with no
 * fixes, so a page load never injects the engine on a site without any.
 * Null when the page could not be reached (not a web page, or it went away).
 */
export async function syncStyles(
  tabId: number,
  { url, check = false, onlyIfAny = false }: { url?: string; check?: boolean; onlyIfAny?: boolean } = {},
): Promise<StyleOutcome[] | null> {
  const { origin, fixes } = await wantedFor(tabId, url);
  if (!origin || (onlyIfAny && fixes.length === 0)) return null;
  try {
    const reply = await engine<{ ok: boolean; results: StyleOutcome[] }>(tabId, 'styleSync', { fixes, check }, 5000);
    return reply.results;
  } catch {
    return null;
  }
}

/**
 * The CSS inserted early for a tab (by Chrome, before the page's first paint), so it can be taken out once the
 * page engine has adopted the same rules. Without it a saved fix showed only after the page finished loading
 * (every image included): a flash of the old style on each load.
 */
const early = new Map<number, string>();

/** As soon as a page starts loading (the new document is committed): insert its fixes through Chrome. */
export async function applyStylesEarly(tabId: number, url?: string): Promise<void> {
  await removeEarly(tabId);
  const { origin, fixes } = await wantedFor(tabId, url);
  if (!origin || fixes.length === 0) return;
  // The same text the page engine adopts later; checked when it was saved (CSS only, the overlay guard).
  const css = fixes.map((fix) => fix.css).join('\n');
  // Chrome reads the fixes as one sheet, so a string, comment or block one fix leaves open runs on into the next:
  // the guard is applied to exactly the text Chrome will parse, not only to each fix alone.
  if (selectorTargetsOverlay(css)) return;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, css, origin: 'AUTHOR' });
    early.set(tabId, css);
  } catch { /* not a page we may style (chrome://, the store): the normal path skips it too */ }
}

async function removeEarly(tabId: number): Promise<void> {
  const css = early.get(tabId);
  if (css === undefined) return;
  early.delete(tabId);
  await chrome.scripting.removeCSS({ target: { tabId }, css, origin: 'AUTHOR' }).catch(() => {});
}

/** Called on every completed navigation, so a site fix is there on every load. */
export async function applyStyles(tabId: number, url?: string): Promise<number> {
  const results = await syncStyles(tabId, { url, onlyIfAny: true });
  // The page engine holds the fixes now (and can turn them off or report on them): the early copy goes.
  await removeEarly(tabId);
  return results?.filter((r) => r.status === 'applied').length ?? 0;
}

chrome.tabs.onRemoved.addListener((tabId) => early.delete(tabId));

/**
 * The person changed something in Settings: every open tab of an origin whose
 * fixes changed gets its list synced (turned off and removed fixes go away).
 */
export async function restyleTabs(oldRaw: unknown, newRaw: unknown): Promise<void> {
  const before = normalizeStyles(oldRaw);
  const after = normalizeStyles(newRaw);
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const origin = originOf(tab.url);
    if (!origin) continue;
    if (JSON.stringify(siteStyles(before, origin)) === JSON.stringify(siteStyles(after, origin))) continue;
    await syncStyles(tab.id, { url: tab.url });
  }
}
