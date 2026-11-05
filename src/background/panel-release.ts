/**
 * Closing a tab's side panel (0.8.5, tab rule D-0.8-11).
 *
 * Three cases, deliberately different:
 *   (a) a tab the agent opened and used is the agent's; closing its panel does
 *       not take it away,
 *   (b) a tab the person shared from the panel ("Let the agent use this tab")
 *       goes back to the person when that panel closes, as before,
 *   (c) opening or closing the panel on an agent-owned tab has no effect on
 *       ownership.
 *
 * Ending Comment mode and discarding a recording on that tab always happens:
 * they are the person's tools on the tab they are looking at.
 *
 * Pure so the rule can be unit tested (tests/panel-release.test.mjs).
 */

export interface PanelCloseInput {
  /** In `sharedTabs`: the person shared it, or joined an agent to it as a workspace. */
  shared: boolean;
  /** Some session currently owns the tab. */
  owned: boolean;
}

export type PanelCloseAction = 'release-shared' | 'keep';

export function panelCloseAction(input: PanelCloseInput): PanelCloseAction {
  return input.shared ? 'release-shared' : 'keep';
}
