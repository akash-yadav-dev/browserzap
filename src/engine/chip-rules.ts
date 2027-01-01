/**
 * Page engine: a "Remove" on a chip in a form being filled is preparation, not a commit (backlog E-8, D-0.8-12).
 *
 * A form's picked categories, tags or recipients are chips with a small "×" button named "Remove Tool", "Remove
 * tag", "Clear". The word made it `destructive` and the agent waited for Approve once, though nothing left the page:
 * the form's Submit still asks. Only a chip counts: an icon-sized button beside a short label in a small box, inside
 * a form or next to its fields. "Delete account" (a text button) or a trash icon in a list keeps the word rule. Tests in
 * tests/chip-rules.test.mjs pin the decision and DOM read order.
 */

const REMOVE_WORD = /^(remove|delete|clear|dismiss|deselect|unselect|supprimer|retirer|entfernen|eliminar|quitar|rimuovi)\b/i;
/** An icon button, not a text button. */
export const MAX_ICON_PX = 40;
/** A chip is one line tall... */
export const MAX_CHIP_HEIGHT_PX = 48;
/** ...with a short label. */
export const MAX_CHIP_LABEL = 40;

/** Read layout, surrounding text and nearby fields only as each check needs them. */
export function isChipRemove(
  name: string,
  submit: boolean,
  button: Element,
  textLength: (node: Element) => number,
  nearField: (chip: Element) => boolean,
): boolean {
  if (submit || !REMOVE_WORD.test(name.trim())) return false;
  const rect = button.getBoundingClientRect();
  if (rect.width > MAX_ICON_PX || rect.height > MAX_ICON_PX) return false;

  // Only the nearest box with a label beside the button can be the chip.
  const ownText = textLength(button);
  let node = button.parentElement;
  for (let depth = 0; node && depth < 2; depth += 1, node = node.parentElement) {
    const labelLength = textLength(node) - ownText;
    if (labelLength <= 0) continue;
    if (labelLength > MAX_CHIP_LABEL || node.getBoundingClientRect().height > MAX_CHIP_HEIGHT_PX) return false;
    return Boolean(button.closest('form')) || nearField(node);
  }
  return false;
}
