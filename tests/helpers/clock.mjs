/**
 * Run async work under node:test mock timers (setTimeout and Date), moving the clock in small slices until the work
 * settles. For tests that only wait for a product time limit to pass: the limit still fires at its exact mock time, so
 * what the test asserts (a bound is kept, a late answer is used) is unchanged, without spending the time.
 *
 *   const out = await underClock(t, () => siteErrorOn(tab));   // the clock only moves while `work` is pending
 *
 * `t` is the test context (mocks are undone when the test ends). `step` is the slice in mock ms (timers inside a slice
 * fire in order at their own times); `limit` is the most mock time to spend before giving up with an error.
 */
const enabled = new WeakSet();

export async function underClock(t, work, { step = 50, limit = 20_000, apis = ['setTimeout', 'Date'] } = {}) {
  if (!enabled.has(t)) {
    // Start the mock Date at the real time, so a timestamp taken before the first call stays comparable with later ones.
    t.mock.timers.enable({ apis, now: Date.now() });
    enabled.add(t);
  }
  let settled = false;
  const promise = work();
  promise.then(() => { settled = true; }, () => { settled = true; });
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  for (let spent = 0; !settled && spent < limit; spent += step) {
    await turn();
    if (settled) break;
    t.mock.timers.tick(step);
  }
  await turn();
  if (!settled) throw new Error(`the work was still pending after ${limit} ms of mock time`);
  return promise;
}
