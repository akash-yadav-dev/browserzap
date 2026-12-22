/**
 * Device emulation and per-tab zoom (0.9, docs/releases/0.9-backlog.md §V), and
 * the condition emulation behind `page_emulate` (0.9.1).
 *
 * Uses the debugger BrowserZap already holds: Chrome's own
 * Emulation.setDeviceMetricsOverride / setTouchEmulationEnabled /
 * setUserAgentOverride for a device, and — for `page_emulate` —
 * Network.emulateNetworkConditions, Emulation.setCPUThrottlingRate,
 * setEmulatedMedia, setGeolocationOverride, setTimezoneOverride and
 * setLocaleOverride. Zoom uses chrome.tabs.setZoom with per-tab scope, so it
 * never changes another tab's zoom or the profile's default.
 *
 * One viewport state and one condition state per tab. Records live in memory
 * only and are dropped when Chrome detaches the debugger (which clears the
 * overrides itself), so the side panel never says "Viewing as…" about a tab
 * that is back to its real window.
 *
 * A condition override is never fatal: each field is applied on its own, and one
 * Chrome refuses is reported in `notApplied` with a short reason instead of
 * failing the call. `reset: true` clears exactly what this module set, field by
 * field, and nothing else. Emulation ends with the session, as page_viewport's
 * does (the session clean-up calls resetViewport, which clears the conditions
 * too).
 */

import type { ActionResult } from '../types/protocol';
import type { ActionContext, Params } from './context';
import { pageState } from './context';
import { completed, failed } from './results';
import { withTimeout } from './polling';
import { clip } from './text';
import { cdp, ensureDebuggerAttached, holdDebugger, onSessionCleanup, releaseDebugger } from './debugger';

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
  /** A failed viewport reset is independent of condition-only resets. Zoom survives detach. */
  resetPending?: 'zoom' | 'debugger';
  /** The debugger is held open while an emulation is on, so it cannot idle away underneath it. */
  held: boolean;
}

const records = new Map<number, ViewportRecord>();

/**
 * Tabs whose view BrowserZap changed (a device, a zoom or a page_emulate condition), kept in
 * chrome.storage.session. The records above live in the service worker's memory, which Chrome clears
 * when it suspends an idle worker: a session-end or Stop reset that found no record then cleared
 * nothing, and the person was left with the agent's zoom (and, while the debugger stayed attached, its
 * device size) on their tab. This list survives that; it still never names a tab BrowserZap did not
 * change, so a person's own zoom elsewhere is left alone.
 */
const TOUCHED_KEY = 'bz_emulated_tabs';
let touched: Set<number> | null = null;

async function touchedTabs(): Promise<Set<number>> {
  if (!touched) {
    let ids: unknown = [];
    try {
      const stored = await chrome.storage?.session?.get(TOUCHED_KEY);
      ids = stored?.[TOUCHED_KEY] ?? [];
    } catch { /* no session storage: memory only */ }
    touched ??= new Set(Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id)) : []);
  }
  return touched;
}

async function setTouched(tabId: number, on: boolean): Promise<void> {
  const set = await touchedTabs();
  if (on === set.has(tabId)) return;
  if (on) set.add(tabId);
  else set.delete(tabId);
  try {
    await chrome.storage?.session?.set({ [TOUCHED_KEY]: [...set] });
  } catch { /* memory only */ }
}

function commandOnce<T = unknown>(tabId: number, method: string, params: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(result as T);
    });
  });
}

/**
 * One debugger command. If Chrome dropped the session on its own ("Debugger is not attached", E-12), attach again once
 * and resend. It is debugger.ts's own `cdp`, so there is one recovery: it forgets the stale attachment first
 * (ensureDebuggerAttached alone returns at once for a tab it still lists as attached, so the resend failed the same way
 * and a condition applied after Chrome dropped the session was reported as unsupported; BUG-H3).
 */
function command<T = unknown>(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return cdp<T>(tabId, method, params);
}

async function setZoom(tabId: number, zoom: number): Promise<void> {
  await chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-tab' });
  await chrome.tabs.setZoom(tabId, zoom);
}

/**
 * Is the debugger held for this tab, by either half of this module?
 *
 * A device/zoom record and a condition record each remember whether they hold it,
 * and an emulation outlives the call that set it: a `page_viewport { zoom }` after
 * `page_emulate { cpuRate }` used to write a fresh record with `held: false`, and the
 * hold taken for the condition was then never given back — the tab stayed attached
 * (Chrome's "started debugging" bar, no idle detach) for the rest of the session.
 */
function heldFor(tabId: number): boolean {
  return records.get(tabId)?.held === true || conditions.get(tabId)?.held === true;
}

/** Apply a device: CSS size, pixel ratio, mobile/touch input and its user agent. */
export async function applyEmulation(tabId: number, device: ViewportDevice): Promise<ViewportRecord> {
  // Marked first: a call that fails half-way has still changed the tab.
  await setTouched(tabId, true);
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
  const record: ViewportRecord = { tabId, label: device.name, device, zoom: null, held: heldFor(tabId) };
  records.set(tabId, record);
  return record;
}

/**
 * Per-tab browser zoom (0.5–3). A device emulation from an earlier call is
 * cleared first: the two are different views of the same tab, and the label in
 * the side panel must name the one that is actually on.
 */
export async function applyZoom(tabId: number, zoom: number): Promise<ViewportRecord> {
  await setTouched(tabId, true);
  const previous = records.get(tabId);
  if (previous?.device) {
    await command(tabId, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
    await command(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
    await command(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }).catch(() => {});
  }
  await setZoom(tabId, zoom);
  // A zoom needs no debugger (chrome.tabs), so the hold a device took is given back here, once. But a condition set
  // beside that device shares the hold (page_emulate does not take a second one while a record holds it): it keeps it,
  // or the conditions would lose their session at the next idle detach (BUG-H3). Both cases used to be one
  // `releaseDebugger` in doViewport that ignored the conditions, and the zoom record kept claiming a hold it had given up.
  if (previous?.held) {
    const state = conditions.get(tabId);
    if (state) state.held = true;
    else releaseDebugger(tabId);
  }
  const percent = Math.round(zoom * 100);
  records.set(tabId, { tabId, label: `${percent} % zoom`, device: null, zoom, held: conditions.get(tabId)?.held === true });
  return records.get(tabId)!;
}

/**
 * Back to the real window: device metrics, touch, user agent, zoom and every
 * condition `page_emulate` set.
 *
 * With `force` (the agent's own `reset`, the side panel's Reset, a sweep) it
 * clears everything even when no record is left, e.g. after a service worker
 * restart. Lifecycle clean-up calls it without `force`, so a person's own zoom
 * on a tab BrowserZap never touched is left alone.
 */
export async function resetViewport(tabId: number, force = false): Promise<{ wasActive: boolean; held: boolean; complete: boolean }> {
  const record = records.get(tabId);
  const condition = conditions.get(tabId);
  // No record, but BrowserZap did change this tab before the worker restarted: clear it all the same.
  const changedBefore = !record && !condition && (await touchedTabs()).has(tabId);
  if (!record && !condition && !force && !changedBefore) return { wasActive: false, held: false, complete: true };
  const held = record?.held === true || condition?.held === true;
  records.delete(tabId);
  // The conditions first: they are the ones Chrome still has to be told about. Their commands are sent before the
  // device's (a command is sent when its call is made, and Chrome runs them in that order), but nothing waits for
  // an answer before the next is sent: the clears are independent, each has its own time limit, and a reset used to
  // take the sum of nine answers (a session end waits for it, R2-07). Now it takes the slowest one.
  // Never attaches (attemptClear): a reset at the end of a session must leave the
  // tab let go of, not take it back.
  const wanted = condition ? conditionFields(condition) : 0;
  const [cleared, metrics, touch, userAgent, zoomCleared] = await Promise.all([
    clearConditions(tabId),
    attemptClear(tabId, 'Emulation.clearDeviceMetricsOverride'),
    attemptClear(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }),
    attemptClear(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }),
    setZoom(tabId, 1).then(() => true, () => false),
  ]);
  const failures = [metrics, touch, userAgent].filter((reason) => reason !== null);
  // The "BrowserZap changed this tab" mark goes last, and only when Chrome took every clear: a clear that failed or
  // timed out leaves the mark, so a later reset (after a worker restart too) still knows there is something to undo
  // (SEC-H10). A tab that is already detached answers "not attached", which counts as cleared.
  const complete = zoomCleared && failures.length === 0 && cleared.length === wanted;
  if (complete) await setTouched(tabId, false);
  else {
    // The caller releases the old hold even on failure. Leave a retry affordance
    // without reapplying the old zoom on the next navigation.
    if (condition && conditions.get(tabId) === condition) condition.held = false;
    if (!records.has(tabId) && (record || condition || changedBefore)) {
      records.set(tabId, { tabId, label: 'Reset incomplete', device: null, zoom: null, held: false, resetPending: zoomCleared ? 'debugger' : 'zoom' });
    }
  }
  return { wasActive: Boolean(record ?? condition), held, complete };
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
  // Chrome drops network, CPU, media, geolocation, timezone and locale overrides
  // with the debugger session too: the record would only describe a past state.
  conditions.delete(tabId);
  const record = records.get(tabId);
  if (!record) return;
  if (record.zoom !== null || record.resetPending === 'zoom') {
    records.set(tabId, { ...record, held: false });
    return;
  }
  records.delete(tabId);
}

/** The tab itself is gone: nothing to show or clear any more. */
export function emulationForgotten(tabId: number): void {
  records.delete(tabId);
  conditions.delete(tabId);
  void setTouched(tabId, false);
}

// debugger.ts cannot import this module (this one imports it), so what it must do when a session ends is registered
// here, when the module loads: every importer of this module, the service worker's bundle among them, has it.
onSessionCleanup({ detached: emulationDetached, forgotten: emulationForgotten });

// ─── Condition emulation (page_emulate, 0.9.1) ───────────────────────────────

export interface NetworkEmulation {
  offline: boolean;
  /** Added round-trip latency in milliseconds. */
  latencyMs: number;
  /** Download cap in kilobits per second, or null for "not limited". */
  downloadKbps: number | null;
  uploadKbps: number | null;
}

export interface MediaEmulation {
  mediaType: 'screen' | 'print' | null;
  features: Array<{ name: string; value: string }>;
}

export interface GeolocationEmulation {
  latitude: number;
  longitude: number;
  accuracy: number | null;
}

/**
 * Which Chrome command family actually carried the network emulation. Chrome has
 * three: the long-standing Network.emulateNetworkConditions, the newer
 * Emulation.setNetworkConditions, and rule matching. The one that answered is
 * the one that is cleared later, so reset never guesses.
 */
type NetworkRoute = 'conditions' | 'emulation' | 'rules';

interface NetworkState {
  want: NetworkEmulation;
  route: NetworkRoute;
}

export interface ConditionState {
  tabId: number;
  network: NetworkState | null;
  cpuRate: number | null;
  media: MediaEmulation | null;
  geolocation: GeolocationEmulation | null;
  timezone: string | null;
  locale: string | null;
  /** This module took the debugger hold for the tab, so a reset gives it back. */
  held: boolean;
}

const conditions = new Map<number, ConditionState>();

function conditionFor(tabId: number): ConditionState {
  let state = conditions.get(tabId);
  if (!state) {
    state = { tabId, network: null, cpuRate: null, media: null, geolocation: null, timezone: null, locale: null, held: false };
    conditions.set(tabId, state);
    void setTouched(tabId, true);
  }
  return state;
}

/** Chrome's reason for a refused command, kept short. */
const REASON_MAX = 160;

/** Send one best-effort command: null when Chrome took it, else why it did not. */
async function attempt(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<string | null> {
  try {
    await command(tabId, method, params);
    return null;
  } catch (err) {
    return clip(err instanceof Error ? err.message : String(err), REASON_MAX);
  }
}

/**
 * Send one clearing command, best effort — and never attach to do it.
 *
 * Clearing is the one path that must not re-attach: a reset runs at the end of a
 * session, after Chrome has let the tab go, and `command` answers "Debugger is not
 * attached" by attaching again — which would put Chrome's "started debugging" bar
 * back on a tab nobody is acting on, for an override Chrome has already dropped.
 * Chrome discards every emulation override with the debugger session, so "not
 * attached" is exactly the state a clear wanted, and counts as cleared.
 */
/**
 * How long one clear may take. A clear runs at session end and when a task finishes, and a later call of the session
 * waits for that finish: an unanswered CDP command must not hold it (R2-07). A clear that times out counts as not
 * cleared; the debugger is detached right after at session end, which ends every emulation with it.
 */
const CLEAR_TIMEOUT_MS = 2000;

async function attemptClear(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<string | null> {
  try {
    await withTimeout(commandOnce(tabId, method, params), CLEAR_TIMEOUT_MS, () => new Error(`${method} did not answer in time`));
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Debugger is not attached/i.test(message)) return null;
    return clip(message, REASON_MAX);
  }
}

/** Throughput in CDP's unit: bytes per second, −1 for "no cap". */
function bytesPerSecond(kbps: number | null): number {
  return kbps === null ? -1 : Math.round((kbps * 1000) / 8);
}

const NETWORK_SET: Array<{ route: NetworkRoute; method: string; params: (want: NetworkEmulation) => Record<string, unknown> }> = [
  {
    route: 'conditions',
    method: 'Network.emulateNetworkConditions',
    params: (want) => ({
      offline: want.offline,
      latency: want.latencyMs,
      downloadThroughput: bytesPerSecond(want.downloadKbps),
      uploadThroughput: bytesPerSecond(want.uploadKbps),
    }),
  },
  {
    // Newer Chrome builds carry the same fields on the Emulation domain.
    route: 'emulation',
    method: 'Emulation.setNetworkConditions',
    params: (want) => ({
      offline: want.offline,
      latency: want.latencyMs,
      downloadThroughput: bytesPerSecond(want.downloadKbps),
      uploadThroughput: bytesPerSecond(want.uploadKbps),
    }),
  },
  {
    // The rule form, for a build where emulateNetworkConditions is gone.
    route: 'rules',
    method: 'Network.emulateNetworkConditionsByRule',
    params: (want) => ({
      matchedNetworkConditions: [{
        urlPattern: '*',
        offline: want.offline,
        latency: want.latencyMs,
        downloadThroughput: bytesPerSecond(want.downloadKbps),
        uploadThroughput: bytesPerSecond(want.uploadKbps),
      }],
    }),
  },
];

const NETWORK_CLEAR: Record<NetworkRoute, { method: string; params: Record<string, unknown> }> = {
  conditions: {
    method: 'Network.emulateNetworkConditions',
    params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  },
  emulation: {
    method: 'Emulation.setNetworkConditions',
    params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  },
  rules: { method: 'Network.emulateNetworkConditionsByRule', params: { matchedNetworkConditions: [] } },
};

async function applyNetwork(tabId: number, want: NetworkEmulation): Promise<{ route: NetworkRoute } | { reason: string }> {
  const reasons: string[] = [];
  for (const route of NETWORK_SET) {
    const error = await attempt(tabId, route.method, route.params(want));
    if (error === null) return { route: route.route };
    reasons.push(`${route.method} (${error})`);
  }
  return { reason: clip(`Chrome refused every network command: ${reasons.join('; ')}`, 300) };
}

/** A number inside `min..max`, or null when the caller's value is not one. */
function numberIn(value: unknown, min: number, max: number): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function networkLabel(want: NetworkEmulation): string {
  const parts: string[] = [];
  if (want.offline) parts.push('offline');
  if (want.latencyMs > 0) parts.push(`${want.latencyMs} ms latency`);
  if (want.downloadKbps !== null) parts.push(`${want.downloadKbps} kbps down`);
  if (want.uploadKbps !== null) parts.push(`${want.uploadKbps} kbps up`);
  return parts.join(', ') || 'no network limit';
}

function mediaLabel(media: MediaEmulation): string {
  const parts: string[] = [];
  if (media.mediaType) parts.push(`@media ${media.mediaType}`);
  for (const feature of media.features) parts.push(`${feature.name}: ${feature.value}`);
  return parts.join(', ');
}

/** The short label the side panel shows beside "Viewing as …", e.g. "offline · CPU ×4". */
function conditionLabel(state: ConditionState): string {
  const parts: string[] = [];
  if (state.network) parts.push(state.network.want.offline ? 'offline' : networkLabel(state.network.want));
  if (state.cpuRate !== null && state.cpuRate !== 1) parts.push(`CPU ×${state.cpuRate}`);
  if (state.media) parts.push(mediaLabel(state.media));
  if (state.geolocation) parts.push('location set');
  if (state.timezone) parts.push(`${state.timezone} time`);
  if (state.locale) parts.push(`${state.locale} locale`);
  if (parts.length > 2) return `${parts.slice(0, 2).join(' · ')} · +${parts.length - 2} more`;
  return parts.join(' · ');
}

function stateSummary(state: ConditionState): Record<string, unknown> {
  return {
    network: state.network ? { ...state.network.want } : null,
    cpuRate: state.cpuRate,
    media: state.media ? { mediaType: state.media.mediaType, features: state.media.features } : null,
    geolocation: state.geolocation ? { ...state.geolocation } : null,
    timezone: state.timezone,
    locale: state.locale,
  };
}

/**
 * What the side panel shows. A device name or a zoom already names the view, so
 * the conditions are only written as the label when neither is on; either way the
 * record is marked as holding the debugger, so its Reset lets go of it.
 */
function publishConditions(tabId: number): void {
  const state = conditions.get(tabId);
  const existing = records.get(tabId);
  const label = state ? conditionLabel(state) : '';
  if (existing) {
    if (state?.held) existing.held = true;
    if (!existing.resetPending && !existing.device && existing.zoom === null && label) existing.label = label;
    return;
  }
  if (!label) return;
  records.set(tabId, { tabId, label, device: null, zoom: null, held: state?.held === true });
}

/** How many separate overrides a condition record holds (what clearConditions has to clear). */
function conditionFields(state: ConditionState): number {
  return [state.network, state.cpuRate, state.media, state.geolocation, state.timezone, state.locale].filter((v) => v !== null).length;
}

/**
 * Undo every condition this module set, field by field — nothing else is sent,
 * so a tab whose user agent or zoom the person changed keeps them. Returns the
 * fields Chrome confirmed.
 */
async function clearConditions(tabId: number): Promise<string[]> {
  const state = conditions.get(tabId);
  if (!state) return [];
  // Every clear is sent at once, in this order, and answered on its own (attemptClear never throws): one that
  // Chrome refuses or leaves unanswered for CLEAR_TIMEOUT_MS does not hold up the rest.
  const clears: Array<[Exclude<keyof ConditionState, 'tabId' | 'held'>, Promise<string | null>]> = [];
  if (state.network) {
    const clear = NETWORK_CLEAR[state.network.route];
    clears.push(['network', attemptClear(tabId, clear.method, clear.params)]);
  }
  if (state.cpuRate !== null) clears.push(['cpuRate', attemptClear(tabId, 'Emulation.setCPUThrottlingRate', { rate: 1 })]);
  if (state.media) clears.push(['media', attemptClear(tabId, 'Emulation.setEmulatedMedia', { media: '', features: [] })]);
  if (state.geolocation) clears.push(['geolocation', attemptClear(tabId, 'Emulation.clearGeolocationOverride')]);
  if (state.timezone !== null) clears.push(['timezone', attemptClear(tabId, 'Emulation.setTimezoneOverride', { timezoneId: '' })]);
  if (state.locale !== null) clears.push(['locale', attemptClear(tabId, 'Emulation.setLocaleOverride', { locale: '' })]);
  const answers = await Promise.all(clears.map(([, answer]) => answer));
  const cleared = clears.filter((_, i) => answers[i] === null).map(([field]) => field);
  if (conditions.get(tabId) === state) {
    for (const field of cleared) state[field] = null;
    if (!conditionFields(state)) conditions.delete(tabId);
  }
  return cleared;
}

interface NotApplied {
  field: string;
  reason: string;
}

/**
 * `page_emulate`: the conditions page_viewport does not cover — network, CPU,
 * emulated media, geolocation, timezone, locale — or `reset: true` to clear
 * every one of them.
 *
 * Nothing here is fatal on its own: a field Chrome refuses lands in `notApplied`
 * with a short reason, and the rest still applies. The debugger is held while a
 * condition is on, exactly as page_viewport holds it for a device, so Chrome
 * cannot idle-detach (and drop the overrides) underneath it.
 */
export async function doEmulate(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const tabId = ctx.tabId;

  if (params.reset === true) {
    const before = conditions.get(tabId) ?? null;
    const cleared = await clearConditions(tabId);
    // A partially cleared tab still needs its hold and an accurate label.
    const stillOn = conditions.has(tabId);
    if (stillOn) publishConditions(tabId);
    const record = records.get(tabId);
    // The label and the hold belong to this module only when no device or zoom
    // names the view; a device emulation keeps the hold it took.
    let released = false;
    if (!stillOn && record && !record.resetPending && !record.device && record.zoom === null) {
      records.delete(tabId);
      if (record.held) {
        releaseDebugger(tabId);
        released = true;
      }
    }
    if (!stillOn && before?.held && !released) {
      const rest = records.get(tabId);
      if (!rest) {
        releaseDebugger(tabId);
      } else if (!rest.device) {
        // A zoom needs no debugger: the hold the conditions kept alive goes now, not at the end of the session.
        rest.held = false;
        releaseDebugger(tabId);
      }
    }
    const conditionsInCall = ['offline', 'latencyMs', 'downloadKbps', 'uploadKbps', 'cpuRate', 'mediaType',
      'colorScheme', 'reducedMotion', 'forcedColors', 'contrast', 'geolocation', 'timezone', 'locale']
      .filter((field) => params[field] !== undefined);
    const summary = [
      stillOn ? 'Chrome could not clear all emulated conditions. Retry the reset.' : cleared.length
        ? `Every emulated condition is cleared for this tab: ${cleared.join(', ')}.`
        : before
          ? 'The emulated conditions could not be cleared; Chrome refused every clear command.'
          : 'No emulated condition was set on this tab; nothing to clear.',
      conditionsInCall.length ? ' `reset` clears everything, so the other fields in this call were not applied.' : '',
    ].join('');
    return completed(id, summary, {
      payload: {
        emulation: {
          active: Boolean(conditions.get(tabId)),
          mode: 'reset',
          cleared,
          ignored: conditionsInCall,
          // A device or zoom emulation may still hold the debugger for this tab.
          held: heldFor(tabId),
        },
      },
      evidence: { cleared },
    }, await pageState(tabId));
  }

  try {
    await ensureDebuggerAttached(tabId);
  } catch (err) {
    return failed(id, 'PERMISSION_REQUIRED',
      `Chrome refused BrowserZap's debugger, so nothing could be emulated (${err instanceof Error ? err.message : String(err)}).`, {
        nextAction: 'Ask the user to allow BrowserZap to control this tab, or to hand control back in the side panel.',
      }, await pageState(tabId));
  }

  const applied: string[] = [];
  const notApplied: NotApplied[] = [];
  const notes: string[] = [];

  // ── Network ───────────────────────────────────────────────────────────────
  const networkWanted = params.offline !== undefined || params.latencyMs !== undefined
    || params.downloadKbps !== undefined || params.uploadKbps !== undefined;
  if (networkWanted) {
    const latencyMs = params.latencyMs === undefined ? 0 : numberIn(params.latencyMs, 0, 30_000);
    const downloadKbps = params.downloadKbps === undefined ? null : numberIn(params.downloadKbps, 1, 100_000);
    const uploadKbps = params.uploadKbps === undefined ? null : numberIn(params.uploadKbps, 1, 100_000);
    // Only the field that is out of range is named (SEC-M11): the others in the call were fine, and saying every one
    // of them was invalid sent the agent to fix values that were right.
    const invalid: Array<[string, string]> = [];
    if (params.latencyMs !== undefined && latencyMs === null) invalid.push(['latencyMs', 'latencyMs must be a number from 0 to 30000 ms.']);
    if (params.downloadKbps !== undefined && downloadKbps === null) invalid.push(['downloadKbps', 'downloadKbps must be a number from 1 to 100000.']);
    if (params.uploadKbps !== undefined && uploadKbps === null) invalid.push(['uploadKbps', 'uploadKbps must be a number from 1 to 100000.']);
    for (const [field, reason] of invalid) notApplied.push({ field, reason });
    // The network condition is applied whole or not at all: a half of it ("offline" without the slow download the
    // agent also asked for) would be a different test than the one it described.
    if (invalid.length === 0) {
      // `offline` alone is a full cut-off: offline with nothing else is exactly
      // "no connection", not "slow connection".
      const want: NetworkEmulation = { offline: params.offline === true, latencyMs: latencyMs ?? 0, downloadKbps, uploadKbps };
      const outcome = await applyNetwork(tabId, want);
      if ('route' in outcome) {
        conditionFor(tabId).network = { want, route: outcome.route };
        applied.push('network');
      } else {
        notApplied.push({ field: 'network', reason: outcome.reason });
      }
    }
  }

  // ── CPU ───────────────────────────────────────────────────────────────────
  if (params.cpuRate !== undefined) {
    const rate = numberIn(params.cpuRate, 1, 20);
    if (rate === null) {
      notApplied.push({ field: 'cpuRate', reason: 'cpuRate must be a number from 1 to 20 (1 = no slowdown).' });
    } else {
      const error = await attempt(tabId, 'Emulation.setCPUThrottlingRate', { rate });
      if (error) notApplied.push({ field: 'cpuRate', reason: error });
      else {
        conditionFor(tabId).cpuRate = rate;
        applied.push('cpuRate');
      }
    }
  }

  // ── Emulated media ────────────────────────────────────────────────────────
  {
    const features: Array<{ name: string; value: string }> = [];
    const feature = (field: string, name: string, allowed: readonly string[]): void => {
      if (params[field] === undefined) return;
      const value = oneOf(params[field], allowed);
      if (value === null) {
        notApplied.push({ field, reason: `${field} must be one of ${allowed.join(', ')}.` });
        return;
      }
      features.push({ name, value });
    };
    feature('colorScheme', 'prefers-color-scheme', ['light', 'dark', 'no-preference']);
    feature('reducedMotion', 'prefers-reduced-motion', ['reduce', 'no-preference']);
    feature('forcedColors', 'forced-colors', ['active', 'none']);
    feature('contrast', 'prefers-contrast', ['no-preference', 'more', 'less']);
    let mediaType: 'screen' | 'print' | null = null;
    if (params.mediaType !== undefined) {
      mediaType = oneOf(params.mediaType, ['screen', 'print'] as const);
      if (mediaType === null) notApplied.push({ field: 'mediaType', reason: 'mediaType must be "screen" or "print".' });
    }
    if (features.length || mediaType) {
      // One command for the whole media state: the features and the type belong
      // to the same override, and Chrome would drop the other half if sent apart.
      const error = await attempt(tabId, 'Emulation.setEmulatedMedia', { media: mediaType ?? '', features });
      if (error) {
        notApplied.push({ field: 'media', reason: error });
      } else {
        const media: MediaEmulation = { mediaType, features };
        conditionFor(tabId).media = media;
        applied.push('media');
        notes.push(`Media emulated: ${mediaLabel(media)}.`);
      }
    }
  }

  // ── Geolocation ───────────────────────────────────────────────────────────
  if (params.geolocation !== undefined) {
    const raw = params.geolocation as { latitude?: unknown; longitude?: unknown; accuracy?: unknown } | null;
    const latitude = raw ? numberIn(raw.latitude, -90, 90) : null;
    const longitude = raw ? numberIn(raw.longitude, -180, 180) : null;
    const accuracy = raw?.accuracy === undefined ? null : numberIn(raw.accuracy, 0, 100_000);
    if (latitude === null || longitude === null) {
      notApplied.push({ field: 'geolocation', reason: 'geolocation needs a latitude (−90…90) and a longitude (−180…180).' });
    } else if (raw?.accuracy !== undefined && accuracy === null) {
      notApplied.push({ field: 'geolocation', reason: 'geolocation.accuracy must be a number of metres from 0 to 100000.' });
    } else {
      const error = await attempt(tabId, 'Emulation.setGeolocationOverride', {
        latitude,
        longitude,
        ...(accuracy === null ? {} : { accuracy }),
      });
      if (error) notApplied.push({ field: 'geolocation', reason: error });
      else {
        conditionFor(tabId).geolocation = { latitude, longitude, accuracy };
        applied.push('geolocation');
        // The override only answers navigator.geolocation; it does not grant the
        // permission. Chrome still shows the site's own permission prompt, and
        // BrowserZap does not answer it (that is the person's decision).
        notes.push('The position is overridden, but the site may still ask for location permission: BrowserZap does not grant it — the person has to allow it once.');
      }
    }
  }

  // ── Timezone and locale ───────────────────────────────────────────────────
  if (params.timezone !== undefined) {
    const timezone = typeof params.timezone === 'string' ? params.timezone.trim() : '';
    // 64 is the bound the shipped schema declares for this argument (page_emulate).
    if (!timezone || timezone.length > 64) {
      notApplied.push({ field: 'timezone', reason: 'timezone must be an IANA time zone id such as "Europe/Berlin".' });
    } else {
      const error = await attempt(tabId, 'Emulation.setTimezoneOverride', { timezoneId: timezone });
      if (error) notApplied.push({ field: 'timezone', reason: error });
      else {
        conditionFor(tabId).timezone = timezone;
        applied.push('timezone');
      }
    }
  }
  if (params.locale !== undefined) {
    const locale = typeof params.locale === 'string' ? params.locale.trim() : '';
    if (!locale || locale.length > 35) {
      notApplied.push({ field: 'locale', reason: 'locale must be a language tag such as "de-DE".' });
    } else {
      const error = await attempt(tabId, 'Emulation.setLocaleOverride', { locale });
      if (error) notApplied.push({ field: 'locale', reason: error });
      else {
        conditionFor(tabId).locale = locale;
        applied.push('locale');
      }
    }
  }

  if (!applied.length && !notApplied.length) {
    const state = conditions.get(tabId) ?? null;
    return completed(id,
      state ? `This tab is emulated (${conditionLabel(state)}). Give a condition to change, or reset: true to clear it.`
        : 'No emulated condition was set on this tab. Give a condition (offline, latencyMs, cpuRate, colorScheme, geolocation…) or reset: true.',
      { payload: { emulation: { active: Boolean(state), mode: 'unchanged', applied, notApplied, state: state ? stateSummary(state) : null } } },
      await pageState(tabId));
  }

  if (applied.length) {
    const state = conditionFor(tabId);
    // As page_viewport does for a device: the debugger is held, so Chrome's idle
    // detach cannot drop the overrides while the emulation is meant to be on.
    if (records.get(tabId)?.held !== true && !state.held) {
      holdDebugger(tabId);
      state.held = true;
    }
    publishConditions(tabId);
  }

  const state = conditions.get(tabId) ?? null;
  const parts: string[] = [];
  if (state?.network && applied.includes('network')) parts.push(networkLabel(state.network.want));
  if (state?.cpuRate !== null && state?.cpuRate !== undefined && applied.includes('cpuRate')) parts.push(`CPU ×${state.cpuRate}`);
  if (state?.media && applied.includes('media')) parts.push(mediaLabel(state.media));
  if (state?.geolocation && applied.includes('geolocation')) {
    parts.push(`location ${state.geolocation.latitude.toFixed(4)}, ${state.geolocation.longitude.toFixed(4)}`);
  }
  if (state?.timezone && applied.includes('timezone')) parts.push(`${state.timezone} time`);
  if (state?.locale && applied.includes('locale')) parts.push(`${state.locale} locale`);

  const summary = [
    applied.length ? `Emulated in this tab: ${parts.join('; ')}.` : 'Nothing could be emulated.',
    notApplied.length
      ? `Not applied: ${notApplied.map((entry) => `${entry.field} (${entry.reason})`).join('; ')}.`
      : '',
    notes.join(' '),
  ].filter(Boolean).join(' ');

  // Nothing took effect: say so as a failure, never as a success the agent then builds on.
  if (!applied.length) {
    return failed(id, 'UNSUPPORTED_CONTROL', summary, {
      evidence: { applied, notApplied: notApplied.map((entry) => entry.field) },
      nextAction: 'Chrome refused every condition asked for in this tab; do not retry the same ones. Test them another way or tell the user.',
    }, await pageState(tabId));
  }

  return completed(id, summary, {
    evidence: { applied, notApplied: notApplied.map((entry) => entry.field) },
    payload: {
      emulation: {
        active: applied.length > 0 || Boolean(conditions.get(tabId)),
        mode: 'conditions',
        applied,
        notApplied,
        notes,
        held: heldFor(tabId),
        state: conditions.get(tabId) ? stateSummary(conditionFor(tabId)) : null,
      },
    },
    nextAction: 'Take a screenshot_capture to see the effect, or page_emulate { reset: true } when done. The emulation ends when the session ends or the person takes over.',
  }, await pageState(tabId));
}
