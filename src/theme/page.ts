/**
 * The look of BrowserZap's own pages (the side panel, Settings and the bypass question): light or dark.
 *
 * They follow the browser until the person picks Light or Dark; then `<html>` carries that class and the style sheet
 * does the rest (src/sidepanel/sidepanel.css). The choice lives in chrome.storage.local, where the parts drawn on web
 * pages read it too (src/engine/look.ts). A copy in localStorage is read before the first paint, so a page never
 * flashes in the other look.
 */

import { useEffect, useState } from 'preact/hooks';
import { THEME_KEY, TOOLBAR_KEY, normalizeTheme, toolbarIcon, type Look, type ThemeChoice } from './tokens';

const systemDark = (): MediaQueryList => matchMedia('(prefers-color-scheme: dark)');

let choice: ThemeChoice = 'auto';
const listeners = new Set<(choice: ThemeChoice) => void>();

function apply(next: ThemeChoice): void {
  choice = next;
  const { classList } = document.documentElement;
  classList.remove('light', 'dark');
  if (next !== 'auto') classList.add(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch { /* storage blocked: only the flash protection is lost */ }
  for (const listener of listeners) listener(next);
}

/** The worker cannot ask for the browser's colours, so the answer is kept for its next start (service-worker.ts). */
function paintToolbar(dark: boolean): void {
  void chrome.storage.local.set({ [TOOLBAR_KEY]: dark }).catch(() => {});
  void chrome.action.setIcon({ path: toolbarIcon(dark) }).catch(() => {});
}

/** Call once per page, before the first render. */
export function startTheme(): void {
  let cached: unknown = null;
  try {
    cached = localStorage.getItem(THEME_KEY);
  } catch { /* storage blocked */ }
  apply(normalizeTheme(cached));
  chrome.storage.local.get(THEME_KEY).then((stored) => apply(normalizeTheme(stored[THEME_KEY]))).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[THEME_KEY]) apply(normalizeTheme(changes[THEME_KEY].newValue));
  });
  const system = systemDark();
  paintToolbar(system.matches);
  system.addEventListener('change', (event) => {
    paintToolbar(event.matches);
    // On "Automatic" the look changed with the browser: what shows it (the header's button) has to follow.
    for (const listener of listeners) listener(choice);
  });
}

export function chooseTheme(next: ThemeChoice): void {
  apply(next);
  void chrome.storage.local.set({ [THEME_KEY]: next }).catch(() => {});
}

/** The person's choice, and the look the page has right now. */
export function useTheme(): { choice: ThemeChoice; look: Look } {
  const [state, setState] = useState(() => ({ choice, look: lookNow() }));
  useEffect(() => {
    const listener = () => setState({ choice, look: lookNow() });
    listeners.add(listener);
    listener();
    return () => { listeners.delete(listener); };
  }, []);
  return state;
}

function lookNow(): Look {
  if (choice !== 'auto') return choice;
  return systemDark().matches ? 'dark' : 'light';
}
