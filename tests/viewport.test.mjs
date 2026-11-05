/**
 * The device list and `page_viewport` validation
 * (bridge-server/viewport.js, docs/releases/0.9-backlog.md §V).
 *
 * Pure, so the built-in metrics and every "one mode per call" rule are pinned
 * without a browser.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVICE_NAMES, DEVICES, VIEWPORT_LIMITS, deviceByName, planViewport,
} from '../bridge-server/viewport.js';

test('the built-in list has exactly the devices the backlog names', () => {
  assert.deepEqual([...DEVICE_NAMES], [
    'iPhone SE', 'iPhone 15', 'iPhone 15 Pro Max', 'Pixel 8', 'Galaxy S23',
    'iPad Mini', 'iPad Air', 'Desktop 1280', 'Desktop 1440', 'Desktop 1920',
  ]);
  assert.equal(new Set(DEVICE_NAMES).size, DEVICE_NAMES.length);
  for (const device of DEVICES) {
    assert.ok(device.width > 0 && device.height > 0, `${device.name} has a size`);
    assert.ok(device.scale >= 1, `${device.name} has a pixel ratio`);
    assert.equal(typeof device.mobile, 'boolean');
  }
});

test('a device is found exactly, case-insensitively, and never guessed', () => {
  assert.equal(deviceByName('iPhone 15')?.width, 393);
  assert.equal(deviceByName('iphone 15')?.name, 'iPhone 15');
  assert.equal(deviceByName('  IPHONE 15  ')?.name, 'iPhone 15');
  assert.equal(deviceByName('iPhone 15 Pro')?.name, 'iPhone 15 Pro Max', 'no partial match');
  assert.equal(deviceByName('iPhone'), null);
  assert.equal(deviceByName(''), null);
  assert.equal(deviceByName(42), null);
});

test('phones and tablets get a mobile user agent; desktops keep the real one', () => {
  const phone = deviceByName('iPhone 15');
  assert.match(phone.userAgent, /^Mozilla\/5\.0 \(iPhone;/);
  assert.equal(phone.touch, true);
  const tablet = deviceByName('iPad Air');
  assert.match(tablet.userAgent, /^Mozilla\/5\.0 \(iPad;/);
  const desktop = deviceByName('Desktop 1440');
  assert.equal(desktop.mobile, false);
  assert.equal(desktop.touch, false);
  assert.equal(desktop.userAgent, null);
});

test('a device plan carries its metrics, not just its name', () => {
  const planned = planViewport({ device: 'Pixel 8' });
  assert.equal(planned.ok, true);
  assert.equal(planned.plan.mode, 'device');
  assert.deepEqual(
    { width: planned.plan.device.width, height: planned.plan.device.height, scale: planned.plan.device.scale, mobile: planned.plan.device.mobile },
    { width: 412, height: 915, scale: 2.625, mobile: true },
  );
});

test('a custom size needs width and height, and defaults to a desktop viewport', () => {
  const planned = planViewport({ width: 390, height: 844 });
  assert.equal(planned.ok, true);
  assert.equal(planned.plan.mode, 'custom');
  assert.equal(planned.plan.device.scale, 1);
  assert.equal(planned.plan.device.mobile, false);
  assert.equal(planned.plan.device.touch, false);
  assert.equal(planned.plan.device.userAgent, null);

  const mobile = planViewport({ width: 390, height: 844, scale: 3, mobile: true });
  assert.equal(mobile.plan.device.scale, 3);
  assert.equal(mobile.plan.device.touch, true);
});

test('custom sizes are bounded', () => {
  assert.equal(planViewport({ width: VIEWPORT_LIMITS.MIN_WIDTH, height: VIEWPORT_LIMITS.MIN_HEIGHT }).ok, true);
  assert.equal(planViewport({ width: VIEWPORT_LIMITS.MAX_WIDTH, height: VIEWPORT_LIMITS.MAX_HEIGHT }).ok, true);
  assert.match(planViewport({ width: VIEWPORT_LIMITS.MIN_WIDTH - 1, height: 800 }).error, /width/);
  assert.match(planViewport({ width: VIEWPORT_LIMITS.MAX_WIDTH + 1, height: 800 }).error, /width/);
  assert.match(planViewport({ width: 390, height: VIEWPORT_LIMITS.MIN_HEIGHT - 1 }).error, /height/);
  assert.match(planViewport({ width: 390, height: 844, scale: 0.5 }).error, /scale/);
  assert.match(planViewport({ width: 390, height: 844, scale: 5 }).error, /scale/);
  assert.match(planViewport({ width: 390 }).error, /both width and height/);
});

test('zoom is 50–300 % and is its own mode', () => {
  assert.deepEqual(planViewport({ zoom: 1.5 }).plan.zoom, 1.5);
  assert.equal(planViewport({ zoom: 0.5 }).ok, true);
  assert.equal(planViewport({ zoom: 3 }).ok, true);
  assert.match(planViewport({ zoom: 0.49 }).error, /zoom/);
  assert.match(planViewport({ zoom: 3.01 }).error, /zoom/);
  assert.match(planViewport({ zoom: '150%' }).error, /zoom/);
});

test('reset stands alone', () => {
  const reset = planViewport({ reset: true });
  assert.equal(reset.ok, true);
  assert.equal(reset.plan.mode, 'reset');
  assert.match(planViewport({ reset: true, device: 'iPhone 15' }).error, /reset cannot be combined/);
  assert.match(planViewport({ reset: true, zoom: 1.5 }).error, /reset cannot be combined/);
  assert.equal(planViewport({ reset: false }).ok, false, 'reset: false asks for nothing');
});

test('sweep takes built-in names, at most six, with no other mode', () => {
  const sweep = planViewport({ sweep: ['iPhone SE', 'iPhone 15', 'iphone se'] });
  assert.equal(sweep.ok, true);
  assert.equal(sweep.plan.mode, 'sweep');
  assert.deepEqual(sweep.plan.devices.map((d) => d.name), ['iPhone SE', 'iPhone 15'], 'duplicates are dropped');

  assert.match(planViewport({ sweep: [] }).error, /list of built-in device names/);
  assert.match(planViewport({ sweep: ['iPhone 15', 'Not A Phone'] }).error, /Not A Phone/);
  assert.match(planViewport({ sweep: [...DEVICE_NAMES, 'iPhone SE'] }).error, /at most 6/);
  assert.match(planViewport({ sweep: ['iPhone 15'], device: 'iPad Air' }).error, /sweep cannot be combined/);
  assert.match(planViewport({ sweep: ['iPhone 15'], zoom: 1.5 }).error, /sweep cannot be combined/);
});

test('a call that asks for nothing is refused with the ways to ask', () => {
  const planned = planViewport({});
  assert.equal(planned.ok, false);
  assert.match(planned.error, /device/);
  assert.match(planned.error, /width \+ height/);
  assert.match(planned.error, /zoom/);
  assert.match(planned.error, /reset/);
  assert.match(planned.error, /sweep/);
});
