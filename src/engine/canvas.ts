/**
 * Page engine: editors that draw their content on a <canvas> (backlog E-11).
 *
 * Google Docs, Sheets and Slides, Figma and similar apps paint text and shapes on a canvas and take keys through a
 * hidden input (Docs: a contenteditable inside `.docs-texteventtarget-iframe`). The DOM never holds what was typed,
 * so "did the page change?" cannot be answered from the DOM, the document body has no control to click, and the app
 * keeps a connection open, so it never looks idle. This module recognises such an editor and names the surface a
 * person clicks to put the caret in it. It reads no text from the canvas.
 */

import { clean } from './dom';
import { isVisible } from './visibility';

export interface CanvasEditor {
  /** "Google Docs", "Google Sheets", "Microsoft Excel", "Google Slides", "Figma", or "a canvas editor". */
  app: string;
  /** The area a person clicks to type in it (the document page, the grid, the canvas). */
  surface: Element | null;
  /** The name the agent sees for that surface. */
  surfaceName: string;
  /** Spreadsheets need a real initial keydown (Ready -> Edit) and brief pacing between lines. */
  spreadsheet?: boolean;
  /** True when the app surface itself is a cross-origin iframe (e.g. Excel Online WacFrame). */
  iframeSurface?: boolean;
}

/** Known apps by address and the element that holds their editing surface. */
const KNOWN: Array<{
  app: string; host: RegExp; path: RegExp; marker: string; surface: string; surfaceName: string;
  spreadsheet?: boolean; iframeSurface?: boolean;
}> = [
  { app: 'Google Docs', host: /^docs\.google\.com$/, path: /^\/document\/(u\/\d+\/)?d\//, marker: '.kix-appview-editor', surface: '.kix-page-paginated, .kix-page, .kix-appview-editor', surfaceName: 'Document page' },
  { app: 'Google Sheets', host: /^docs\.google\.com$/, path: /^\/spreadsheets\/(u\/\d+\/)?d\//, marker: '#waffle-grid-container, .grid-container', surface: '#waffle-grid-container, .grid-container', surfaceName: 'Sheet grid', spreadsheet: true },
  { app: 'Microsoft Excel', host: /(^|\.)officeapps\.live\.com$/i, path: /./, marker: '.ewa-grid, #WACViewPanel, #m_excelWebRenderer_ewaCtl_grid, canvas', surface: '.ewa-grid canvas, #WACViewPanel canvas, .ewa-grid, canvas', surfaceName: 'Excel grid', spreadsheet: true },
  { app: 'Microsoft Excel', host: /(^|\.)(sharepoint\.com|onedrive\.live\.com|office\.com|live\.com|cloud\.microsoft|microsoft365\.com)$/i, path: /./, marker: 'iframe[id*="WacFrame"], iframe[name*="WacFrame"], iframe[src*="officeapps.live.com"], iframe[title*="Excel" i]', surface: 'iframe[id*="WacFrame"], iframe[name*="WacFrame"], iframe[src*="officeapps.live.com"], iframe[title*="Excel" i]', surfaceName: 'Excel workbook', spreadsheet: true, iframeSurface: true },
  { app: 'Google Slides', host: /^docs\.google\.com$/, path: /^\/presentation\/(u\/\d+\/)?d\//, marker: '#workspace-container, .punch-viewer-container, #canvas-container', surface: '#workspace-container, #canvas-container', surfaceName: 'Slide canvas' },
  // Excalidraw and the whiteboards built on it (self-hosted anywhere): the top "interactive" canvas takes the pointer.
  { app: 'Excalidraw', host: /./, path: /./, marker: '.excalidraw', surface: '.excalidraw canvas.interactive, .excalidraw__canvas.interactive, .excalidraw canvas', surfaceName: 'Whiteboard canvas' },
  { app: 'Figma', host: /(^|\.)figma\.com$/, path: /^\/(design|file|board|slides)\//, marker: 'canvas', surface: 'canvas', surfaceName: 'Figma canvas' },
];

/** A canvas this big (share of the viewport area) is the app's main surface. */
const MAIN_CANVAS_SHARE = 0.35;

function firstVisible(selector: string): Element | null {
  for (const el of Array.from(document.querySelectorAll(selector))) if (isVisible(el)) return el;
  return null;
}

/**
 * Apps stack canvases (Excalidraw draws shapes on one and takes the pointer on another, above it): the surface to
 * click is the one on top at its middle.
 */
function topmost(el: Element | null): Element | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
  const hit = document.elementFromPoint(x, y);
  return hit instanceof HTMLCanvasElement && hit !== el ? hit : el;
}

/** The biggest visible canvas, when it covers enough of the viewport to be the app's surface. */
function mainCanvas(): Element | null {
  const area = innerWidth * innerHeight;
  if (!area) return null;
  let best: Element | null = null;
  let bestArea = 0;
  for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
    const r = canvas.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
      Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (visible > bestArea) { best = canvas; bestArea = visible; }
  }
  return best && bestArea / area >= MAIN_CANVAS_SHARE && isVisible(best) ? best : null;
}

/** Keys go to a hidden input: focus sits in an iframe, or in an editable too small to see. */
function hiddenInputFocused(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return false;
  if (active instanceof HTMLIFrameElement) return true;
  const editable = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || (active as HTMLElement).isContentEditable;
  if (!editable) return false;
  const r = active.getBoundingClientRect();
  return r.width <= 4 || r.height <= 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth;
}

/** The canvas editor on this page, or null. Cheap: a few selector lookups. */
export function canvasEditor(): CanvasEditor | null {
  for (const known of KNOWN) {
    if (!known.host.test(location.hostname) || !known.path.test(location.pathname)) continue;
    if (!document.querySelector(known.marker)) continue;
    return {
      app: known.app,
      surface: known.iframeSurface ? firstVisible(known.surface) : topmost(firstVisible(known.surface)),
      surfaceName: known.surfaceName,
      spreadsheet: known.spreadsheet,
      iframeSurface: known.iframeSurface,
    };
  }
  // Any other app: a canvas over a large part of the screen while keys go to a hidden input.
  const canvas = mainCanvas();
  if (canvas && hiddenInputFocused()) {
    const label = clean(canvas.getAttribute('aria-label') ?? '');
    return { app: 'a canvas editor', surface: canvas, surfaceName: label || 'Canvas' };
  }
  return null;
}

/** Engine operation: what the service worker needs before typing. */
export function canvasInfo() {
  const editor = canvasEditor();
  return {
    ok: true,
    canvas: editor ? { app: editor.app, spreadsheet: editor.spreadsheet === true, iframe: editor.iframeSurface === true } : null,
  };
}
