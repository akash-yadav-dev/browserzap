/**
 * Live style fixes (0.9): CSS only, 64 KB per site, and a style can never be
 * aimed at BrowserZap's own overlays. The rules are pure
 * (src/styles/rules.ts), so every guardrail is pinned here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const {
  MAX_CSS_BYTES,
  MAX_FIXES_PER_SITE,
  addSiteStyle,
  cssBytes,
  findStyle,
  normalizeStyles,
  normalizeTabStyles,
  removeStyle,
  selectorTargetsOverlay,
  setStyleEnabled,
  siteStyles,
  validateCss,
} = await import('../src/styles/rules.ts');

const SITE = 'https://staging.example.com';
const OTHER = 'https://production.example.com';

test('only non-empty CSS within the cap is accepted', () => {
  assert.equal(validateCss(undefined).ok, false);
  assert.equal(validateCss(42).ok, false);
  assert.equal(validateCss('   ').ok, false);
  assert.equal(validateCss('header { height: 64px; }').ok, true);
  assert.equal(validateCss('a'.repeat(MAX_CSS_BYTES)).ok, true);
  const tooBig = validateCss('a'.repeat(MAX_CSS_BYTES + 1));
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.message, /64 KB/);
});

test('the cap counts UTF-8 bytes, not characters', () => {
  assert.equal(cssBytes('é'), 2);
  assert.equal(validateCss('é'.repeat(MAX_CSS_BYTES / 2)).ok, true);
  assert.equal(validateCss('é'.repeat(MAX_CSS_BYTES / 2 + 1)).ok, false);
});

test('a selector that names an overlay host is refused', () => {
  assert.equal(selectorTargetsOverlay('[data-browserzap-control] { display: none; }'), true);
  assert.equal(selectorTargetsOverlay('.x > [data-browserzap-approve] { opacity: 0 }'), true);
  assert.equal(selectorTargetsOverlay('@media (max-width: 600px) { [data-browserzap-handoff] { display: none } }'), true);

  const refused = validateCss('[data-browserzap-control] { display: none; }');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /data-browserzap/);

  assert.equal(selectorTargetsOverlay('.site-header { height: 64px; }'), false);
  assert.equal(selectorTargetsOverlay('.b { content: "data-browserzap-x"; }'), false, 'a declaration is not a selector');
  assert.equal(selectorTargetsOverlay('/* data-browserzap-control was here */ .a { color: red }'), false, 'a comment is not a selector');
});

test('site fixes are capped per site, in total bytes and in count', () => {
  let store = { version: 1, sites: {} };
  const first = addSiteStyle(store, SITE, { css: 'a'.repeat(40 * 1024), label: '  Big   header ' }, 1);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.fix.label, 'Big header', 'whitespace collapsed');
  store = first.store;

  const second = addSiteStyle(store, SITE, { css: 'b'.repeat(40 * 1024) }, 2);
  assert.equal(second.ok, false, 'two 40 KB fixes are above 64 KB');
  assert.match(second.message, /64 KB/);

  assert.equal(addSiteStyle(store, OTHER, { css: 'b { color: red }' }, 3).ok, true, 'another site has its own cap');
  assert.equal(addSiteStyle({ version: 1, sites: {} }, 'not a url', { css: 'a { color: red }' }).ok, false);
  assert.equal(addSiteStyle({ version: 1, sites: {} }, SITE, { css: '[data-browserzap-cursor] { display: none }' }).ok, false);
});

test('a site keeps at most 20 fixes', () => {
  let store = { version: 1, sites: {} };
  for (let i = 0; i < MAX_FIXES_PER_SITE; i++) {
    const added = addSiteStyle(store, SITE, { css: `.n${i} { color: red }` }, i);
    assert.equal(added.ok, true, `fix ${i}`);
    if (added.ok) store = added.store;
  }
  assert.equal(siteStyles(store, SITE).length, MAX_FIXES_PER_SITE);
  assert.equal(addSiteStyle(store, SITE, { css: '.one-too-many { color: red }' }).ok, false);
});

test('a stored fix can be turned off, found and removed', () => {
  const added = addSiteStyle({ version: 1, sites: {} }, SITE, { css: '.a { color: red }', label: 'A' }, 1);
  assert.equal(added.ok, true);
  if (!added.ok) return;
  const id = added.fix.id;

  assert.equal(findStyle(added.store, id)?.origin, SITE);
  assert.equal(findStyle(added.store, 'st_nope'), null);

  const off = setStyleEnabled(added.store, id, false);
  assert.equal(siteStyles(off, SITE)[0].enabled, false);
  assert.equal(setStyleEnabled(off, 'st_nope', true), off, 'an unknown id changes nothing');

  const removed = removeStyle(added.store, id);
  assert.equal(siteStyles(removed, SITE).length, 0);
  assert.equal(Object.hasOwn(removed.sites, SITE), false, 'an empty site is dropped');
});

test('whatever is stored, a valid store comes out', () => {
  for (const raw of [undefined, null, 'x', 42, [], { sites: 'no' }]) {
    assert.deepEqual(normalizeStyles(raw), { version: 1, sites: {} });
  }
  const odd = normalizeStyles({
    version: 7,
    sites: {
      'not a url': [{ id: 'st_1', css: '.a { color: red }' }],
      [SITE]: [
        { id: 'st_1', css: '.a { color: red }', enabled: false, createdAt: 1 },
        { id: 'st_1', css: '.duplicate { color: red }' },
        { id: 'bad-id', css: '.b { color: red }' },
        { id: 'st_2', css: '' },
        { id: 'st_3', css: '[data-browserzap-note] { display: none }' },
      ],
    },
  });
  assert.equal(odd.version, 1);
  assert.deepEqual(Object.keys(odd.sites), [SITE], 'bad origins dropped');
  assert.deepEqual(odd.sites[SITE].map((f) => f.id), ['st_1'], 'duplicates and refused CSS dropped');
  assert.equal(odd.sites[SITE][0].enabled, false);
});

test('tab fixes are kept per tab id, keep their origin, and nothing else', () => {
  const odd = normalizeTabStyles({
    '7': [{ id: 'st_a', css: '.a { color: red }', origin: SITE }],
    'not-a-tab': [{ id: 'st_b', css: '.b { color: red }', origin: SITE }],
    '8': [{ id: 'st_c', css: '.c { color: red }' }],
    '9': [{ id: 'st_d', css: '[data-browserzap-control] { display: none }', origin: SITE }],
  });
  assert.deepEqual(Object.keys(odd), ['7']);
  assert.equal(odd['7'][0].id, 'st_a');
  assert.equal(odd['7'][0].origin, SITE, 'a tab fix stays with the site it was written for');
  for (const raw of [undefined, null, [], 'x']) assert.deepEqual(normalizeTabStyles(raw), {});
});

