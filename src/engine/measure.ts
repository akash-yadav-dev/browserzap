/**
 * `page_measure` (0.9, docs/releases/0.9-backlog.md §SC): what an element's box
 * and the layout-relevant styles are, without running any script the agent
 * sends. Read-only, and it never returns the element's text content or a field value.
 */

import type { EngineFailure, Target } from '../types/engine';
import { effectiveName, effectiveRole } from './clickable';
import { nearestContainer } from './context';
import { clip, composedContains } from './dom';
import { refFor } from './entries';
import { match } from './match';
import { labelsOf } from './names';
import { isOverlayNode } from './overlay';
import { clickProxy, isVisible } from './visibility';

const MAX_NAME = 60;

/** Why the element cannot be seen, in the words of the CSS that hides it. */
function visibilityReason(el: Element, rect: DOMRect): string | null {
  if (isVisible(el)) return null;
  const style = getComputedStyle(el);
  if (style.display === 'none') return 'display: none';
  if (style.visibility === 'hidden') return 'visibility: hidden';
  if (style.visibility === 'collapse') return 'visibility: collapse';
  if (Number(style.opacity) === 0) return 'opacity: 0';
  if (rect.width <= 0 || rect.height <= 0) return 'no visible box (0 × 0)';
  if (el.closest('[inert]')) return 'inside an inert region';
  if (el.closest('[aria-hidden="true"]')) return 'inside an aria-hidden="true" region';
  if (typeof (el as HTMLElement).checkVisibility === 'function' &&
      !(el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
    return 'not rendered by the browser';
  }
  return 'not visible';
}

/** The element that would receive a click at the centre of this one, when that is not it. */
function coveringAt(el: Element, rect: DOMRect): { role: string; name: string; tag: string } | null {
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit === el) return null;
  // Our own overlays never count as covering a target (the Stop pill steps aside).
  if (isOverlayNode(hit)) return null;
  if (composedContains(el, hit) || composedContains(hit, el)) return null;
  if (hit instanceof HTMLLabelElement && labelsOf(el).includes(hit)) return null;
  const role = effectiveRole(hit);
  const name = effectiveName(hit, role).name;
  return { role, name: clip(name, MAX_NAME), tag: hit.tagName.toLowerCase() };
}

function fourSides(style: CSSStyleDeclaration, prefix: 'margin' | 'padding'): string {
  const value = (side: string) => style.getPropertyValue(`${prefix}-${side}`) || '0px';
  return [value('top'), value('right'), value('bottom'), value('left')].join(' ');
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * A selector that names exactly this element by its position (`:root > body:nth-child(2) > h1:nth-child(1)`), for
 * page_styles to find the same node through the DevTools DOM without a hit test (a hit test can land on an
 * overlay). Light DOM only: an element in a shadow root has no document-level selector, so null.
 */
function structuralPath(el: Element): string | null {
  if (el.getRootNode() !== document) return null;
  const parts: string[] = [];
  let node: Element = el;
  while (node !== document.documentElement) {
    const parent = node.parentElement;
    if (!parent) return null;
    parts.unshift(`${CSS.escape(node.localName)}:nth-child(${Array.prototype.indexOf.call(parent.children, node) + 1})`);
    node = parent;
  }
  return parts.length ? `:root > ${parts.join(' > ')}` : ':root';
}

export function measure(args: Record<string, unknown>): Record<string, unknown> | EngineFailure {
  const found = match((args.target ?? {}) as Target);
  if ('ok' in found) return found;

  const { el } = found;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const context = nearestContainer(el);
  const role = effectiveRole(el);
  const name = clip(effectiveName(el, role).name, MAX_NAME);
  const ref = refFor(el, role, name, context);
  const visible = isVisible(el);
  // A checkbox styled away behind its label is covered by nothing: ask about the label.
  const clickable = visible ? clickProxy(el) ?? el : el;

  return {
    ok: true,
    ref,
    role,
    name,
    context: context || undefined,
    box: {
      x: round(rect.left + scrollX),
      y: round(rect.top + scrollY),
      width: round(rect.width),
      height: round(rect.height),
      viewport: { x: round(rect.left), y: round(rect.top) },
      offscreen: rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth,
    },
    styles: {
      display: style.display,
      position: style.position,
      width: style.width,
      height: style.height,
      margin: fourSides(style, 'margin'),
      padding: fourSides(style, 'padding'),
      fontSize: style.fontSize,
      color: style.color,
      backgroundColor: style.backgroundColor,
      zIndex: style.zIndex,
      overflow: style.overflow,
    },
    stackingContext: style.position !== 'static' && style.zIndex !== 'auto',
    visible,
    visibility: visibilityReason(el, rect),
    covered: visible ? coveringAt(clickable, clickable.getBoundingClientRect()) : null,
    // Only for page_styles, which asks: page_measure's answer stays as it was.
    ...(args.withPath === true ? { path: structuralPath(el) } : {}),
  };
}
