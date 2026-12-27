/**
 * Page engine: which look the parts BrowserZap draws on a page wear, light or dark.
 *
 * On a dark page the person gets the dark card, on a light page the light one, in the website's own colours
 * (src/theme/tokens.ts). A choice of Light or Dark in Settings wins over the page. Only colours are read from the page
 * (a background, and the text colour when the background is a picture), never its text.
 *
 * Every colour is a custom property on the part itself, inside its closed shadow root, so the page cannot change it and
 * a new choice repaints a card that is already up.
 */

import { THEME_KEY, TOKENS, normalizeTheme, type Look, type ThemeChoice, type Tokens } from '../theme/tokens';
import { isDark, lightnessOf } from '../theme/brightness';
import { parentOf } from './dom';
import { isOverlayNode } from './overlay';

/** A token as the parts write it in their styles: `token('surface')` is `var(--bz-surface)`. */
export const token = (name: keyof Tokens): string => `var(--bz-${name})`;

/** The deep, soft shadow a floating part has in both looks; the dark one needs more of it to stand off the page. */
const SHADOW: Record<Look, string> = {
  light: '0 1px 2px #0000000f, 0 12px 32px -8px #00000038',
  dark: '0 0 0 1px #00000080, 0 16px 40px -8px #000000b3',
};

let choice: ThemeChoice = 'auto';
/** The parts on screen, each with the element whose background it follows. */
const dressed = new Map<HTMLElement, () => Element | null>();

/** `start` and what lies behind it, nearest first. */
function* layersBehind(start: Element): Generator<Element> {
  let body = false;
  for (let el: Element | null = start; el; el = parentOf(el)) {
    body ||= el === document.body;
    yield el;
  }
  // A body shorter than the window still paints all of it: CSS gives its background to the whole canvas.
  if (!body && document.body) yield document.body;
}

/** The page's own look around `near`: its nearest solid background, going up. */
export function pageLook(near: Element | null): Look {
  const start = near ?? document.body ?? document.documentElement;
  for (const el of layersBehind(start)) {
    const style = getComputedStyle(el);
    const light = lightnessOf(style.backgroundColor);
    if (light !== null) return isDark(light) ? 'dark' : 'light';
    // A picture or a gradient cannot be read: light text on it means it is dark.
    if (style.backgroundImage !== 'none') {
      const text = lightnessOf(getComputedStyle(start).color);
      if (text !== null) return isDark(text) ? 'light' : 'dark';
    }
  }
  // Nothing painted: the browser's own canvas, white unless the page asks for the dark one.
  const scheme = document.documentElement ? getComputedStyle(document.documentElement).colorScheme : '';
  const wantsDark = /\bdark\b/.test(scheme);
  if (!wantsDark) return 'light';
  return !/\blight\b/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** What the page shows at a point of the window, BrowserZap's own parts left out. */
export function behind(x: number, y: number): Element | null {
  return document.elementsFromPoint(x, y).find((el) => !isOverlayNode(el)) ?? null;
}

function wear(part: HTMLElement, near: () => Element | null): void {
  let look: Look = choice === 'auto' ? 'light' : choice;
  if (choice === 'auto') {
    try {
      look = pageLook(near());
    } catch {
      // A page torn down mid-way: the light card is readable anywhere.
    }
  }
  for (const [name, value] of Object.entries(TOKENS[look])) part.style.setProperty(`--bz-${name}`, value);
  part.style.setProperty('--bz-shadow', SHADOW[look]);
  part.style.setProperty('color-scheme', look);
  part.setAttribute('data-bz-look', look);
}

/** Give a part its colours now, and again when the person changes the choice while it is up. */
export function dress(part: HTMLElement, near: () => Element | null): void {
  for (const known of dressed.keys()) if (known !== part && !known.isConnected) dressed.delete(known);
  dressed.set(part, near);
  wear(part, near);
}

function choose(raw: unknown): void {
  const next = normalizeTheme(raw);
  if (next === choice) return;
  choice = next;
  for (const [part, near] of dressed) {
    if (part.isConnected) wear(part, near);
    else dressed.delete(part);
  }
}

try {
  chrome.storage.local.get(THEME_KEY).then((stored) => choose(stored[THEME_KEY])).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[THEME_KEY]) choose(changes[THEME_KEY].newValue);
  });
} catch {
  // No extension API here (a unit test, or a page that outlived a reload): the parts follow the page.
}
