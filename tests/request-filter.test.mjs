/**
 * Which network requests diagnosis ignores (src/actions/request-filter.ts).
 *
 * One injected long-poll from antivirus web protection was enough to report a
 * fully loaded page as `server_slow` and name the antivirus host as the slow
 * request (defect D-32). This list is the fix; the e2e case is
 * tests/e2e/clickable.e2e.mjs.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { isInjectedOrStreaming, isTelemetry, requestPathMatches } from '../src/actions/request-filter.ts';

test('the Kaspersky long-poll that started this is ignored, subdomains included', () => {
  const url = 'https://gc.kes.v2.scr.kaspersky-labs.com/5D4A-1B2C/9E8F-7A6B/longpooling';
  assert.equal(isInjectedOrStreaming(url, 'XHR'), true);
  assert.equal(isInjectedOrStreaming('https://kaspersky-labs.com/beacon', 'XHR'), true);
  assert.equal(isInjectedOrStreaming('https://kaspersky.com/x', 'Fetch'), true);
});

test('other security-suite injectors are ignored', () => {
  for (const host of ['avast.com', 'avg.com', 'bitdefender.net', 'eset.com', 'mcafee.com', 'norton.com', 'symantec.com']) {
    assert.equal(isInjectedOrStreaming(`https://inject.${host}/beacon`, 'XHR'), true, host);
  }
});

test('extension URLs are ignored', () => {
  assert.equal(isInjectedOrStreaming('chrome-extension://abcdefghijklmnop/collect', 'XHR'), true);
  assert.equal(isInjectedOrStreaming('moz-extension://abc/collect', 'XHR'), true);
});

test('long-poll and streaming paths are ignored whatever the host', () => {
  for (const path of ['/longpoll', '/api/longpooling', '/eventsource', '/socket', '/api/v1/sockets']) {
    assert.equal(isInjectedOrStreaming(`https://shop.example${path}`, 'XHR'), true, path);
  }
  assert.equal(isInjectedOrStreaming('https://shop.example/longpooling', 'Fetch'), true);
});

test('EventSource and WebSocket resource types are ignored', () => {
  assert.equal(isInjectedOrStreaming('https://shop.example/updates', 'EventSource'), true);
  assert.equal(isInjectedOrStreaming('wss://shop.example/live', 'WebSocket'), true);
});

test('ordinary page requests are not ignored', () => {
  for (const url of [
    'https://shop.example/api/orders',
    'https://shop.example/products?page=2',
    'https://shop.example/docs/long-polling',
    'https://shop.example/assets/app.js',
  ]) {
    assert.equal(isInjectedOrStreaming(url, 'XHR'), false, url);
  }
  assert.equal(isInjectedOrStreaming('not a url', 'XHR'), false);
});

test('analytics and telemetry beacons never count as the page being busy', () => {
  for (const host of ['google-analytics.com', 'analytics.google.com', 'googletagmanager.com', 'segment.io', 'posthog.com', 'sentry.io']) {
    assert.equal(isTelemetry(`https://${host}/collect`), true, host);
    assert.equal(isTelemetry(`https://cdn.${host}/collect`), true, `subdomain of ${host}`);
  }
  assert.equal(isTelemetry('https://shop.example/api/orders'), false);
  assert.equal(isTelemetry('not a url'), false);
});

test('a recorded request path matches the request it came from, id segments included', () => {
  // What the recorder writes: id-looking segments become "*" (pathTemplate).
  assert.equal(requestPathMatches('/api/orders/10172', '/api/orders/*'), true, 'a numeric id');
  assert.equal(requestPathMatches('/api/customers/9f81c3a2be41', '/api/customers/*'), true, 'a hex id');
  assert.equal(requestPathMatches('/api/orders/10172/items', '/api/orders/*/items'), true, 'a middle id');
  assert.equal(requestPathMatches('/api/orders', '/api/orders'), true, 'no wildcard: a plain contains');
  assert.equal(requestPathMatches('/api/orders/10172', '/api/orders'), true);
  assert.equal(requestPathMatches('/api/orders/10172', '/api/ORDERS/*'), true, 'case-insensitive');
  assert.equal(requestPathMatches('/api/invoices/10172', '/api/orders/*'), false, 'a different path');
  assert.equal(requestPathMatches('/api/orders', '/api/orders/*'), false, 'the wildcard needs its segment');
  assert.equal(requestPathMatches('/api/orders/10172', '/api/*/10172'), true);
});

