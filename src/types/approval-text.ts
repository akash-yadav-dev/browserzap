/**
 * How a waiting step is written on the approval card and in the side panel: `Click “Place order”` as the title, and where
 * it is on the quiet line below. The service worker sends one sentence (`Click button "Place order" in "Your cart"`), the
 * same one the agent and the log get. Pure: tests/approval-text.test.mjs.
 */

const VERBS = 'Click|Check|Uncheck';
const WITH_PLACE = new RegExp(`^(${VERBS}) [a-z]+ "(.*)" in "(.*)"$`, 's');
const PLAIN = new RegExp(`^(${VERBS}) [a-z]+ "(.*)"$`, 's');

export interface ApprovalText {
  title: string;
  /** The section, row or dialog the control is in; empty when the sentence names none. */
  place: string;
}

export function approvalText(summary: string): ApprovalText {
  const placed = summary.match(WITH_PLACE);
  if (placed) return { title: `${placed[1]} “${placed[2]}”`, place: `in “${placed[3]}”` };
  const plain = summary.match(PLAIN);
  return { title: plain ? `${plain[1]} “${plain[2]}”` : summary, place: '' };
}

/** Describe the possible effect without claiming to know a site's click handler. */
export function approvalReason(risk: string, category?: string): string {
  if (risk === 'financial' || category === 'payment') return 'May start a payment';
  if (risk === 'destructive' || category === 'delete') return 'May delete or remove something';
  if (category === 'upload') return 'May share a file with this site';
  if (risk === 'external_side_effect' || category === 'submit') return 'May submit or send information';
  return 'Needs your approval';
}
