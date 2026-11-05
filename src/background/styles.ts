/**
 * Live style fixes (0.9): how a fix reaches a tab.
 *
 * The rules (what is accepted, the 64 KB cap, the overlay selector guard) are
 * pure and live in src/styles/rules.ts. This module is the chrome half:
 *
 * - `tab` fixes are kept in chrome.storage.session, one list per tab, so they
 *   survive a service-worker restart and end when the tab or the browser does.
 * - `site` fixes are kept in chrome.storage.local under STYLES_KEY, per origin.
 * - Both are inserted with chrome.scripting.insertCSS — the `scripting`
 *   permission the page engine already uses, no new permission — as user styles
 *   so a fix wins over the site's own rules without `!important`.
 * - A site fix is inserted again on every page load of its origin
 *   (chrome.tabs.onUpdated, status `complete`). Chrome cannot register
 *   dynamically written CSS as a content script, so this is the one mechanism
 *   that needs no extra permission.
 *
 * Nothing leaves this computer, and no fix is ever evaluated as code.
 */

import {
  STYLES_KEY,
  TAB_STYLES_KEY,
  normalizeStyles,
  normalizeTabStyles,
  siteStyles,
  type StyleStore,
  type TabStyleFix,
} from '../styles/rules';

/** A fix is inserted as a user style: it applies over the page's own rules. */
const CSS_ORIGIN = 'USER';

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

/** Insert one style sheet into a tab. False when Chrome could not style that page. */
export async function insertCss(tabId: number, css: string): Promise<boolean> {
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, css, origin: CSS_ORIGIN });
    return true;
  } catch {
    return false;
  }
}

export async function removeCss(tabId: number, css: string): Promise<boolean> {
  try {
    await chrome.scripting.removeCSS({ target: { tabId }, css, origin: CSS_ORIGIN });
    return true;
  } catch {
    return false;
  }
}

function originOf(url: string | undefined): string {
  try {
    const parsed = new URL(url ?? '');
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : '';
  } catch {
    return '';
  }
}

/**
 * Apply the enabled fixes that belong to this page: its site's and this tab's.
 * Called on every completed navigation, so a site fix is there on every load.
 */
export async function applyStyles(tabId: number, url?: string): Promise<number> {
  const target = url ?? (await chrome.tabs.get(tabId).catch(() => null))?.url;
  const origin = originOf(target);
  let applied = 0;
  if (origin) {
    const store = await readStyles();
    for (const fix of siteStyles(store, origin)) {
      if (fix.enabled && (await insertCss(tabId, fix.css))) applied += 1;
    }
  }
  // A tab fix is only for the site it was written on, even though its record
  // lasts until the tab closes.
  for (const fix of await readTabStyles(tabId)) {
    if (fix.origin === origin && fix.enabled && (await insertCss(tabId, fix.css))) applied += 1;
  }
  return applied;
}

/**
 * The person changed something in Settings: undo what is no longer wanted in
 * every open tab of that origin, and apply what is now on.
 */
export async function restyleTabs(oldRaw: unknown, newRaw: unknown): Promise<void> {
  const before = normalizeStyles(oldRaw);
  const after = normalizeStyles(newRaw);
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const origin = originOf(tab.url);
    if (!origin) continue;
    const was = siteStyles(before, origin);
    const now = siteStyles(after, origin);
    for (const fix of was) {
      const kept = now.find((candidate) => candidate.id === fix.id);
      if (!kept || !kept.enabled || kept.css !== fix.css) await removeCss(tab.id, fix.css);
    }
    for (const fix of now) {
      const previous = was.find((candidate) => candidate.id === fix.id);
      if (fix.enabled && (!previous || !previous.enabled || previous.css !== fix.css)) {
        await insertCss(tab.id, fix.css);
      }
    }
  }
}
