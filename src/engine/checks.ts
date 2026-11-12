/**
 * Built-in page checks (0.9, docs/releases/0.9-backlog.md §V and §SC).
 *
 * The page engine reads the DOM and layout a person can see and reports counts
 * (plus refs, never page text or values). `page_viewport` uses the same audit
 * for its read-back; `page_check` asks for named checks. All rules are pure in
 * src/engine/check-rules.ts, so their thresholds are unit-tested.
 */

import {
  CHECK_NAMES,
  CONTRAST_MIN,
  SMALL_TEXT_PX,
  TAP_TARGET_MIN_PX,
  blendOver,
  contrastPasses,
  contrastRatio,
  formatRatio,
  horizontalOverflow,
  isLargeText,
  failingTapTargets,
  isSmallText,
  parseColor,
  type CheckName,
  type Rgba,
} from './check-rules';
import { effectiveName, effectiveRole } from './clickable';
import { nearestContainer } from './context';
import { elementsIn, parentOf } from './dom';
import { collectInteractive, refFor } from './entries';
import { isOverlayNode } from './overlay';
import { isVisible } from './visibility';

/** How many elements one audit looks at; a huge page stops there and says so. */
const MAX_SCAN = 2500;
/** Refs returned per finding, so a result stays readable. */
const MAX_REFS = 10;

function makeRef(el: Element): string {
  const role = effectiveRole(el);
  return refFor(el, role, effectiveName(el, role).name, nearestContainer(el));
}

function roleOfEl(el: Element): string {
  return effectiveRole(el);
}

/** Does this element itself hold text (not only its children)? */
function ownText(el: Element): boolean {
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim()) return true;
  }
  return false;
}

/**
 * The colour behind the text, composited from the nearest painted ancestors
 * onto the page. Null when a gradient or image is in that stack: its colour
 * varies, and guessing one would report a contrast failure that is not there.
 */
function backgroundAt(el: Element): Rgba | null {
  const layers: Rgba[] = [];
  let current: Element | null = el;
  while (current) {
    const style = getComputedStyle(current);
    if (style.backgroundImage && style.backgroundImage !== 'none') return null;
    const colour = parseColor(style.backgroundColor);
    if (colour && colour.a > 0) {
      layers.push(colour);
      if (colour.a >= 1) break;
    }
    current = parentOf(current);
  }
  let base: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  for (let i = layers.length - 1; i >= 0; i--) base = blendOver(layers[i], base);
  return base;
}

function fontSizePx(style: CSSStyleDeclaration): number {
  return parseFloat(style.fontSize);
}

function isBold(style: CSSStyleDeclaration): boolean {
  const weight = style.fontWeight;
  if (weight === 'bold' || weight === 'bolder') return true;
  return Number(weight) >= 700;
}

interface Audit {
  horizontal: boolean;
  overflowPx: number;
  scrollWidth: number;
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  wide: { count: number; refs: Array<{ ref: string; tag: string }>; truncated: boolean };
  smallText: { count: number; threshold: number };
  tapTargets: { count: number; checked: number; refs: Array<{ ref: string; role: string }>; truncated: boolean };
  contrast: { count: number; checked: number; refs: Array<{ ref: string; role: string; ratio: string }>; truncated: boolean };
  imagesWithoutAlt: { count: number; refs: Array<{ ref: string }>; truncated: boolean };
  scanned: { elements: number; truncated: boolean };
}

interface AuditOptions {
  contrast: boolean;
  smallText: boolean;
  tapTargets: boolean;
  images: boolean;
}

/**
 * The width the page lays out to. On an emulated phone, Chrome zooms a page
 * that is wider than the screen out to fit it, so innerWidth (the visual
 * viewport) grows to the content width and an overflow would hide itself;
 * the layout viewport stays at the device width.
 */
function layoutWidth(): number {
  return document.documentElement?.clientWidth || innerWidth;
}

function layoutHeight(): number {
  return document.documentElement?.clientHeight || innerHeight;
}

/** A link inside running text (WCAG 2.5.8's inline exception): inline, with other text beside it in its block. */
function inSentence(el: Element): boolean {
  if (el.tagName !== 'A' || getComputedStyle(el).display !== 'inline') return false;
  const block = el.parentElement;
  if (!block) return false;
  const own = (el.textContent ?? '').trim().length;
  const around = (block.textContent ?? '').trim().length;
  return around > own + 8;
}

/** Read the page once and answer every requested check from that pass. */
function auditPage(options: AuditOptions): Audit {
  const innerWidthValue = layoutWidth();
  const scrollWidth = Math.max(
    document.documentElement?.scrollWidth ?? 0,
    document.body?.scrollWidth ?? 0,
  );

  let scanned = 0;
  let truncated = false;
  let wideCount = 0;
  let smallTextCount = 0;
  let contrastCount = 0;
  const wideRefs: Array<{ ref: string; tag: string }> = [];
  const contrastRefs: Array<{ ref: string; role: string; ratio: string }> = [];
  let contrastChecked = 0;

  for (const el of elementsIn(document)) {
    if (scanned >= MAX_SCAN) {
      truncated = true;
      break;
    }
    scanned += 1;
    if (isOverlayNode(el)) continue;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();

    if (rect.width > innerWidthValue + 1) {
      wideCount += 1;
      if (wideRefs.length < MAX_REFS) wideRefs.push({ ref: makeRef(el), tag: el.tagName.toLowerCase() });
    }

    if (!options.smallText && !options.contrast) continue;
    if (!ownText(el)) continue;
    // A clipped screen-reader label is a 1 px box: it is not text a person is
    // meant to read at a size, so it is not a small-text or contrast finding.
    if (rect.width <= 1 || rect.height <= 1) continue;
    const style = getComputedStyle(el);
    const size = fontSizePx(style);
    if (options.smallText && isSmallText(size)) smallTextCount += 1;
    if (!options.contrast) continue;

    const foreground = parseColor(style.color);
    if (!foreground || foreground.a === 0) continue;
    const background = backgroundAt(el);
    if (!background) continue;
    contrastChecked += 1;
    const large = isLargeText(size, isBold(style));
    if (!contrastPasses(foreground, background, large)) {
      contrastCount += 1;
      if (contrastRefs.length < MAX_REFS) {
        contrastRefs.push({ ref: makeRef(el), role: roleOfEl(el), ratio: formatRatio(contrastRatio(foreground, background)) });
      }
    }
  }

  const interactive = options.tapTargets ? collectInteractive().filter((entry) => isVisible(entry.el)) : [];
  // Page coordinates, so targets far apart on a long page never count as neighbours.
  const boxes = interactive.map((entry) => {
    const rect = entry.el.getBoundingClientRect();
    return { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height, inline: inSentence(entry.el) };
  });
  const smallTargets = failingTapTargets(boxes).map((index) => interactive[index]);

  const images = options.images ? Array.from(document.querySelectorAll('img')).filter(isVisible) : [];
  const withoutAlt = images.filter((img) => !img.hasAttribute('alt'));
  const imageRefs = withoutAlt.slice(0, MAX_REFS).map((img) => ({ ref: makeRef(img) }));

  return {
    horizontal: horizontalOverflow(scrollWidth, innerWidthValue),
    overflowPx: Math.max(0, scrollWidth - innerWidthValue),
    scrollWidth,
    innerWidth: innerWidthValue,
    innerHeight: layoutHeight(),
    devicePixelRatio,
    wide: { count: wideCount, refs: wideRefs, truncated: wideCount > wideRefs.length },
    smallText: { count: smallTextCount, threshold: SMALL_TEXT_PX },
    tapTargets: {
      count: smallTargets.length,
      checked: interactive.length,
      refs: smallTargets.slice(0, MAX_REFS).map((entry) => ({ ref: makeRef(entry.el), role: entry.role })),
      truncated: smallTargets.length > MAX_REFS,
    },
    contrast: {
      count: contrastCount,
      checked: contrastChecked,
      refs: contrastRefs,
      truncated: contrastCount > contrastRefs.length,
    },
    imagesWithoutAlt: {
      count: withoutAlt.length,
      refs: imageRefs,
      truncated: withoutAlt.length > imageRefs.length,
    },
    scanned: { elements: scanned, truncated },
  };
}

/** The cheap read used to wait until an emulated size has actually taken effect. */
export function viewportInfo() {
  return {
    ok: true,
    url: location.href,
    width: layoutWidth(),
    height: layoutHeight(),
    screenWidth: screen.width,
    screenHeight: screen.height,
    devicePixelRatio,
  };
}

/** The subset `page_viewport` reports: overflow, wide elements, small text and tap targets. */
export function viewportAudit() {
  const audit = auditPage({ contrast: false, smallText: true, tapTargets: true, images: false });
  return {
    ok: true,
    url: location.href,
    viewport: {
      width: audit.innerWidth,
      height: audit.innerHeight,
      devicePixelRatio: audit.devicePixelRatio,
    },
    horizontalOverflow: audit.horizontal,
    overflowPx: audit.overflowPx,
    scrollWidth: audit.scrollWidth,
    wideElements: audit.wide,
    smallText: audit.smallText,
    tapTargets: { count: audit.tapTargets.count, checked: audit.tapTargets.checked },
    scanned: audit.scanned,
  };
}

/** `page_check`: only the checks the caller named are computed and returned. */
export function pageCheck(args: Record<string, unknown>) {
  const requested = Array.isArray(args.checks)
    ? (args.checks as unknown[]).filter((name): name is CheckName => typeof name === 'string' && (CHECK_NAMES as readonly string[]).includes(name))
    : [];
  const wanted = new Set(requested);
  // One pass answers every DOM check; console errors come from the service worker.
  const domChecks = [...wanted].filter((name) => name !== 'console-errors');
  const audit = domChecks.length
    ? auditPage({
      contrast: wanted.has('contrast'),
      smallText: false,
      tapTargets: wanted.has('tap-targets'),
      images: wanted.has('images-without-alt'),
    })
    : null;
  const checks: Record<string, unknown> = {};
  if (wanted.has('overflow') && audit) {
    checks.overflow = {
      horizontal: audit.horizontal,
      overflowPx: audit.overflowPx,
      scrollWidth: audit.scrollWidth,
      innerWidth: audit.innerWidth,
      wideElements: audit.wide,
    };
  }
  if (wanted.has('contrast') && audit) checks.contrast = { ...audit.contrast, threshold: `AA ${CONTRAST_MIN}:1` };
  if (wanted.has('tap-targets') && audit) checks['tap-targets'] = { ...audit.tapTargets, minPx: TAP_TARGET_MIN_PX };
  if (wanted.has('images-without-alt') && audit) checks['images-without-alt'] = audit.imagesWithoutAlt;
  return {
    ok: true,
    url: location.href,
    viewport: {
      width: audit?.innerWidth ?? innerWidth,
      height: audit?.innerHeight ?? innerHeight,
      devicePixelRatio: audit?.devicePixelRatio ?? devicePixelRatio,
    },
    checks,
    scanned: audit?.scanned ?? { elements: 0, truncated: false },
  };
}
