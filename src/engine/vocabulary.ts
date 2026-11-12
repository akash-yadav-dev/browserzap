/**
 * Page engine: limits and the word lists the engine classifies with (roles, risk, sensitivity, verification pages).
 */

import { SENSITIVE_SOURCE } from '../types/sensitive';

// ─── Limits ──────────────────────────────────────────────────────────────────

export const MAX_NAME = 100;
export const MAX_CONTEXT = 60;
export const DEFAULT_MAX_ELEMENTS = 150;
export const HARD_MAX_ELEMENTS = 400;
export const DEFAULT_TEXT_CHARS = 4000;
export const HARD_TEXT_CHARS = 20000;
export const MAX_HEADINGS = 40;
export const MAX_CANDIDATES = 8;
/** On ambiguity the agent must be able to pick: 41 identical cards need more than 8. */
export const MAX_AMBIGUOUS_CANDIDATES = 50;
/**
 * Clickable non-semantic regions (pointer-cursor rows/cards) listed per
 * snapshot. They also share `maxElements` with the controls, so a page that
 * already fills the cap lists none; `limits.clickableTruncated` says so.
 */
export const MAX_CLICKABLE = 60;
export const SNAPSHOT_BUDGET_BYTES = 96 * 1024;

// ─── Vocabulary ──────────────────────────────────────────────────────────────

export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider',
  'spinbutton', 'treeitem', 'gridcell',
]);

export const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'treeitem', 'heading', 'gridcell', 'cell',
]);

export const TEXT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);

export const CONTAINER_SELECTOR =
  'section,article,aside,nav,main,form,fieldset,dialog,header,footer,li,table,tr,' +
  '[role=region],[role=group],[role=dialog],[role=alertdialog],[role=form],[role=tabpanel],' +
  '[role=navigation],[role=complementary],[role=listitem],[role=row]';

export const DESTRUCTIVE_RE =
  /\b(delete|remove|erase|destroy|discard|deactivate|terminate|revoke|unsubscribe|close (my )?account|cancel (my |the )?(subscription|order|plan|membership))\b/i;
export const FINANCIAL_RE =
  /\b(pay|payment|purchase|buy|checkout|check out|place (the |my )?order|submit order|order now|complete (the )?order|donate|transfer|send money|subscribe|upgrade)\b/i;
export const SIDE_EFFECT_RE =
  /\b(submit|send|post|publish|share|tweet|reply|comment|confirm|apply|book|reserve|sign up|invite|save changes|approve|accept|merge|deploy)\b/i;

export const SENSITIVE_RE = new RegExp(SENSITIVE_SOURCE, 'i');

export const HUMAN_RE =
  /\b(verify (that )?you('re| are) (a )?human|are you a robot|i'?m not a robot|human verification|security check|security verification|verifying you are human|checking if the site connection is secure|captcha|checking your browser)\b|\bjust a moment\s*(\.\.\.|…)/i;
export const MFA_RE =
  /\b(two[- ]factor|2fa|multi[- ]factor|verification code|one[- ]time (pass)?code|authenticator app|enter the code)\b/i;
