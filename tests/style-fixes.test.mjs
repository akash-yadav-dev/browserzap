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


test('the overlay guard cannot be slipped past with quoted text, escapes, @scope or nesting', () => {
  const refused = [
    // a quoted ; { } or comment opener before the selector must not reset the scan
    'a[title="x;"] [data-browserzap-control] { display: none }',
    'a[title="}"] [data-browserzap-control] { display: none }',
    'a[title="{"] [data-browserzap-control] { display: none }',
    'a[title="/*"] [data-browserzap-control] { display: none }',
    "a[title='/*'] [data-browserzap-control] { display: none }",
    // CSS escapes spell the same attribute name
    '[\\64 ata-browserzap-control] { display: none }',
    '[data\\2d browserzap-control] { display: none }',
    '[da\\ta-browserzap-control] { display: none }',
    // @scope and nested rules put the selector in a prelude or a block
    '@scope ([data-browserzap-control]) { :scope { display: none } }',
    '.a { [data-browserzap-control] { display: none } }',
    '.a { & [data-browserzap-control] { display: none } }',
    // namespace and comparison forms
    '[*|data-browserzap-control] { display: none }',
    // escaped punctuation in a namespace prefix is part of that name, not the end of it
    '@namespace a\\= ""; [a\\=|data-browserzap-control] { display: none }',
    '@namespace a\\] ""; [a\\]|data-browserzap-control] { display: none }',
    '[data-browserzap-control="x" i] { display: none }',
    ':is([data-browserzap-approve], .z) { opacity: 0 }',
    'x /* split */ [data-browserzap-/**/control] { display: none }',
    // `url(` spelled with an escape is still a url token in Chrome: its body runs to the `)`, so the quote hides nothing
    'a{background:u\\72 l(x"y)} [data-browserzap-control]{display:none}',
    'a{background:\\55 rl(x"y)} [data-browserzap-control]{display:none}',
    'a{background:ur\\6c (x"y)} [data-browserzap-control]{display:none}',
    'a{background:u\\rl(x"y)} [data-browserzap-control]{display:none}',
    '.url(x"y)} [data-browserzap-control]{display:none}',
    // a backslash before CR LF continues the string (one newline), so the closing quote closes it
    "a{content:'x\\\r\n'} [data-browserzap-control]{display:none}",
    'a{content:"x\\\r\n"} [data-browserzap-control]{display:none}',
    'a{content:"x\\\n"} [data-browserzap-control]{display:none}',
    // a bad string ends at a bare newline, and what follows is live
    'a{content:"x\n} [data-browserzap-control]{display:none}',
    // a url body ends at an unescaped parenthesis only
    'a{background:url(x\\)y)} [data-browserzap-control]{display:none}',
    '[data-browserzap-control]{display:none}'.toUpperCase(),
  ];
  for (const css of refused) {
    assert.equal(selectorTargetsOverlay(css), true, css);
    assert.equal(validateCss(css).ok, false, css);
  }
});

test('the overlay guard does not refuse CSS that only mentions the name as text', () => {
  const allowed = [
    '.a::after { content: "data-browserzap-control"; }',
    '.a::after { content: \'[data-browserzap-control]\'; }',
    '[title="data-browserzap-x"] { color: red }',
    '[title^="data-browserzap-x"] { color: red }',
    '/* [data-browserzap-control] */ .a { color: red }',
    '.a { background: url(data-browserzap-x.png) }',
    '.a { background: url("[data-browserzap-x]") }',
    '.a { background: url(data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>) }'.replace('"', '').replace('"', ''),
    '.a { background: url( data:image/png;base64,AAAA=; ) }',
    '.a { .b { color: red } &:hover { color: blue } }',
    '@supports (display: grid) { .a { display: grid } }',
    '@media (min-width: 600px) { .a::before { content: "[data-browserzap-x] { display: none }" } }',
    '#url(x) { color: red }',
    '.a { content: "x\\\r\n y"; color: red } [title="data-browserzap-x"] { color: blue }',
  ];
  for (const css of allowed) {
    assert.equal(selectorTargetsOverlay(css), false, css);
    assert.equal(validateCss(css).ok, true, css);
  }
});

test('@import is refused: a style fix is written out where it is saved', () => {
  const refused = validateCss('@import url("https://evil.example/x.css");');
  assert.equal(refused.ok, false);
  assert.match(refused.message, /@import/);
  assert.equal(validateCss('@IMPORT "x.css"; .a { color: red }').ok, false);
  assert.equal(validateCss('.a::after { content: "@import" }').ok, true, 'text in a string is not an import');
});

test('external http(s) url(), image-set() and @keyframes are refused (SEC H-1)', () => {
  assert.equal(validateCss('input[value^="a"] { background: url(https://evil.example/a) }').ok, false);
  assert.equal(validateCss('.a { background: url("http://evil.example/x.png") }').ok, false);
  assert.equal(validateCss('.a { background: url(//evil.example/x.png) }').ok, false);
  assert.equal(validateCss('.a { background: u\\72 l(https://evil.example/x.png) }').ok, false);
  assert.equal(validateCss('.a { content: "/*"; background: url(https://evil.example/leak); content: "*/"; }').ok, false);
  assert.equal(validateCss('.a { background: url("ht\\\ntps://evil.example/leak"); }').ok, false);
  assert.equal(validateCss('.a { background: image-set("https://evil.example/leak.png" 1x); }').ok, false);
  assert.equal(validateCss('.a { background: image-set(url("local.png") 1x, "https://evil.example/leak.png" 2x); }').ok, false);
  assert.equal(validateCss('@keyframes hide { to { opacity: 0 } } html { animation: hide 1ms forwards }').ok, false);
  assert.equal(validateCss('.a::after { content: "url(https://example.com)"; }').ok, true, 'plain string content is not a url()');
});

test('only data:, fragments and paths on the same site are allowed as addresses, however they are written', () => {
  const css = (value) => `.a { background: ${value} }`;
  for (const value of [
    'url(ftp://evil.example/x)', 'url(ws://evil.example/x)', 'url(blob:https://evil.example/1)', 'url(javascript:1)',
    'url("\\\\\\\\evil.example/x")', 'url("/\\\\evil.example/x")', 'url("ht\\9 tps://evil.example/x")', 'url("\\1 https://evil.example/x")',
    'url("https:evil.example/x")', 'src("https://evil.example/x")', 'src(/* a */ "https://evil.example/x")', 'src(var(--x))',
    'image-set(var(--x) 1x)', 'image-set(attr(data-x) 1x)', 'image-set(env(--x) 1x)', 'image-set(if(else: "a") 1x)', 'image-set(--pick() 1x)',
    'url(/*) , url(https://evil.example/x) /**/',
  ]) assert.equal(validateCss(css(value)).ok, false, value);
  for (const value of [
    'url(img/a.png)', 'url("/img/a.png")', 'url(#grad)', 'url("data:image/png;base64,AAAA")', 'image-set("a.png" 1x, url("/b.png") 2x)',
    'var(--bg)', 'linear-gradient(red, var(--x))', 'url(a.png), var(--x)', 'url(/*x*/a.png)', 'url("img/12:30.png")',
  ]) assert.equal(validateCss(css(value)).ok, true, value);
});

test('previously saved style fixes with external url() or @keyframes stay visible but disabled on upgrade', () => {
  const migrated = normalizeStyles({
    version: 1,
    sites: {
      [SITE]: [
        { id: 'st_ext', css: '.a { background: url("https://cdn.example/bg.png"); }', label: 'Legacy BG', enabled: true, createdAt: 1 },
        { id: 'st_kf', css: '@keyframes spin { to { transform: rotate(360deg) } }', label: 'Legacy Anim', enabled: true, createdAt: 2 },
        { id: 'st_ok', css: '.b { color: red }', label: 'Safe', enabled: true, createdAt: 3 },
      ],
    },
  });
  const fixes = siteStyles(migrated, SITE);
  assert.deepEqual(fixes.map((f) => f.id), ['st_ext', 'st_kf', 'st_ok'], 'restricted legacy fixes are kept, not silently dropped');
  assert.equal(fixes[0].enabled, false);
  assert.match(fixes[0].disabledReason ?? '', /Disabled after security update/);
  assert.equal(fixes[1].enabled, false);
  assert.match(fixes[1].disabledReason ?? '', /Disabled after security update/);
  assert.equal(fixes[2].enabled, true);
  assert.equal(fixes[2].disabledReason, undefined);

  // Turning a restricted legacy fix back on is refused; it can still be removed.
  const triedOn = setStyleEnabled(migrated, 'st_ext', true);
  assert.equal(siteStyles(triedOn, SITE)[0].enabled, false);
  const removed = removeStyle(migrated, 'st_ext');
  assert.deepEqual(siteStyles(removed, SITE).map((f) => f.id), ['st_kf', 'st_ok']);
});

test('one tab keeps at most 64 KB of fixes in total', () => {
  const big = (n) => `.a${n} { color: red }` + '/*' + 'x'.repeat(MAX_CSS_BYTES / 2 - 50) + '*/';
  const kept = normalizeTabStyles({
    '7': [
      { id: 'st_a', css: big(1), origin: SITE },
      { id: 'st_b', css: big(2), origin: SITE },
      { id: 'st_c', css: big(3), origin: SITE },
    ],
  });
  const total = kept['7'].reduce((sum, f) => sum + cssBytes(f.css), 0);
  assert.ok(total <= MAX_CSS_BYTES, `kept ${total} bytes`);
  assert.deepEqual(kept['7'].map((f) => f.id), ['st_a', 'st_b']);
});

test('the overlay guard is linear: hostile input at the 64 KB cap is scanned in milliseconds', () => {
  const hostile = [
    '['.repeat(MAX_CSS_BYTES),
    'a['.repeat(MAX_CSS_BYTES / 2),
    '\\'.repeat(MAX_CSS_BYTES),
    'u\\72 l('.repeat(MAX_CSS_BYTES / 8),
    'url('.repeat(MAX_CSS_BYTES / 4),
    '"\\\r\n'.repeat(MAX_CSS_BYTES / 4),
    '/*'.repeat(MAX_CSS_BYTES / 2),
  ];
  for (const css of hostile) {
    const started = process.hrtime.bigint();
    selectorTargetsOverlay(css);
    validateCss(css);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 250, `${css.slice(0, 12).replace(/\W/g, '?')}… took ${ms} ms`);
  }
});

// ─── The worker's copy of what storage holds (src/background/styles.ts, audit phase 3b-2) ───────────────────────

register('./helpers/ts-transpile-hooks.mjs', import.meta.url);
globalThis.__BROWSERZAP_E2E__ = false;

/** Any chrome.* member the imported modules touch while loading answers with a stub (events take listeners and ignore them). */
function loose() {
  return new Proxy(function stub() {}, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (Object.hasOwn(target, key)) return target[key];
      if (key === 'lastError') return undefined;
      return (target[key] = key.startsWith('on') ? { addListener() {}, removeListener() {}, hasListener: () => false } : loose());
    },
    apply: () => Promise.resolve(undefined),
  });
}

/** A chrome.storage stand-in with change events; `gets` counts reads per area, `sets` writes. */
function fakeStorage(local = {}, session = {}) {
  const areas = { local: { ...local }, session: { ...session } };
  const gets = { local: 0, session: 0 };
  const sets = { local: 0, session: 0 };
  const listeners = [];
  const gate = { local: null };
  const area = (name) => ({
    get: async (key) => {
      gets[name]++;
      const copy = structuredClone(key in areas[name] ? { [key]: areas[name][key] } : {});
      if (gate[name]) await gate[name];
      return copy;
    },
    set: async (items) => { sets[name]++; Object.assign(areas[name], structuredClone(items)); },
  });
  globalThis.chrome = Object.assign(loose(), {
    storage: { local: area('local'), session: area('session'), onChanged: { addListener: (fn) => listeners.push(fn) } },
    tabs: Object.assign(loose(), { get: async () => null, query: async () => [] }),
    scripting: { insertCSS: async () => {}, removeCSS: async () => {} },
  });
  return {
    areas, gets, sets, gate,
    /** What another extension page (Settings) does: write the key, and the worker is told. */
    writeElsewhere(name, key, value) {
      const oldValue = areas[name][key];
      areas[name][key] = structuredClone(value);
      for (const fn of listeners) fn({ [key]: { oldValue, newValue: value } }, name);
    },
  };
}

const siteWith = (css) => addSiteStyle(normalizeStyles(undefined), SITE, { css, label: css }).store;

test('perf 3b-2: the fix lists are read from storage once, then served until something changes', async () => {
  const fake = fakeStorage({ bz_styles: siteWith('a { color: red }') });
  const styles = await import('../src/background/styles.ts?cache-reads');
  for (let i = 0; i < 6; i++) {
    assert.equal(siteStyles(await styles.readStyles(), SITE).length, 1);
    assert.deepEqual(await styles.readTabStyles(5), []);
  }
  assert.equal(fake.gets.local, 1, 'one storage.local read for six page loads');
  assert.equal(fake.gets.session, 1, 'one storage.session read for six page loads');

  // A restarted worker has an empty memory: its own copy reads storage again.
  const restarted = await import('../src/background/styles.ts?cache-restarted');
  assert.equal(siteStyles(await restarted.readStyles(), SITE).length, 1);
  assert.equal(fake.gets.local, 2);
});

test('perf 3b-2: a change saved from Settings (another page) or by the worker itself is never answered with the old list', async () => {
  const fake = fakeStorage({ bz_styles: siteWith('a { color: red }') });
  const styles = await import('../src/background/styles.ts?cache-fresh');
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].css, 'a { color: red }');

  // Settings: the person turns the fix off and adds another one, straight into chrome.storage.local.
  const edited = siteWith('b { color: blue }');
  fake.writeElsewhere('local', 'bz_styles', edited);
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].css, 'b { color: blue }', 'a Settings write is seen');

  const off = setStyleEnabled(edited, siteStyles(edited, SITE)[0].id, false);
  fake.writeElsewhere('local', 'bz_styles', off);
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].enabled, false, 'a fix turned off is seen');

  // The worker's own write (style_apply, style_remove).
  await styles.writeStyles(siteWith('c { color: green }'));
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].css, 'c { color: green }', 'the worker\'s own write is seen');
  await styles.writeStyles(normalizeStyles(undefined));
  assert.deepEqual(siteStyles(await styles.readStyles(), SITE), [], 'a removal is seen');

  // Tab fixes in the session store.
  const tabFix = { id: 'st_t1', css: 'p { margin: 0 }', label: '', enabled: true, createdAt: 1, origin: SITE };
  await styles.writeTabStyles(7, [tabFix]);
  assert.deepEqual((await styles.readTabStyles(7)).map((f) => f.id), ['st_t1']);
  await styles.writeTabStyles(7, []);
  assert.deepEqual(await styles.readTabStyles(7), []);
});

test('perf 3b-2: a read that was already under way when a change landed does not put the old list back', async () => {
  const fake = fakeStorage({ bz_styles: siteWith('a { color: red }') });
  const styles = await import('../src/background/styles.ts?cache-race');
  let release;
  fake.gate.local = new Promise((resolve) => { release = resolve; });
  const slow = styles.readStyles(); // reads the old list, and is held up
  await new Promise((resolve) => setImmediate(resolve));
  fake.gate.local = null;
  fake.writeElsewhere('local', 'bz_styles', siteWith('b { color: blue }'));
  release();
  await slow;
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].css, 'b { color: blue }', 'the next read is the new list, not the held-up old one');
});

test('perf 3b-2: forgetting a closed tab that had no fix writes nothing, and one that had is cleared', async () => {
  const fake = fakeStorage();
  const styles = await import('../src/background/styles.ts?cache-forget');
  await styles.forgetTabStyles(11);
  await styles.forgetTabStyles(12);
  assert.equal(fake.sets.session, 0, 'tabs without fixes cost no write');
  await styles.writeTabStyles(11, [{ id: 'st_x', css: 'p { margin: 0 }', label: '', enabled: true, createdAt: 1, origin: SITE }]);
  assert.equal(fake.sets.session, 1);
  await styles.forgetTabStyles(11);
  assert.equal(fake.sets.session, 2);
  assert.deepEqual(await styles.readTabStyles(11), []);
});

test('perf 3b-2: re-styling the open tabs after a Settings change reads the new list, even before the change event reached the worker', async () => {
  const before = siteWith('a { color: red }');
  const fake = fakeStorage({ bz_styles: before });
  chrome.tabs.query = async () => [{ id: 3, url: `${SITE}/page` }];
  const styles = await import('../src/background/styles.ts?cache-restyle');
  await styles.readStyles(); // the worker holds the old list
  const after = siteWith('b { color: blue }');
  fake.areas.local.bz_styles = structuredClone(after); // saved by Settings; no event delivered yet
  const readsBefore = fake.gets.local;
  await styles.restyleTabs(before, after);
  assert.ok(fake.gets.local > readsBefore, 'the sync read storage instead of the old copy');
  assert.equal(siteStyles(await styles.readStyles(), SITE)[0].css, 'b { color: blue }');
});
