/**
 * The overlay helpers shared by the Stop pill, the approval card and the hand-off prompt (SEC-C1, SEC-H7).
 * Pure enough to run without a page: an element is anything with `style.setProperty`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { pointerYield, noteYieldPoint, suppressHost, restoreHost } = await import('../src/engine/overlay.ts');

const listeners = [];
globalThis.addEventListener = (type, fn) => listeners.push([type, fn]);

/** An element with a box that tests can move (as a scroll, a resize or a repaint would). */
function fakeElement(box = { left: 0, top: 0, right: 100, bottom: 40 }) {
  const style = new Map();
  return {
    box,
    isConnected: true,
    getBoundingClientRect() { return { ...this.box, width: this.box.right - this.box.left, height: this.box.bottom - this.box.top }; },
    style: {
      setProperty: (name, value, priority = '') => style.set(name, { value, priority }),
      removeProperty: (name) => style.delete(name),
    },
    read: (name) => style.get(name),
  };
}
const events = (type) => { for (const [t, fn] of listeners) if (t === type) fn(); };
// Each test starts later than the last ended: the live points are module state, as in a page.
let clock = 1000;
const mockClock = (t) => { clock += 100000; t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: clock }); };
const pe = (el) => el.read('pointer-events').value;

test('SEC-C1: a part on a live press point takes no pointer events, a repaint or a rebuild inside the window stays dead', (t) => {
  mockClock(t);
  const card = fakeElement();
  const yielder = pointerYield();
  yielder.apply(card);
  assert.equal(pe(card), 'auto');
  noteYieldPoint({ x: 50, y: 20 }, 1200);
  yielder.aside(card);
  assert.equal(pe(card), 'none');
  yielder.apply(card); // a repaint
  assert.equal(pe(card), 'none');
  const rebuilt = fakeElement();
  yielder.apply(rebuilt);
  assert.equal(pe(rebuilt), 'none', 'a rebuilt card too');
  t.mock.timers.tick(1201);
  assert.equal(pe(rebuilt), 'auto');
});

test('SEC-C1: a part elsewhere is untouched, and a part that moves onto a live point (scroll, resize, repaint) is dead there', (t) => {
  mockClock(t);
  const card = fakeElement({ left: 300, top: 300, right: 400, bottom: 340 });
  const yielder = pointerYield();
  yielder.apply(card);
  noteYieldPoint({ x: 50, y: 20 }, 1200);
  yielder.aside(card);
  assert.equal(pe(card), 'auto', 'the press is not on it');
  // The page moves the target, the card follows it onto the point (follow() -> place() -> apply)
  card.box = { left: 0, top: 0, right: 100, bottom: 40 };
  yielder.apply(card);
  assert.equal(pe(card), 'none', 'moved onto a live point');
  t.mock.timers.tick(1201);
  assert.equal(pe(card), 'auto');

  // A resize or scroll alone (no repaint of ours) is also a move
  card.box = { left: 300, top: 300, right: 400, bottom: 340 };
  noteYieldPoint({ x: 50, y: 20 }, 1200);
  yielder.aside(card);
  assert.equal(pe(card), 'auto');
  card.box = { left: 0, top: 0, right: 100, bottom: 40 };
  events('resize');
  assert.equal(pe(card), 'none', 'a resize moved it onto the point');
  card.box = { left: 300, top: 300, right: 400, bottom: 340 };
  events('scroll');
  assert.equal(pe(card), 'auto', 'and moving off the point gives it back');
});

test('SEC-C1: overlapping presses last until the newest one ends', (t) => {
  mockClock(t);
  const pill = fakeElement();
  const yielder = pointerYield();
  noteYieldPoint({ x: 10, y: 10 }, 1000);
  yielder.aside(pill);
  t.mock.timers.tick(600);
  noteYieldPoint({ x: 10, y: 10 }, 1000); // a second press at 600 ms
  yielder.aside(pill);
  t.mock.timers.tick(600); // 1200 ms: the first press ended at 1000
  assert.equal(pe(pill), 'none', 'the older timer must not re-enable the part');
  t.mock.timers.tick(500);
  assert.equal(pe(pill), 'auto');
});

test('SEC-H7: restoring a suppressed host keeps display:block !important', () => {
  const host = { el: fakeElement() };
  host.el.style.setProperty('display', 'block', 'important');
  suppressHost(host);
  assert.deepEqual(host.el.read('display'), { value: 'none', priority: 'important' });
  restoreHost(host);
  assert.deepEqual(host.el.read('display'), { value: 'block', priority: 'important' }, 'a page rule `div { display: none }` cannot win after a restore');
  suppressHost(null);
  restoreHost(null);
});

test('SEC-C1 / 2b: a part with a limit (the Stop pill) is live for a moment even while an agent presses beside it without a break', (t) => {
  mockClock(t);
  const pill = fakeElement();
  const yielder = pointerYield({ deadMs: 2500, liveMs: 600 });
  yielder.apply(pill);
  const states = [];
  // The agent presses on the pill's place every 500 ms for 8 s, with no pause longer than the press window.
  for (let ms = 0; ms <= 8000; ms += 100) {
    if (ms % 500 === 0) { noteYieldPoint({ x: 50, y: 20 }, 1200); yielder.aside(pill); }
    states.push([ms, pe(pill)]);
    t.mock.timers.tick(100);
  }
  const live = states.filter(([, v]) => v === 'auto').map(([ms]) => ms);
  assert.ok(live.length > 0, 'the pill became pressable at least once');
  assert.ok(live[0] <= 2500 + 600, `first live window starts by ${2500 + 600} ms, was ${live[0]}`);
  // It is dead first (the press is honoured), live for a bounded gap, dead again, and never dead for longer than deadMs + a tick.
  assert.equal(states[1][1], 'none', 'a fresh press still makes the pill yield');
  let run = 0, longest = 0;
  for (const [, v] of states) { run = v === 'none' ? run + 100 : 0; longest = Math.max(longest, run); }
  assert.ok(longest <= 2500 + 200, `longest unbroken dead time ${longest} ms`);
});

test('SEC-C1 / 2b: the approval card and Done have no such limit: continuous presses keep them dead', (t) => {
  mockClock(t);
  const card = fakeElement();
  const yielder = pointerYield();
  yielder.apply(card);
  for (let ms = 0; ms <= 8000; ms += 100) {
    if (ms % 500 === 0) { noteYieldPoint({ x: 50, y: 20 }, 1200); yielder.aside(card); }
    assert.equal(pe(card), 'none', `still dead at ${ms} ms`);
    t.mock.timers.tick(100);
  }
});

test('SEC-C1 / 2b: a limited part still yields to a single press for its whole window', (t) => {
  mockClock(t);
  const pill = fakeElement();
  const yielder = pointerYield({ deadMs: 2500, liveMs: 600 });
  yielder.apply(pill);
  noteYieldPoint({ x: 50, y: 20 }, 1200);
  yielder.aside(pill);
  t.mock.timers.tick(1100);
  assert.equal(pe(pill), 'none', 'inside the window');
  t.mock.timers.tick(200);
  assert.equal(pe(pill), 'auto', 'after it');
});

test('SEC-C1 / 2b: a gap of a few milliseconds between presses does not restart the Stop pill\'s dead-time count', (t) => {
  mockClock(t);
  const pill = fakeElement();
  const yielder = pointerYield({ deadMs: 2500, liveMs: 600 });
  yielder.apply(pill);
  // Each press holds the pill for 1200 ms; the agent presses again 1210 ms later, so the pill is pressable for 10 ms only.
  let liveFor = 0;
  let longest = 0;
  let run = 0;
  for (let ms = 0; ms <= 12000; ms += 10) {
    if (ms % 1210 === 0) { noteYieldPoint({ x: 50, y: 20 }, 1200); yielder.aside(pill); }
    if (pe(pill) === 'auto') liveFor += 10; // eslint-disable-line
    run = pe(pill) === 'none' ? run + 10 : 0;
    longest = Math.max(longest, run);
    t.mock.timers.tick(10);
  }
  assert.ok(liveFor >= 600, `the pill was pressable for ${liveFor} ms in 12 s`);
  assert.ok(longest <= 2500 + 200, `longest unbroken dead time ${longest} ms`);
});
