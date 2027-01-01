import test from 'node:test';
import assert from 'node:assert/strict';
import { requestCount } from '../src/actions/request-count.ts';

test('only continuous tracking distinguishes zero requests from unknown activity', () => {
  const before = { networkStarted: 4, networkTrackingId: 1, networkOutbound: 8 };
  const after = { tracked: true, trackingId: 1, started: 4, outbound: 8 };
  assert.equal(requestCount(before, { ...after, outbound: 9 }), undefined);
  assert.equal(requestCount(before, after), 0);
  assert.equal(requestCount(before, { ...after, started: 6 }), 2);
  assert.equal(requestCount({}, after), undefined);
  assert.equal(requestCount({ networkStarted: 4 }, after), undefined);
  assert.equal(requestCount(before, { ...after, tracked: false }), undefined);
  assert.equal(requestCount(before, { ...after, trackingId: 2 }), undefined);
  assert.equal(requestCount(before, { ...after, started: 3 }), undefined);
});
