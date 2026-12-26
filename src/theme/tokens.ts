/**
 * The look BrowserZap shares with browserzap.com: one light and one dark set of colours.
 *
 * The values are the website's own (`web/app/globals.css`), and `tests/theme.test.mjs` fails when the two drift apart.
 * The side panel and Settings carry the same values in `src/sidepanel/sidepanel.css`; the parts drawn on a page (the
 * approval card, "Your turn", the Stop pill, the notes) take them from here, because they cannot load a style sheet.
 */

export type Look = 'light' | 'dark';

export interface Tokens {
  canvas: string; surface: string; soft: string; fg: string; muted: string; line: string;
  primary: string; primaryFg: string;
  brand: string; brandSoft: string; brandLine: string;
  ok: string; okSoft: string; okLine: string;
  warn: string; warnSoft: string; warnLine: string;
  bad: string; badSoft: string; badLine: string;
}

export const TOKENS: Record<Look, Tokens> = {
  light: {
    canvas: '#fafafa', surface: '#ffffff', soft: '#f2f2f2', fg: '#0a0a0a', muted: '#6b6b6b', line: '#e5e5e5',
    primary: '#171717', primaryFg: '#fafafa',
    brand: '#3f5fe8', brandSoft: '#eef1fe', brandLine: '#cdd6fb',
    ok: '#15803d', okSoft: '#edf8f1', okLine: '#c3e6cf',
    warn: '#b45309', warnSoft: '#fdf5e8', warnLine: '#f1d9ad',
    bad: '#b42318', badSoft: '#fdf1f0', badLine: '#f5c7c2',
  },
  dark: {
    canvas: '#0d0d0d', surface: '#171717', soft: '#141414', fg: '#fafafa', muted: '#a1a1a1', line: '#ffffff1a',
    primary: '#ededed', primaryFg: '#171717',
    brand: '#8ea2ff', brandSoft: '#1b2142', brandLine: '#2e3a78',
    ok: '#4ade80', okSoft: '#0f2418', okLine: '#1f4a30',
    warn: '#fbbf24', warnSoft: '#261c0a', warnLine: '#574015',
    bad: '#f87171', badSoft: '#2a1313', badLine: '#5a2424',
  },
};

/** What the person picked: follow the browser and the page, or always one of the two. */
export type ThemeChoice = 'auto' | Look;

/** chrome.storage.local key. The side panel, Settings and the parts on a page all follow it. */
export const THEME_KEY = 'bz_theme';

export function normalizeTheme(raw: unknown): ThemeChoice {
  return raw === 'light' || raw === 'dark' ? raw : 'auto';
}

/**
 * The toolbar button stands on Chrome's own colours, so it follows the browser and never the choice above: the black mark
 * on a light toolbar, the white one on a dark toolbar.
 */
export const TOOLBAR_KEY = 'bz_dark_toolbar';

export function toolbarIcon(dark: boolean): Record<string, string> {
  return dark
    ? { 16: 'icons/icon16-dark.png', 32: 'icons/icon32-dark.png' }
    : { 16: 'icons/icon16.png', 32: 'icons/icon32.png' };
}
