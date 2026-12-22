/**
 * The Settings page's draft (0.9): values loaded from storage, dirty detection,
 * and rebasing a saved-state update onto the person's unsaved edits. The logic
 * is pure (src/settings/draft.ts), so every rule is pinned here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const {
  DEFAULT_SETTINGS, valuesFromStorage, normalizeHistoryDays, normalizeProfileLabel,
  settingsEqual, isDirty, dirtySections, rebaseDraft,
} = await import('../src/settings/draft.ts');
const {
  DEFAULT_PERMISSIONS, withCategory, withSiteAllowed, withoutSite,
} = await import('../src/permissions/rules.ts');

const SITE = 'https://staging.example.com';
const OTHER = 'https://other.example.com';

const values = (patch = {}) => ({ ...DEFAULT_SETTINGS, ...patch });

test('stored values become a valid draft; anything odd keeps the default', () => {
  assert.deepEqual(valuesFromStorage({}), DEFAULT_SETTINGS);
  assert.equal(normalizeHistoryDays(30), 30);
  assert.equal(normalizeHistoryDays(0), 0);
  assert.equal(normalizeHistoryDays(14), 7, 'a value the page cannot show falls back');
  assert.equal(normalizeHistoryDays('nonsense'), 7);
  assert.equal(normalizeProfileLabel('  Work\u0000  '), 'Work');
  assert.equal(normalizeProfileLabel(42), '');

  const loaded = valuesFromStorage({
    bz_permissions: { categories: { delete: 'allow' }, sites: [{ origin: SITE, category: 'delete', addedAt: 1 }] },
    bz_history_days: 30,
    bz_profile_label: ' Work ',
  });
  assert.equal(loaded.permissions.categories.delete, 'allow');
  assert.equal(loaded.permissions.sites.length, 1);
  assert.equal(loaded.historyDays, 30);
  assert.equal(loaded.profileLabel, 'Work');
});

test('dirty detection: nothing changed, then each section on its own', () => {
  assert.equal(isDirty(DEFAULT_SETTINGS, DEFAULT_SETTINGS), false);
  assert.deepEqual(dirtySections(DEFAULT_SETTINGS, DEFAULT_SETTINGS), []);

  const category = values({ permissions: withCategory(DEFAULT_PERMISSIONS, 'delete', 'allow') });
  assert.equal(isDirty(category, DEFAULT_SETTINGS), true);
  assert.deepEqual(dirtySections(category, DEFAULT_SETTINGS), ['permissions']);

  const allowed = values({ permissions: withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'delete', 1) });
  assert.deepEqual(dirtySections(allowed, DEFAULT_SETTINGS), ['permissions'], 'a site allowance is a permission change');

  const removed = values({ permissions: withoutSite(allowed.permissions, SITE, 'delete') });
  assert.equal(isDirty(removed, allowed), true, 'removing one asks to save');

  assert.deepEqual(dirtySections(values({ historyDays: 30 }), DEFAULT_SETTINGS), ['general']);
  assert.deepEqual(dirtySections(values({ profileLabel: 'Work' }), DEFAULT_SETTINGS), ['general']);
  assert.deepEqual(dirtySections(values({ profileLabel: 'Work  ' }), values({ profileLabel: 'Work' })), [], 'trailing space is not a setting');
});

test('a clean draft takes the new saved state, everywhere', () => {
  const nextSaved = values({
    permissions: withSiteAllowed(DEFAULT_PERMISSIONS, OTHER, 'submit', 5),
    historyDays: 30,
    profileLabel: 'Work',
  });
  assert.deepEqual(rebaseDraft(DEFAULT_SETTINGS, DEFAULT_SETTINGS, nextSaved), nextSaved);
});

test('a site added elsewhere appears without touching the person’s category draft', () => {
  const draft = values({ permissions: withCategory(DEFAULT_PERMISSIONS, 'delete', 'allow') });
  const nextSaved = values({ permissions: withSiteAllowed(DEFAULT_PERMISSIONS, OTHER, 'submit', 5) });

  const rebased = rebaseDraft(draft, DEFAULT_SETTINGS, nextSaved);
  assert.equal(rebased.permissions.categories.delete, 'allow', 'the local choice stays');
  assert.equal(rebased.permissions.categories.submit, 'ask');
  assert.deepEqual(rebased.permissions.sites.map((s) => s.origin), [OTHER], 'the external allowance is kept');
});

test('a site the person removed stays removed when something else changes', () => {
  const saved = values({ permissions: withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'delete', 1) });
  const draft = values({ permissions: withoutSite(saved.permissions, SITE, 'delete') });
  const nextSaved = values({
    permissions: withSiteAllowed(withSiteAllowed(saved.permissions, OTHER, 'submit', 5), 'https://third.example.com', 'delete', 6),
  });

  const rebased = rebaseDraft(draft, saved, nextSaved);
  assert.equal(rebased.permissions.sites.some((s) => s.origin === SITE), false, 'the draft removal wins');
  assert.deepEqual(rebased.permissions.sites.map((s) => s.origin).sort(), [OTHER, 'https://third.example.com']);
});

test('history and the profile name rebase independently', () => {
  const saved = values({ historyDays: 7, profileLabel: 'Work' });
  const draft = values({ historyDays: 30, profileLabel: 'Work' });
  const nextSaved = values({ historyDays: 0, profileLabel: 'Work' });

  const rebased = rebaseDraft(draft, saved, nextSaved);
  assert.equal(rebased.historyDays, 30, 'the person’s retention choice stays');
  assert.equal(rebased.profileLabel, 'Work', 'an unchanged field follows the saved value');
  assert.equal(settingsEqual(rebased, draft), true);
});

test('style fixes are part of the draft: off and remove wait for Save, a fix an agent adds meanwhile appears', async () => {
  const { rebaseStyles, dirtySections, valuesFromStorage } = await import('../src/settings/draft.ts');
  const { addSiteStyle, removeStyle, setStyleEnabled, normalizeStyles } = await import('../src/styles/rules.ts');
  const one = addSiteStyle(normalizeStyles(undefined), 'https://a.example', { css: '.a{color:red}', label: 'one' });
  const saved = one.store;
  const id = one.fix.id;
  const values = valuesFromStorage({ bz_styles: saved });
  assert.deepEqual(dirtySections({ ...values, styles: setStyleEnabled(saved, id, false) }, values), ['styles']);

  // The person turned "one" off (unsaved); an agent then adds "two".
  const draft = setStyleEnabled(saved, id, false);
  const two = addSiteStyle(saved, 'https://a.example', { css: '.b{color:blue}', label: 'two' });
  const rebased = rebaseStyles(draft, saved, two.store);
  const fixes = rebased.sites['https://a.example'];
  assert.equal(fixes.find((f) => f.id === id).enabled, false, 'the pending Off is kept');
  assert.ok(fixes.some((f) => f.id === two.fix.id && f.enabled), 'the new fix appears');

  // A pending Remove stays removed.
  const gone = rebaseStyles(removeStyle(saved, id), saved, two.store);
  assert.ok(!gone.sites['https://a.example'].some((f) => f.id === id));
});

test('the bridge port is a draft setting: a bad value keeps the default, a change marks Advanced', async () => {
  const { valuesFromStorage, dirtySections, normalizeBridgePort } = await import('../src/settings/draft.ts');
  assert.equal(normalizeBridgePort('80'), 9334);
  assert.equal(normalizeBridgePort(70000), 9334);
  assert.equal(normalizeBridgePort(9444), 9444);
  const saved = valuesFromStorage({ bridgePort: 9334 });
  assert.deepEqual(dirtySections({ ...saved, bridgePort: 9444 }, saved), ['advanced']);
});

// ─── A Reset or an edit made while Save is still writing (wave 2, A4) ────────────

// This pins the rule save() relies on (src/settings/SettingsApp.tsx rebases onto the saved values instead of replacing
// the draft). It does not run the component, so it does not by itself catch save() going back to the old behaviour.
test('rebaseDraft after a save: a change made while Save was writing stays unsaved; nothing changed means the saved values', () => {
  // Save was clicked with this draft; the page then wrote it and tells the draft what was saved.
  const submitted = values({ permissions: withCategory(DEFAULT_PERMISSIONS, 'delete', 'allow'), historyDays: 30 });
  const target = submitted;

  // Nothing touched during the save: the draft becomes exactly what was saved, and is clean.
  const untouched = rebaseDraft(submitted, submitted, target);
  assert.deepEqual(untouched, target);
  assert.equal(isDirty(untouched, target), false);

  // "Reset to defaults" was clicked while the save was still writing: the reset is kept, shown as unsaved.
  const afterReset = values({ permissions: DEFAULT_PERMISSIONS, historyDays: 30 });
  const kept = rebaseDraft(afterReset, submitted, target);
  assert.equal(kept.permissions.categories.delete, 'ask', 'the reset is not overwritten by what was submitted');
  assert.equal(kept.historyDays, 30, 'a field the person did not touch takes the saved value');
  assert.equal(isDirty(kept, target), true, 'the reset still asks to be saved');
  assert.deepEqual(dirtySections(kept, target), ['permissions']);

  // An edit to another field during the save is kept too.
  const edited = rebaseDraft(values({ permissions: submitted.permissions, historyDays: 0 }), submitted, target);
  assert.equal(edited.historyDays, 0);
  assert.equal(edited.permissions.categories.delete, 'allow');
});
