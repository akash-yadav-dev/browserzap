/**
 * Service-worker state for Bypass Mode: kept in chrome.storage.session so it
 * survives a service-worker restart but automatically resets when Chrome closes.
 * Writes come only from extension pages (Settings / Side Panel) via runtime-messages.ts.
 */

import {
  BYPASS_KEY,
  DEFAULT_BYPASS,
  MAX_BYPASS_DURATION_MS,
  type BypassState,
  isBypassActive,
  normalizeBypass,
} from '../permissions/bypass';

export const BYPASS_EXPIRY_ALARM = 'bz-bypass-expiry';

let cached: BypassState = { ...DEFAULT_BYPASS };
let loaded: Promise<void> | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let onChangeCallback: (() => void) | null = null;

export function onBypassChanged(cb: () => void): void {
  onChangeCallback = cb;
}

/** Called from service-worker.ts onAlarm when a timed Bypass Mode expires after MV3 worker suspension. */
export async function handleBypassAlarm(): Promise<void> {
  await load();
  await clearExpired();
}

function scheduleExpiry(state: BypassState): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
  if (!state.enabled || state.expiresAt === null) {
    chrome.alarms?.clear(BYPASS_EXPIRY_ALARM).catch(() => {});
    return;
  }
  const delay = state.expiresAt - Date.now();
  if (delay <= 0) {
    void clearExpired();
    return;
  }
  // Use chrome.alarms so expiry still fires cleanly if Chrome suspends an idle MV3 service worker.
  chrome.alarms?.create(BYPASS_EXPIRY_ALARM, { when: state.expiresAt });
  // Keep an in-process timer as well for sub-minute accuracy while the worker stays awake.
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    void clearExpired();
  }, Math.min(delay, MAX_BYPASS_DURATION_MS));
}

async function clearExpired(): Promise<void> {
  if (!cached.enabled || isBypassActive(cached)) return;
  cached = { ...DEFAULT_BYPASS };
  await chrome.storage?.session?.set({ [BYPASS_KEY]: cached }).catch(() => {});
  onChangeCallback?.();
}

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const stored = await chrome.storage?.session?.get(BYPASS_KEY);
      const next = normalizeBypass(stored?.[BYPASS_KEY]);
      cached = isBypassActive(next) ? next : { ...DEFAULT_BYPASS };
      scheduleExpiry(cached);
    } catch {
      cached = { ...DEFAULT_BYPASS };
    }
  })();
  return loaded;
}

void load();

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'session' || !changes[BYPASS_KEY]) return;
  const next = normalizeBypass(changes[BYPASS_KEY].newValue);
  cached = isBypassActive(next) ? next : { ...DEFAULT_BYPASS };
  scheduleExpiry(cached);
  onChangeCallback?.();
});

export async function currentBypass(): Promise<BypassState> {
  await load();
  if (cached.enabled && !isBypassActive(cached)) {
    await clearExpired();
  }
  return cached;
}

/** Synchronous snapshot for state broadcasts, badges and indicators. */
export function cachedBypass(): BypassState {
  if (cached.enabled && !isBypassActive(cached)) return { ...DEFAULT_BYPASS };
  return cached;
}

export async function setBypassMode(input: {
  enabled: boolean;
  includePayments?: boolean;
  includeSensitive?: boolean;
  durationMs?: number | null;
}): Promise<BypassState> {
  await load();
  if (!input.enabled) {
    cached = { ...DEFAULT_BYPASS };
  } else {
    const now = Date.now();
    const rawDuration = input.durationMs;
    const durationMs = typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.min(Math.round(rawDuration), MAX_BYPASS_DURATION_MS)
      : null;
    cached = normalizeBypass({
      enabled: true,
      includePayments: input.includePayments === true,
      includeSensitive: input.includeSensitive === true,
      enabledAt: now,
      expiresAt: durationMs !== null ? now + durationMs : null,
    });
  }
  scheduleExpiry(cached);
  await chrome.storage?.session?.set({ [BYPASS_KEY]: cached }).catch(() => {});
  return cached;
}
