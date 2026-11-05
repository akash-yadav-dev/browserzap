/**
 * Permissions (0.8.5): preparation goes ahead, a commit asks, the person can
 * change a category or allow one kind of action on one site. The rules are
 * pure (src/permissions/rules.ts), so every guardrail is pinned here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const {
  DEFAULT_PERMISSIONS, categoryOf, permissionFor, normalizePermissions, withSiteAllowed, withoutSite, withCategory, canAllowOnSite,
} = await import('../src/permissions/rules.ts');

const SITE = 'https://staging.example.com';

test('defaults: attaching a file goes ahead, every final action asks', () => {
  assert.equal(permissionFor(DEFAULT_PERMISSIONS, 'upload', SITE), 'allow');
  for (const category of ['submit', 'delete', 'payment']) assert.equal(permissionFor(DEFAULT_PERMISSIONS, category, SITE), 'ask', category);
});

test('the category follows the risk the engine found, and an upload names its own', () => {
  assert.equal(categoryOf('external_side_effect'), 'submit');
  assert.equal(categoryOf('destructive'), 'delete');
  assert.equal(categoryOf('financial'), 'payment');
  assert.equal(categoryOf('external_side_effect', 'upload'), 'upload');
});

test('"Always allow on this site" allows that kind of action there only', () => {
  const p = withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'delete', 1);
  assert.equal(permissionFor(p, 'delete', SITE), 'allow');
  assert.equal(permissionFor(p, 'delete', 'https://production.example.com'), 'ask', 'another site still asks');
  assert.equal(permissionFor(p, 'submit', SITE), 'ask', 'another kind of action still asks');
  assert.equal(permissionFor(withoutSite(p, SITE, 'delete'), 'delete', SITE), 'ask', 'removing it asks again');
  assert.equal(withSiteAllowed(p, SITE, 'delete').sites.length, 1, 'no duplicate');
});

test('Block wins, over a site allowance too', () => {
  const p = withCategory(withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'submit'), 'submit', 'block');
  assert.equal(permissionFor(p, 'submit', SITE), 'block');
  assert.equal(permissionFor(withCategory(DEFAULT_PERMISSIONS, 'upload', 'block'), 'upload', SITE), 'block');
});

test('payments can never be allowed: not by category, not by site, not by a hand-edited store', () => {
  assert.equal(canAllowOnSite('payment'), false);
  assert.equal(withSiteAllowed(DEFAULT_PERMISSIONS, SITE, 'payment').sites.length, 0);
  assert.equal(withCategory(DEFAULT_PERMISSIONS, 'payment', 'allow').categories.payment, 'ask');
  const edited = normalizePermissions({ categories: { payment: 'allow' }, sites: [{ origin: SITE, category: 'payment' }] });
  assert.equal(edited.categories.payment, 'ask');
  assert.equal(edited.sites.length, 0);
  assert.equal(permissionFor({ categories: { ...DEFAULT_PERMISSIONS.categories, payment: 'allow' }, sites: [] }, 'payment', SITE), 'ask');
  assert.equal(permissionFor(withCategory(DEFAULT_PERMISSIONS, 'payment', 'block'), 'payment', SITE), 'block');
});

test('whatever is stored, a valid object comes out', () => {
  for (const raw of [undefined, null, 'x', 42, { categories: 'no' }, { sites: 'no' }]) {
    assert.deepEqual(normalizePermissions(raw), DEFAULT_PERMISSIONS);
  }
  const odd = normalizePermissions({
    categories: { submit: 'maybe', delete: 'allow', unknown: 'allow' },
    sites: [{ origin: 'not a url', category: 'submit' }, { origin: SITE, category: 'nope' }, { origin: SITE, category: 'submit' }, { origin: SITE, category: 'submit' }],
  });
  assert.equal(odd.categories.submit, 'ask', 'an unknown choice keeps the default');
  assert.equal(odd.categories.delete, 'allow');
  assert.equal(Object.hasOwn(odd.categories, 'unknown'), false);
  assert.deepEqual(odd.sites.map((s) => s.category), ['submit'], 'bad and duplicate entries dropped');
});
