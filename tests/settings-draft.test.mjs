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
