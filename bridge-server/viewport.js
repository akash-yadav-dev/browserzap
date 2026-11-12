'use strict';

/**
 * Responsive check (docs/releases/0.9-backlog.md §V): the built-in device list
 * and the validation of `page_viewport` arguments.
 *
 * Pure, so every rule can be unit-tested without Chrome (tests/viewport.test.mjs).
 * The extension applies exactly the metrics this module resolves; it never
 * keeps a device list of its own.
 */

const VIEWPORT_LIMITS = Object.freeze({
  MIN_WIDTH: 200,
  MAX_WIDTH: 3840,
  MIN_HEIGHT: 200,
  MAX_HEIGHT: 4320,
  MIN_SCALE: 1,
  MAX_SCALE: 4,
  MIN_ZOOM: 0.5,
  MAX_ZOOM: 3,
  /** Devices one `sweep` may capture. */
  MAX_SWEEP: 6,
});

// The user agents Chrome DevTools sends for these devices. A responsive site
// picks its layout from the UA as well as the width, so a phone emulation that
// kept the desktop UA would still show the desktop page.
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
  'Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
  'Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

/**
 * The built-in devices, from Chrome DevTools' published device list.
 * `touch` follows `mobile` for phones and tablets; a desktop entry keeps the
 * real user agent and one CSS pixel per screen pixel.
 */
const DEVICES = Object.freeze([
  { name: 'iPhone SE', width: 375, height: 667, scale: 2, mobile: true, touch: true, userAgent: IPHONE_UA, platform: 'iPhone' },
  { name: 'iPhone 15', width: 393, height: 852, scale: 3, mobile: true, touch: true, userAgent: IPHONE_UA, platform: 'iPhone' },
  { name: 'iPhone 15 Pro Max', width: 430, height: 932, scale: 3, mobile: true, touch: true, userAgent: IPHONE_UA, platform: 'iPhone' },
  { name: 'Pixel 8', width: 412, height: 915, scale: 2.625, mobile: true, touch: true, userAgent: ANDROID_UA, platform: 'Linux armv8l' },
  { name: 'Galaxy S23', width: 360, height: 780, scale: 3, mobile: true, touch: true, userAgent: ANDROID_UA, platform: 'Linux armv8l' },
  { name: 'iPad Mini', width: 768, height: 1024, scale: 2, mobile: true, touch: true, userAgent: IPAD_UA, platform: 'iPad' },
  { name: 'iPad Air', width: 820, height: 1180, scale: 2, mobile: true, touch: true, userAgent: IPAD_UA, platform: 'iPad' },
  { name: 'Desktop 1280', width: 1280, height: 800, scale: 1, mobile: false, touch: false, userAgent: null, platform: null },
  { name: 'Desktop 1440', width: 1440, height: 900, scale: 1, mobile: false, touch: false, userAgent: null, platform: null },
  { name: 'Desktop 1920', width: 1920, height: 1080, scale: 1, mobile: false, touch: false, userAgent: null, platform: null },
]);

const DEVICE_NAMES = Object.freeze(DEVICES.map((d) => d.name));

/** An exact device by name, case-insensitive; null when there is none. */
function deviceByName(name) {
  if (typeof name !== 'string') return null;
  const wanted = name.trim().toLowerCase();
  return DEVICES.find((d) => d.name.toLowerCase() === wanted) ?? null;
}

function attributesOf(device) {
  return { ...device };
}

function customDevice(args) {
  const width = args.width;
  const height = args.height;
  const scale = args.scale === undefined ? 1 : args.scale;
  const mobile = args.mobile === true;
  if (!Number.isInteger(width) || width < VIEWPORT_LIMITS.MIN_WIDTH || width > VIEWPORT_LIMITS.MAX_WIDTH) {
    return { error: `width must be an integer between ${VIEWPORT_LIMITS.MIN_WIDTH} and ${VIEWPORT_LIMITS.MAX_WIDTH}.` };
  }
  if (!Number.isInteger(height) || height < VIEWPORT_LIMITS.MIN_HEIGHT || height > VIEWPORT_LIMITS.MAX_HEIGHT) {
    return { error: `height must be an integer between ${VIEWPORT_LIMITS.MIN_HEIGHT} and ${VIEWPORT_LIMITS.MAX_HEIGHT}.` };
  }
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < VIEWPORT_LIMITS.MIN_SCALE || scale > VIEWPORT_LIMITS.MAX_SCALE) {
    return { error: `scale must be a number between ${VIEWPORT_LIMITS.MIN_SCALE} and ${VIEWPORT_LIMITS.MAX_SCALE}.` };
  }
  return {
    device: {
      name: `${width} × ${height}`,
      width,
      height,
      scale,
      mobile,
      touch: mobile,
      userAgent: null,
      platform: null,
    },
  };
}

/**
 * Decide what one `page_viewport` call asks for.
 *
 * @returns {{ok: true, plan: object} | {ok: false, error: string}}
 */
function planViewport(args) {
  const a = args && typeof args === 'object' ? args : {};
  const hasDevice = a.device !== undefined;
  const hasSize = a.width !== undefined || a.height !== undefined || a.scale !== undefined || a.mobile !== undefined;
  const hasZoom = a.zoom !== undefined;
  const hasReset = a.reset === true;
  const hasSweep = a.sweep !== undefined;

  if (hasReset) {
    if (hasDevice || hasSize || hasZoom || hasSweep) {
      return { ok: false, error: 'reset cannot be combined with device, width, height, scale, mobile, zoom or sweep.' };
    }
    return { ok: true, plan: { mode: 'reset', reset: true, device: null, zoom: null, devices: null } };
  }

  if (hasSweep) {
    if (hasDevice || hasSize || hasZoom) {
      return { ok: false, error: 'sweep cannot be combined with device, width, height, scale, mobile or zoom.' };
    }
    if (!Array.isArray(a.sweep) || a.sweep.length === 0) {
      return { ok: false, error: 'sweep needs a list of built-in device names.' };
    }
    if (a.sweep.length > VIEWPORT_LIMITS.MAX_SWEEP) {
      return { ok: false, error: `sweep takes at most ${VIEWPORT_LIMITS.MAX_SWEEP} devices.` };
    }
    const devices = [];
    for (const name of a.sweep) {
      const device = deviceByName(name);
      if (!device) {
        return { ok: false, error: `sweep has no built-in device called ${JSON.stringify(name)}. Use one of: ${DEVICE_NAMES.join(', ')}.` };
      }
      if (!devices.some((d) => d.name === device.name)) devices.push(attributesOf(device));
    }
    return { ok: true, plan: { mode: 'sweep', reset: false, device: null, zoom: null, devices } };
  }

  if (hasZoom && !hasDevice && !hasSize) {
    const zoom = a.zoom;
    if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < VIEWPORT_LIMITS.MIN_ZOOM || zoom > VIEWPORT_LIMITS.MAX_ZOOM) {
      return { ok: false, error: `zoom must be a number between ${VIEWPORT_LIMITS.MIN_ZOOM} and ${VIEWPORT_LIMITS.MAX_ZOOM}.` };
    }
    return { ok: true, plan: { mode: 'zoom', reset: false, device: null, zoom, devices: null } };
  }

  if (hasDevice) {
    if (hasSize || hasZoom) {
      return { ok: false, error: 'device cannot be combined with width, height, scale, mobile or zoom.' };
    }
    const device = deviceByName(a.device);
    if (!device) {
      return { ok: false, error: `No built-in device called ${JSON.stringify(a.device)}. Use one of: ${DEVICE_NAMES.join(', ')}.` };
    }
    return { ok: true, plan: { mode: 'device', reset: false, device: attributesOf(device), zoom: null, devices: null } };
  }

  if (hasSize) {
    if (a.width === undefined || a.height === undefined) {
      return { ok: false, error: 'A custom size needs both width and height.' };
    }
    if (hasZoom) return { ok: false, error: 'width/height cannot be combined with zoom; call again for the zoom.' };
    const custom = customDevice(a);
    if (custom.error) return { ok: false, error: custom.error };
    return { ok: true, plan: { mode: 'custom', reset: false, device: custom.device, zoom: null, devices: null } };
  }

  return {
    ok: false,
    error: 'page_viewport needs one of: device (a built-in name), width + height (a custom size), zoom, reset: true, or sweep.',
  };
}

module.exports = { DEVICES, DEVICE_NAMES, VIEWPORT_LIMITS, deviceByName, planViewport };
