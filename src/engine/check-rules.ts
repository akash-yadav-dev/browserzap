/**
 * Responsive-check rules (docs/releases/0.9-backlog.md §V and §SC).
 *
 * Pure: thresholds, WCAG contrast maths and the small helpers the page engine's
 * DOM audit (src/engine/checks.ts) and its unit tests share. No DOM here, so a
 * threshold can be pinned without a browser (tests/viewport-checks.test.mjs).
 */

/** Page text below this size is reported as hard to read. */
export const SMALL_TEXT_PX = 12;
/** A control smaller than this in either direction is a small tap target. */
export const TAP_TARGET_MIN_PX = 24;
/** WCAG AA for normal text. */
export const CONTRAST_MIN = 4.5;
/** WCAG AA for large text. */
export const CONTRAST_LARGE_MIN = 3;
/** WCAG "large text": 18pt (24 px), or 14pt (18.66 px) when bold. */
export const LARGE_TEXT_PX = 24;
export const LARGE_BOLD_TEXT_PX = 18.66;

/** The audits `page_check` offers, in the order they are reported. */
export const CHECK_NAMES = ['overflow', 'contrast', 'tap-targets', 'images-without-alt', 'console-errors'] as const;
export type CheckName = typeof CHECK_NAMES[number];

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp255 = (value: number): number => Math.max(0, Math.min(255, value));

/**
 * A CSS colour as Chrome reports it in a computed style: rgb()/rgba(), a hex
 * value, or `transparent`. Anything else (color(), lab(), a gradient) is null,
 * and the caller leaves that element out instead of guessing.
 */
export function parseColor(value: string | null | undefined): Rgba | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  const rgb = /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text);
  if (rgb) {
    const channel = (raw: string): number => (raw.endsWith('%') ? clamp255((parseFloat(raw) / 100) * 255) : clamp255(parseFloat(raw)));
    const alpha = rgb[4] === undefined ? 1 : (rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]));
    if (![rgb[1], rgb[2], rgb[3]].every((raw) => Number.isFinite(parseFloat(raw))) || !Number.isFinite(alpha)) return null;
    return { r: channel(rgb[1]), g: channel(rgb[2]), b: channel(rgb[3]), a: Math.max(0, Math.min(1, alpha)) };
  }

  const hex = /^#([0-9a-f]{3,8})$/.exec(text);
  if (hex) {
    const digits = hex[1];
    const expand = (c: string) => parseInt(c.length === 1 ? c + c : c, 16);
    if (digits.length === 3 || digits.length === 4) {
      return { r: expand(digits[0]), g: expand(digits[1]), b: expand(digits[2]), a: digits.length === 4 ? expand(digits[3]) / 255 : 1 };
    }
    if (digits.length === 6 || digits.length === 8) {
      return {
        r: parseInt(digits.slice(0, 2), 16),
        g: parseInt(digits.slice(2, 4), 16),
        b: parseInt(digits.slice(4, 6), 16),
        a: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
      };
    }
  }
  return null;
}

/** A colour drawn over another: the alpha the person actually sees. */
export function blendOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (f: number, b: number) => (f * fg.a + b * bg.a * (1 - fg.a)) / a;
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
}

/** WCAG relative luminance (0 = black, 1 = white). Alpha is ignored: blend first. */
export function relativeLuminance(color: Rgba): number {
  const channel = (value: number): number => {
    const c = clamp255(value) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG contrast ratio, 1 (none) to 21 (black on white). */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** WCAG chooses its threshold from the size, not the other way round. */
export function isLargeText(fontSizePx: number, bold: boolean): boolean {
  return bold ? fontSizePx >= LARGE_BOLD_TEXT_PX : fontSizePx >= LARGE_TEXT_PX;
}

export function contrastThreshold(large: boolean): number {
  return large ? CONTRAST_LARGE_MIN : CONTRAST_MIN;
}

/** Whether text of this colour on this background passes WCAG AA. */
export function contrastPasses(foreground: Rgba, background: Rgba, large: boolean): boolean {
  return contrastRatio(foreground, background) >= contrastThreshold(large);
}

export function isSmallText(fontSizePx: number): boolean {
  return Number.isFinite(fontSizePx) && fontSizePx < SMALL_TEXT_PX;
}

export function isSmallTapTarget(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && (width < TAP_TARGET_MIN_PX || height < TAP_TARGET_MIN_PX);
}

export interface TapBox { x: number; y: number; width: number; height: number; inline?: boolean }

function distanceToBox(px: number, py: number, box: TapBox): number {
  const dx = Math.max(box.x - px, 0, px - (box.x + box.width));
  const dy = Math.max(box.y - py, 0, py - (box.y + box.height));
  return Math.hypot(dx, dy);
}

/**
 * WCAG 2.5.8 (Target Size, Minimum): which targets fail. A target fails when it
 * is under 24 x 24 px, unless
 * - it is a 1 px (or smaller) box: a visually hidden control such as a skip
 *   link or a screen-reader radio whose visible label is the real target;
 * - it is a link inside a sentence (`inline`);
 * - spacing: a 24 px circle centred on it meets no other target and no other
 *   undersized target's circle.
 * Returns the indexes of the failing boxes.
 */
export function failingTapTargets(boxes: TapBox[]): number[] {
  const half = TAP_TARGET_MIN_PX / 2;
  const visible = boxes.map(b => b.width > 1 && b.height > 1);
  const small = boxes.map((b, i) => visible[i] && !b.inline && isSmallTapTarget(b.width, b.height));
  if (!small.some(Boolean)) return [];
  const cx = boxes.map(b => b.x + b.width / 2);
  const cy = boxes.map(b => b.y + b.height / 2);
  const cells = new Map<string, number[]>();
  const globalCandidates: number[] = [];
  const cell = (n: number) => Math.floor(n / (2 * TAP_TARGET_MIN_PX));

  // Index a conservative envelope. Each centre then needs just one bucket.
  // Very large rectangles and small lists cost less as a direct scan.
  boxes.forEach((b, j) => {
    if (!visible[j]) return;
    if (boxes.length < 64) {
      globalCandidates.push(j);
      return;
    }
    const margin = small[j] ? TAP_TARGET_MIN_PX : half;
    const left = cell(b.x - margin);
    const right = cell(b.x + b.width + margin);
    const top = cell(b.y - margin);
    const bottom = cell(b.y + b.height + margin);
    if (![left, right, top, bottom].every(Number.isSafeInteger)
        || (right - left + 1) * (bottom - top + 1) > 16) {
      globalCandidates.push(j);
      return;
    }
    for (let x = left; x <= right; x++) {
      for (let y = top; y <= bottom; y++) {
        const key = `${x}:${y}`;
        const list = cells.get(key);
        if (list) list.push(j);
        else cells.set(key, [j]);
      }
    }
  });

  const failing: number[] = [];
  small.forEach((check, i) => {
    if (!check) return;
    const collides = (j: number) => i !== j && (
      distanceToBox(cx[i], cy[i], boxes[j]) < half ||
      (small[j] && Math.hypot(cx[i] - cx[j], cy[i] - cy[j]) < TAP_TARGET_MIN_PX)
    );
    const nearby = cells.size && cells.get(`${cell(cx[i])}:${cell(cy[i])}`);
    if ((nearby && nearby.some(collides)) || globalCandidates.some(collides)) failing.push(i);
  });
  return failing;
}

/** Horizontal overflow, the one most likely to hide content off-screen. */
export function horizontalOverflow(scrollWidth: number, innerWidth: number): boolean {
  return Number.isFinite(scrollWidth) && Number.isFinite(innerWidth) && scrollWidth > innerWidth + 1;
}

/** One decimal place, as a person would read it ("3.2:1"). */
export function formatRatio(ratio: number): string {
  return `${Math.round(ratio * 10) / 10}:1`;
}
