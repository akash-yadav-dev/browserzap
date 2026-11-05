/**
 * Closing a side panel: the three tab cases (0.8.5, D-0.8-11).
 *
 * (a)/(c) an agent's own tab stays its tab; (b) a tab the person shared goes
 * back to them. Ending Comment mode / a recording is not part of this rule —
 * it always happens — so it has no place in the decision.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { panelCloseAction } = await import('../src/background/panel-release.ts');

test('an agent-owned tab keeps its agent when the panel closes', () => {
  assert.equal(panelCloseAction({ shared: false, owned: true }), 'keep');
});

test('a tab the person shared goes back to them', () => {
  assert.equal(panelCloseAction({ shared: true, owned: true }), 'release-shared');
  assert.equal(panelCloseAction({ shared: true, owned: false }), 'release-shared');
});

test('a tab nobody owns is untouched', () => {
  assert.equal(panelCloseAction({ shared: false, owned: false }), 'keep');
});
