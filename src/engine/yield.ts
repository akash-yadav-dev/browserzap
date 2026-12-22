/**
 * Page engine: every overlay part the agent must never press steps out of the way of its click.
 *
 * Stop, the approval card's buttons and the hand-off prompt's Done each decide something for the person (end the
 * session, approve an action, hand control back). Input sent over CDP is trusted, exactly like the person's own, so
 * the only rule that keeps "an agent cannot press them" true is that each one takes no pointer events for the moment
 * of the agent's click. Every path that sends a trusted press names its point here: the aim before a click, the
 * dispatch-time check that arms the hit guard, a drag's follow, and the `yield` phase for presses with no glide (a
 * caret click in an editor, a text selection, a drag's two ends, a file chooser).
 */

import { noteYieldPoint } from './overlay';
import { approveStepAside } from './approval';
import { handoffStepAside } from './handoff';
import { stepAside } from './indicator';

/** How long one press keeps the parts at its point out of the way (the press itself lands within ~150 ms). */
export const YIELD_MS = 1200;

export function yieldOverlays(point: { x: number; y: number }): void {
  noteYieldPoint(point, YIELD_MS);
  stepAside();
  approveStepAside();
  handoffStepAside();
}
