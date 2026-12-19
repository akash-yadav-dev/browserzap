/**
 * The site-error rule is pure (src/engine/site-error-rules.ts), so its
 * boundaries are pinned here; the DOM adapter is covered by
 * tests/e2e/reliability.e2e.mjs against a real page.
 *
 * The rule must recognise the app's own 500 page (D-34) and must not fire on
 * ordinary content: a "500" in a price or a table cell is not an error page.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSiteError } from '../src/engine/site-error-rules.ts';

const h = (level, text) => ({ level, text });
const facts = (over = {}) => ({ headings: [h(1, 'Welcome Back')], text: 'Welcome back. Records per page 10.', ...over });

test('an h1 that is an HTTP error status is a site error', () => {
  assert.deepEqual(detectSiteError(facts({ headings: [h(1, '500')] })), { status: 500, text: '500' });
  assert.deepEqual(detectSiteError(facts({ headings: [h(1, '500 Internal Server Error')] })), { status: 500, text: '500 Internal Server Error' });
  assert.equal(detectSiteError(facts({ headings: [h(2, 'Error 502')] }))?.status, 502);
  assert.equal(detectSiteError(facts({ headings: [h(2, 'HTTP 503')] }))?.status, 503);
  assert.equal(detectSiteError(facts({ headings: [h(1, '504 Gateway Time-out')] }))?.status, 504);
  assert.equal(detectSiteError(facts({ headings: [h(1, '404 Not Found')] }))?.status, 404);
});

test('a status the site does not show on an error page, or a longer number, is not a signal', () => {
  assert.equal(detectSiteError(facts({ headings: [h(1, '418 I am a teapot')] })), null);
  assert.equal(detectSiteError(facts({ headings: [h(1, '200 OK')] })), null);
  assert.equal(detectSiteError(facts({ headings: [h(1, '5000 items')] })), null);
});

test('an error phrase in a page heading is a site error on its own', () => {
  const found = detectSiteError(facts({ headings: [h(1, 'Something went wrong')] }));
  assert.deepEqual(found, { status: null, text: 'something went wrong' });
  assert.equal(detectSiteError(facts({ headings: [h(2, 'We have encountered an error')] }))?.text, 'we have encountered an error');
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Service Unavailable')] }))?.text, 'service unavailable');
});

test('a heading below h2 is a section, not what the page is', () => {
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Help centre'), h(3, 'Something went wrong?')] })), null);
});

test('a "500" in a price, a table cell or the body is not an error page', () => {
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Products')], text: 'Flagship laptop 500 USD' })), null);
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Orders')], text: 'Order 500 shipped' })), null);
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Pricing'), h(2, '500')], text: 'per month' })), null,
    'a bare status in a section heading could be a price tier');
  assert.equal(detectSiteError(facts({ headings: [h(1, 'Pricing'), h(2, '500 Internal Server Error')] }))?.status, 500,
    'a section heading that spells out the status is still one');
});

test('a phrase in the body needs a 5xx from the page at the same time', () => {
  const body = facts({ headings: [h(1, 'Dashboard')], text: 'Error: something went wrong while loading your data.' });
  assert.equal(detectSiteError(body), null, 'a handled error in the body is not an error page');
  assert.deepEqual(detectSiteError({ ...body, network5xx: true }), { status: null, text: 'something went wrong' });
  assert.equal(detectSiteError({ ...body, headings: [h(1, 'Dashboard')], text: 'All good', network5xx: true }), null,
    'a 5xx alone is not a page');
});

test('perf 3b-1: the body text is read only when a 5xx makes it count', () => {
  let reads = 0;
  const text = () => { reads += 1; return 'Sorry, something went wrong.'; };
  const body = { headings: [h(1, 'Dashboard')], text };
  assert.equal(detectSiteError(body), null);
  assert.equal(detectSiteError({ ...body, network5xx: false }), null);
  assert.equal(reads, 0, 'no 5xx: the page text is never read');
  assert.equal(detectSiteError({ headings: [h(1, '500')], text, network5xx: false })?.status, 500);
  assert.equal(reads, 0, 'a heading decides on its own');
  assert.deepEqual(detectSiteError({ ...body, network5xx: true }), { status: null, text: 'something went wrong' });
  assert.equal(reads, 1);
  assert.equal(detectSiteError({ headings: [h(1, 'Dashboard')], text: () => 'All good', network5xx: true }), null);
});
