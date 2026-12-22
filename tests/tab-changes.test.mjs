/**
 * "Since you were last here" diffing (0.8.5, tab rule D-0.8-11).
 *
 * The note must describe what changed without ever carrying a field value.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { diffTabState } = await import('../src/background/tab-changes.ts');

const snapshot = (over = {}) => ({
  url: 'https://example.test/new-story',
  title: 'New story',
  docId: 'doc-1',
  filled: 1,
  empty: 3,
  scrollX: 0,
  scrollY: 0,
  ...over,
});

test('nothing changed means no note', () => {
  assert.equal(diffTabState(snapshot(), snapshot()), null);
  assert.equal(diffTabState(null, snapshot()), null);
  assert.equal(diffTabState(snapshot(), null), null);
});

test('a navigation and a replaced document are named', () => {
  const changed = diffTabState(
    snapshot(),
    snapshot({ url: 'https://example.test/p/abc', docId: 'doc-2', title: 'Draft' }),
  );
  assert.equal(changed.documentChanged, true);
  assert.match(changed.summary, /moved from/);
  assert.match(changed.summary, /title changed/);
  assert.equal(changed.urlBefore, 'https://example.test/new-story');
  assert.equal(changed.urlAfter, 'https://example.test/p/abc');
});

test('a reload with the same address is reported as a document change', () => {
  const changed = diffTabState(snapshot(), snapshot({ docId: 'doc-2' }));
  assert.equal(changed.documentChanged, true);
  assert.match(changed.summary, /reloaded/);
});

test('field counts move without values ever being read', () => {
  const changed = diffTabState(
    snapshot({ filled: 1, empty: 3 }),
    snapshot({ filled: 3, empty: 1 }),
  );
  assert.equal(changed.fieldsChanged, 2);
  assert.match(changed.summary, /2 field\(s\) changed/);
  assert.equal('values' in changed, false);
  assert.equal(JSON.stringify(changed).includes('secret'), false);
});

test('a scroll alone is not reported (pages scroll themselves); with another change it is noted', () => {
  assert.equal(diffTabState(snapshot(), snapshot({ scrollY: 20 })), null);
  assert.equal(diffTabState(snapshot(), snapshot({ scrollY: 400 })), null, 'a page that scrolled itself is not a change to report');
  const scrolled = diffTabState(snapshot(), snapshot({ scrollY: 400, filled: 2 }));
  assert.equal(scrolled.scrollChanged, true);
  assert.match(scrolled.summary, /scrolled/);
  assert.match(scrolled.summary, /by the person or the page/, 'never blames the person for what the page did');
});

test('a fragment-only address change is not a navigation', () => {
  assert.equal(
    diffTabState(snapshot({ url: 'https://example.test/doc#one' }), snapshot({ url: 'https://example.test/doc#two' })),
    null,
  );
});

test('SEC-H6: the note carries the address with credential parameters removed, before and after', () => {
  const changes = diffTabState(
    snapshot({ url: 'https://example.test/cb?code=oneTimeCode123&state=s1' }),
    snapshot({ url: 'https://example.test/done#access_token=tok999tok999&expires_in=3600', docId: 'doc-2' }),
  );
  assert.ok(changes);
  const text = JSON.stringify(changes);
  assert.ok(!text.includes('oneTimeCode123') && !text.includes('tok999tok999'), text);
  assert.ok(changes.urlBefore.includes('state=s1') && changes.urlAfter.includes('expires_in=3600'), 'the rest of the address stays');
});
