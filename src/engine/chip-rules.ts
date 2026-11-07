/**
 * Page engine: a "Remove" on a chip in a form being filled is preparation, not a commit (backlog E-8, D-0.8-12).
 *
 * A form's picked categories, tags or recipients are chips with a small "×" button named "Remove Tool", "Remove
 * tag", "Clear". The word made it `destructive` and the agent waited for Approve once, though nothing left the page:
 * the form's Submit still asks. Only a chip counts: an icon-sized button beside a short label in a small box, inside
 * a form or next to its fields. "Delete account" (a text button) or a trash icon in a list keeps the word rule. Pure,
 * so tests/chip-rules.test.mjs can pin it.
 */

export interface ChipFacts {
  /** The button's accessible name. */
  name: string;
  /** A form submit button. */
  submit: boolean;
  width: number;
  height: number;
  /** The smallest box around the button with a label of its own (the chip), if any. */
  chipHeight: number | null;
  /** That label's length, without the button's own text. */
  chipLabelLength: number;
  /** Inside a <form>, or the chip's surroundings hold a text field, select or editor. */
  inForm: boolean;
}

const REMOVE_WORD = /^(remove|delete|clear|dismiss|deselect|unselect|supprimer|retirer|entfernen|eliminar|quitar|rimuovi)\b/i;
/** An icon button, not a text button. */
export const MAX_ICON_PX = 40;
/** A chip is one line tall... */
export const MAX_CHIP_HEIGHT_PX = 48;
/** ...with a short label. */
export const MAX_CHIP_LABEL = 40;

export function isChipRemove(f: ChipFacts): boolean {
  if (f.submit || !REMOVE_WORD.test(f.name.trim())) return false;
  if (f.width > MAX_ICON_PX || f.height > MAX_ICON_PX) return false;
  if (f.chipHeight === null || f.chipHeight > MAX_CHIP_HEIGHT_PX) return false;
  if (f.chipLabelLength < 1 || f.chipLabelLength > MAX_CHIP_LABEL) return false;
  return f.inForm;
}
