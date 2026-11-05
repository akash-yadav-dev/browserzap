/**
 * Device emulation and per-tab zoom (0.9, docs/releases/0.9-backlog.md §V).
 *
 * Uses the debugger BrowserZap already holds: Chrome's own
 * Emulation.setDeviceMetricsOverride / setTouchEmulationEnabled /
 * setUserAgentOverride. Zoom uses chrome.tabs.setZoom with per-tab scope, so it
 * never changes another tab's zoom or the profile's default.
 *
 * One viewport state per tab. Records live in memory only and are dropped when
 * Chrome detaches the debugger (which clears the overrides itself), so the side
 * panel never says "Viewing as…" about a tab that is back to its real window.
 */

export interface ViewportDevice {
  name: string;
  width: number;
  height: number;
  scale: number;
  mobile: boolean;
  touch: boolean;
  userAgent: string | null;
  platform: string | null;
}

export interface ViewportRecord {
  tabId: number;
  /** What the side panel shows: a device name, or "125 % zoom". */
  label: string;
  device: ViewportDevice | null;
  zoom: number | null;
  /** The debugger is held open while an emulation is on, so it cannot idle away underneath it. */
  held: boolean;
}

const records = new Map<number, ViewportRecord>();

function command<T = unknown>(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(result as T);
    });
  });
}

async function setZoom(tabId: number, zoom: number): Promise<void> {
  await chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-tab' });
  await chrome.tabs.setZoom(tabId, zoom);
}

/** Apply a device: CSS size, pixel ratio, mobile/touch input and its user agent. */
export async function applyEmulation(tabId: number, device: ViewportDevice): Promise<ViewportRecord> {
  const landscape = device.width > device.height;
  await command(tabId, 'Emulation.setDeviceMetricsOverride', {
    width: device.width,
    height: device.height,
    deviceScaleFactor: device.scale,
    mobile: device.mobile,
    screenWidth: device.width,
    screenHeight: device.height,
    screenOrientation: landscape ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  });
  await command(tabId, 'Emulation.setTouchEmulationEnabled', {
    enabled: device.touch,
    maxTouchPoints: device.touch ? 5 : 1,
  });
  await command(tabId, 'Emulation.setUserAgentOverride', device.userAgent
    ? { userAgent: device.userAgent, platform: device.platform ?? '' }
    : { userAgent: '' });
  // One state per tab: a zoom left over from an earlier call would make the
  // device claim untrue, so a device always means 100 %.
  await setZoom(tabId, 1).catch(() => {});
  const record: ViewportRecord = { tabId, label: device.name, device, zoom: null, held: records.get(tabId)?.held ?? false };
  records.set(tabId, record);
  return record;
}

/**
 * Per-tab browser zoom (0.5–3). A device emulation from an earlier call is
 * cleared first: the two are different views of the same tab, and the label in
 * the side panel must name the one that is actually on.
 */
export async function applyZoom(tabId: number, zoom: number): Promise<ViewportRecord> {
  if (records.get(tabId)?.device) {
    await command(tabId, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
    await command(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
    await command(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
  }
  await setZoom(tabId, zoom);
  const percent = Math.round(zoom * 100);
  records.set(tabId, { tabId, label: `${percent} % zoom`, device: null, zoom, held: false });
  return records.get(tabId)!;
}

/**
 * Back to the real window: device metrics, touch, user agent and zoom.
 *
 * With `force` (the agent's own `reset`, the side panel's Reset, a sweep) it
 * clears everything even when no record is left, e.g. after a service worker
 * restart. Lifecycle clean-up calls it without `force`, so a person's own zoom
 * on a tab BrowserZap never touched is left alone.
 */
export async function resetViewport(tabId: number, force = false): Promise<{ wasActive: boolean; held: boolean }> {
  const record = records.get(tabId);
  if (!record && !force) return { wasActive: false, held: false };
  records.delete(tabId);
  await command(tabId, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
  await command(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
  await command(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
  await setZoom(tabId, 1).catch(() => {});
  return { wasActive: Boolean(record), held: record?.held === true };
}

/**
 * Chrome resets a per-tab zoom on every navigation, while a device emulation
 * survives it. The agent asked for one view of the tab, so the zoom is set
 * again on the new page; the side panel's label stays true.
 */
export async function reapplyZoom(tabId: number): Promise<void> {
  const zoom = records.get(tabId)?.zoom;
  if (typeof zoom !== 'number') return;
  const current = await chrome.tabs.getZoom(tabId);
  if (Math.abs(current - zoom) > 0.001) await chrome.tabs.setZoom(tabId, zoom);
}

/** Mark a record as holding the debugger, so callers can release it exactly once. */
export function markHeld(tabId: number): void {
  const record = records.get(tabId);
  if (record) record.held = true;
}

export function viewportFor(tabId: number): ViewportRecord | null {
  return records.get(tabId) ?? null;
}

/** Every tab that currently shows an emulated viewport or a zoom, for the side panel. */
export function viewportList(): Array<{ tabId: number; label: string }> {
  return [...records.values()].map((record) => ({ tabId: record.tabId, label: record.label }));
}

/**
 * The debugger went away: Chrome cleared its emulation overrides with it, so a
 * device record must go. A zoom is set through chrome.tabs and survives a
 * detach: its record stays (and the panel keeps saying so), without a hold.
 */
export function emulationDetached(tabId: number): void {
  const record = records.get(tabId);
  if (!record) return;
  if (record.zoom !== null) {
    records.set(tabId, { ...record, held: false });
    return;
  }
  records.delete(tabId);
}

/** The tab itself is gone: nothing to show or clear any more. */
export function emulationForgotten(tabId: number): void {
  records.delete(tabId);
}
