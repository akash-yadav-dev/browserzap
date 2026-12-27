/**
 * Is this colour dark? Pure rules for a computed CSS colour, so a card drawn on a page can pick its light or dark version.
 *
 * Chrome writes a computed colour the way the page did: `rgb()` for old notations, but `oklch()`, `lab()` or
 * `color(display-p3 …)` for the new ones (Tailwind v4 writes everything in `oklch`). Reading only `rgb()` took every
 * dark page built with the new ones for a light one.
 */

/** Below this lightness (CIE L*, 0 black to 1 white, as the eye sees it) a background is dark. #777 is the middle. */
const DARK_BELOW = 0.5;

const number = (text: string, percentOf = 1): number =>
  (text.endsWith('%') ? (Number(text.slice(0, -1)) / 100) * percentOf : Number(text));

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Lightness of a computed colour, or null when it is see-through, unreadable or not a colour. */
export function lightnessOf(css: string): number | null {
  const parts = /^([a-z]+)\(([^()]*)\)$/i.exec(css.trim());
  if (!parts) return null;
  const kind = parts[1].toLowerCase();
  const [main, slashAlpha] = parts[2].split('/');
  const values = main.split(/[\s,]+/).filter(Boolean);
  const alphaText = slashAlpha?.trim() ?? (kind === 'rgba' || kind === 'rgb' ? values[3] : undefined);
  const alpha = alphaText === undefined ? 1 : number(alphaText);
  if (!Number.isFinite(alpha) || alpha < 0.5) return null;

  // `none` counts as 0, as CSS does.
  const at = (index: number, percentOf = 1): number => (values[index] === 'none' ? 0 : number(values[index] ?? '', percentOf));
  const seen = (r: number, g: number, b: number): number | null => {
    if (![r, g, b].every(Number.isFinite)) return null;
    // CIE lightness from luminance, 0 to 1.
    const y = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    return y <= 0.008856 ? y * 9.033 : 1.16 * Math.cbrt(y) - 0.16;
  };
  let light: number | null = null;
  if (kind === 'rgb' || kind === 'rgba') light = seen(at(0, 255) / 255, at(1, 255) / 255, at(2, 255) / 255);
  else if (kind === 'color') light = seen(at(1), at(2), at(3));
  // OKLab lightness is the cube root of luminance, so for a grey this is the same scale as above.
  else if (kind === 'oklch' || kind === 'oklab') light = Math.max(0, 1.16 * at(0) - 0.16);
  else if (kind === 'lab' || kind === 'lch') light = at(0, 100) / 100;
  return light !== null && Number.isFinite(light) ? light : null;
}

export function isDark(lightness: number): boolean {
  return lightness < DARK_BELOW;
}
