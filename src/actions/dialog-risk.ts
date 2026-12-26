/**
 * What accepting a JavaScript dialog would commit to (0.9.1). A click on a
 * harmless-looking button ("Clear") can open `confirm("Delete all your
 * drafts?")`, so pressing OK is the consequential step and is held to the same
 * rule as a button with those words (D-0.8-12: preparation goes ahead, commits
 * ask). Pure: unit-tested in tests/dialog-risk.test.mjs.
 *
 * Dismissing never asks (Cancel is the safe answer), an alert has nothing to
 * commit, and beforeunload only leaves the page. "Confirm", "accept" and "OK"
 * are in nearly every dialog, so they do not count as a send on their own.
 */

import type { Risk } from '../types/engine';

/** The engine's risk words (src/engine/vocabulary.ts), passed in so this file stays import-free and testable. */
export interface RiskWords { destructive: RegExp; financial: RegExp; sideEffect: RegExp }

export type DialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload';

const DIALOG_FILLER = /\b(confirm|confirmation|accept|ok)\w*\b/gi;

/**
 * How dialogs say "this deletes", beyond the button words: past tenses ("will be permanently deleted"), clear /
 * reset / wipe, and the warnings that mean it. Asking once too often is the safe side for a paused page.
 */
const DIALOG_DESTRUCTIVE =
  /\b(delet|remov|eras|destroy|discard|wipe|wiping|purg|clear|reset|revok|terminat|deactivat|overwrit|unsubscrib)\w*|\b(permanently|irreversibl\w*|cannot be (undone|recovered|reversed)|can'?t be (undone|recovered|reversed)|can not be undone|undo this)\b/i;

/** The risk of accepting this dialog, or null when accepting it commits to nothing. */
export function dialogAcceptRisk(type: DialogType, message: string, words: RiskWords): Risk | null {
  if (type !== 'confirm' && type !== 'prompt') return null;
  // Money first: "Pay $500? This cannot be undone." is a payment, and a payment always asks.
  if (words.financial.test(message)) return 'financial';
  if (words.destructive.test(message) || DIALOG_DESTRUCTIVE.test(message)) return 'destructive';
  if (words.sideEffect.test(message.replace(DIALOG_FILLER, ' '))) return 'external_side_effect';
  return null;
}
