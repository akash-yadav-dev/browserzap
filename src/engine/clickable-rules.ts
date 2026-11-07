/**
 * Page engine: when does a non-semantic element count as a clickable region?
 *
 * React-era admin apps put click handlers on plain <tr>, <li> and <div> rows and
 * show the intent with `cursor: pointer` instead of a role. A person can click
 * them, so the agent can too (docs/TOOL_CONTRACT.md §4). The decision is pure so
 * tests/clickable-rules.test.mjs can pin it down; the DOM adapter that gathers
 * the facts, and the collector, live in clickable.ts.
 */
export interface ClickableFacts {
  /** The element is itself a semantic control (button, link, field…). */
  interactive: boolean;
  /** It sits inside a semantic control (a <span> in a <button>). */
  insideInteractive: boolean;
  /** It holds a semantic control (a card whose button is the real target). */
  containsInteractive: boolean;
  /** It sits inside a clickable region that was already accepted (no nesting). */
  insideClickableRegion: boolean;
  /** One of BrowserZap's own overlays. */
  overlay: boolean;
  visible: boolean;
  enabled: boolean;
  /** Its computed `cursor` is `pointer`. */
  cursorPointer: boolean;
  /** It can be dragged: `draggable="true"`, or a `move`/`grab` cursor (sortable lists, kanban cards). Optional. */
  draggable?: boolean;
  /** Its parent's computed cursor is `pointer`: the region starts higher up. */
  parentCursorPointer: boolean;
  /** It carries an inline `onclick` attribute. */
  inlineOnClick: boolean;
  /** tabindex is 0 or more. */
  tabbable: boolean;
  /** It has visible text (or image alt text) to name it by. */
  hasText: boolean;
}

/**
 * A clickable region is the OUTERMOST element that looks clickable. `cursor` is
 * inherited, so a <td> inside a pointer-cursor <tr> also reports `pointer`; the
 * row is what a person clicks, so that is the region. Semantic controls win: an
 * element that is, sits in, or holds one is left to the control itself, so
 * nothing is listed twice and a card never shadows its own button.
 */
export function isClickableRegion(f: ClickableFacts): boolean {
  if (f.overlay || f.interactive || f.insideInteractive || f.insideClickableRegion) return false;
  if (!f.cursorPointer && !f.inlineOnClick && !f.tabbable && !f.draggable) return false;
  if (f.parentCursorPointer || f.containsInteractive) return false;
  return f.visible && f.enabled && f.hasText;
}
