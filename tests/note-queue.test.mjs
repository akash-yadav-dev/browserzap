/**
 * src/background/note-queue.ts (perf wave 2, C3): createOrderedQueue<K>() returns `(key, run) => void`.
 * Per key the operations run one after another; a failing operation does not stop the next; different keys never wait
 * for each other; the returned function never throws and returns nothing.
 *
 * Written by the test layer from the contract in the module's doc comment, not from the implementation. The tail map is
 * private, so "the entry is removed when the queue drains" is only proved from outside as "a new operation after the
 * queue drained still starts and runs in order".
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { createOrderedQueue } = await import('../src/background/note-queue.ts');

/** A promise the test settles by hand, so "has not started yet" is a state the test controls. */
function gate() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('operations on one key run strictly in the order they were queued, each starting only after the one before has ended', async () => {
  const queue = createOrderedQueue();
  const events = [];
  const first = gate();
  const second = gate();
  queue('tab-1', async () => { events.push('start 1'); await first.promise; events.push('end 1'); });
  queue('tab-1', async () => { events.push('start 2'); await second.promise; events.push('end 2'); });
  queue('tab-1', async () => { events.push('start 3'); events.push('end 3'); });
  await tick();
  assert.deepEqual(events, ['start 1'], 'only the first has started; the others wait for it');
  first.resolve();
  await tick();
  assert.deepEqual(events, ['start 1', 'end 1', 'start 2'], 'the second starts when the first ended, the third still waits');
  second.resolve();
  await tick();
  assert.deepEqual(events, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
});

test('the order holds when a later operation is faster than an earlier one (a show that has to inject first, then a hide)', async () => {
  const queue = createOrderedQueue();
  const done = [];
  queue(7, async () => { await tick(60); done.push('show'); });
  queue(7, async () => { done.push('hide'); });
  await tick(150);
  assert.deepEqual(done, ['show', 'hide']);
});

test('an operation is not started synchronously: run is called after the queueing call has returned', async () => {
  const queue = createOrderedQueue();
  let started = false;
  queue('k', async () => { started = true; });
  // Callers rely on being able to queue the next command, or do other work, before the first one begins.
  assert.equal(started, false, 'run was not called inside the queueing call');
  await tick();
  assert.equal(started, true);
});

test('a rejecting operation does not block the next one, and nothing is left unhandled', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const queue = createOrderedQueue();
    const events = [];
    queue('k', async () => { events.push('a'); throw new Error('engine call failed'); });
    queue('k', async () => { events.push('b'); });
    queue('k', () => { events.push('c'); return Promise.reject(new Error('second failure')); });
    queue('k', async () => { events.push('d'); });
    await tick(60);
    assert.deepEqual(events, ['a', 'b', 'c', 'd'], 'every operation ran, in order, past two failures');
    assert.deepEqual(unhandled, [], 'the failures were swallowed by the queue');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a failure after a wait does not let the next operation start early', async () => {
  const queue = createOrderedQueue();
  const events = [];
  const slowFailure = gate();
  queue('k', async () => { events.push('start 1'); await slowFailure.promise; });
  queue('k', async () => { events.push('start 2'); });
  await tick();
  assert.deepEqual(events, ['start 1']);
  slowFailure.reject(new Error('late failure'));
  await tick();
  assert.deepEqual(events, ['start 1', 'start 2'], 'the next one starts once the failing one has ended');
});

test('different keys never wait for each other: a stuck operation on one key leaves the other key running', async () => {
  const queue = createOrderedQueue();
  const events = [];
  const stuck = gate();
  queue('tab-1', async () => { events.push('1 start'); await stuck.promise; events.push('1 end'); });
  queue('tab-1', async () => { events.push('1 next'); });
  queue('tab-2', async () => { events.push('2 start'); });
  queue('tab-2', async () => { events.push('2 next'); });
  await tick();
  assert.deepEqual(events.filter((e) => e.startsWith('2')), ['2 start', '2 next'], 'tab-2 ran to the end while tab-1 is stuck');
  assert.deepEqual(events.filter((e) => e.startsWith('1')), ['1 start'], 'tab-1 is still on its first operation');
  stuck.resolve();
  await tick();
  assert.deepEqual(events.filter((e) => e.startsWith('1')), ['1 start', '1 end', '1 next']);
});

test('keys are compared by identity, like a Map: 1 and "1" are two keys, two equal numbers are one', async () => {
  const queue = createOrderedQueue();
  const events = [];
  const stuck = gate();
  queue(1, async () => { events.push('number start'); await stuck.promise; });
  queue('1', async () => { events.push('string start'); });
  queue(1, async () => { events.push('number next'); });
  await tick();
  assert.deepEqual(events, ['number start', 'string start'], 'the string key is independent; the second number waits');
  stuck.resolve();
  await tick();
  assert.deepEqual(events, ['number start', 'string start', 'number next']);
});

test('the queueing call returns undefined and never throws, even when run throws synchronously or returns a rejected promise', async () => {
  const queue = createOrderedQueue();
  assert.equal(queue('k', async () => {}), undefined);
  assert.doesNotThrow(() => queue('k', () => { throw new Error('sync throw inside run'); }));
  assert.doesNotThrow(() => queue('k', () => Promise.reject(new Error('rejected'))));
  const ran = [];
  queue('k', async () => { ran.push('after'); });
  await tick(60);
  assert.deepEqual(ran, ['after'], 'the queue still works after a run that threw synchronously');
});

test('after the queue has drained, a new operation on the same key starts at once and later ones keep their order', async () => {
  const queue = createOrderedQueue();
  const events = [];
  queue('k', async () => { events.push('first round 1'); });
  queue('k', async () => { events.push('first round 2'); });
  await tick(40);
  assert.deepEqual(events, ['first round 1', 'first round 2'], 'the queue drained');
  // A new round on the same key (the tab is shown, hidden, then shown again later).
  const gateA = gate();
  queue('k', async () => { events.push('second round 1'); await gateA.promise; events.push('second round 1 end'); });
  queue('k', async () => { events.push('second round 2'); });
  await tick();
  assert.deepEqual(events.slice(2), ['second round 1'], 'the new first operation did not wait for anything and the next waits for it');
  gateA.resolve();
  await tick();
  assert.deepEqual(events.slice(2), ['second round 1', 'second round 1 end', 'second round 2']);
});

test('after a drain that ended in a failure the key is usable again, and a key that failed does not poison another round', async () => {
  const queue = createOrderedQueue();
  const events = [];
  queue('k', async () => { throw new Error('boom'); });
  await tick(40);
  queue('k', async () => { events.push('later'); });
  await tick(40);
  assert.deepEqual(events, ['later']);
});

test('many operations queued at once on several keys all run, each key in its own order', async () => {
  const queue = createOrderedQueue();
  const seen = new Map();
  for (let i = 0; i < 40; i += 1) {
    for (const key of ['a', 'b', 'c']) {
      queue(key, async () => {
        // Alternate fast and slow so a missing chain would reorder them.
        if (i % 3 === 0) await tick(3);
        if (!seen.has(key)) seen.set(key, []);
        seen.get(key).push(i);
      });
    }
  }
  for (const end = Date.now() + 5000; Date.now() < end && [...seen.values()].some((v) => v.length < 40) || seen.size < 3;) await tick(10);
  const expected = Array.from({ length: 40 }, (_, i) => i);
  for (const key of ['a', 'b', 'c']) assert.deepEqual(seen.get(key), expected, `key ${key}: every operation ran, in queue order`);
});

test('a drain does not forget a newer operation: one queued while an earlier one ends is still waited for by the next (the tail check)', async () => {
  const queue = createOrderedQueue();
  const events = [];
  const hold = gate();
  const second = gate();
  queue('k', async () => { events.push('1 start'); await hold.promise; events.push('1 end'); });
  queue('k', async () => { events.push('2 start'); await second.promise; events.push('2 end'); });
  // Operation 1 ends while 2 is queued behind it. Its cleanup must not remove the entry that now belongs to 2,
  // or the operation queued next would start beside 2 instead of after it.
  hold.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(events, ['1 start', '1 end', '2 start'], 'operation 2 is running');
  queue('k', async () => { events.push('3 start'); });
  await new Promise(setImmediate);
  assert.deepEqual(events, ['1 start', '1 end', '2 start'], 'operation 3 waits for 2');
  second.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(events, ['1 start', '1 end', '2 start', '2 end', '3 start']);
});
