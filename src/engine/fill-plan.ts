/**
 * Fill planning (0.8.5, F-1).
 *
 * Text never goes in by rewriting an editor's DOM. For a plain field the page
 * engine only focuses and selects it; the service worker types through
 * Chrome's trusted input channel. Rich editors need one more decision first:
 * which block receives the caret, and whether its text is replaced or the
 * text is appended at the end.
 *
 * Pure and browser-free so the rule can be unit tested (tests/fill-modes.test.mjs).
 */

/** `caret`: the agent already put the caret in a block of a multi-block editor; type there. */
export type RichFillMode = 'insert' | 'replace' | 'append' | 'caret';

export interface RichFillInput {
  /** Number of direct block-level children of the editing host. */
  blockChildren: number;
  /** Whether the host (or its single block) has no text. */
  empty: boolean;
}

/**
 * - A host with block-level children is a multi-block editor (Medium, Notion):
 *   never select its contents, or its whole document is replaced. Append.
 * - An empty single block receives the caret at its start.
 * - A single block with text has only that block's text selected.
 */
export function richFillMode(input: RichFillInput): RichFillMode {
  if (input.blockChildren > 0) return 'append';
  return input.empty ? 'insert' : 'replace';
}

/** Input types that keep the value-setter path (every other text input is typed). */
export const SPECIAL_INPUT_TYPES = new Set([
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
  'color',
  'range',
]);

export type FillFieldKind = 'input' | 'textarea' | 'special' | 'rich';
export type FillDelivery = 'trusted' | 'value';

export function fillDelivery(fieldKind: FillFieldKind): FillDelivery {
  return fieldKind === 'special' ? 'value' : 'trusted';
}

/**
 * Letters and digits only, lowercased. A page that reformats what was typed
 * (a phone mask "(555) 123-4567", uppercase in a controlled input, currency
 * separators) has kept the value but changed its presentation; this is how
 * that is told apart from a refusal. It never carries the value anywhere.
 */
export function compactText(text: string): string {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function onlyReformatted(actual: string, wanted: string): boolean {
  const a = compactText(actual);
  const w = compactText(wanted);
  return a !== '' && a === w;
}

export const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION',
  'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN',
  'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

/** Direct children that are blocks (a rich editor's paragraphs / title / section). */
export function blockChildrenOf(children: ArrayLike<Element>): Element[] {
  const blocks: Element[] = [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (BLOCK_TAGS.has(child.tagName)) blocks.push(child);
  }
  return blocks;
}
