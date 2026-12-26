/**
 * Bypass Mode (human-only, browser-session scoped): lets the person temporarily
 * allow agents to run consequential actions without confirmation prompts.
 *
 * Guardrails that never change:
 * - Stored in chrome.storage.session only: automatically resets to OFF when Chrome closes.
 * - Toggleable only from extension pages (Settings / Side Panel); no MCP tool, bridge
 *   message or web page script can enable or extend it.
 * - The human Stop kill-switch, Chrome's Cancel button, tab isolation, allowedOrigins,
 *   CAPTCHA/MFA handoff and local secret-file upload guards remain active.
 * - Payments and sensitive fields stay protected unless explicitly opted in.
 *
 * Pure, so the service worker, UI and unit tests share it.
 */

import type { PermissionCategory } from './rules';

export interface BypassState {
  enabled: boolean;
  /** Explicit opt-in to also auto-approve payment / financial actions. Off by default. */
  includePayments: boolean;
  /** Explicit opt-in to allow typing into sensitive fields (passwords, OTP, cards). Off by default. */
  includeSensitive: boolean;
  /** Epoch ms when Bypass Mode expires automatically, or null for "until Chrome closes". */
  expiresAt: number | null;
  enabledAt: number | null;
}

/** chrome.storage.session key (resets automatically on browser close). */
export const BYPASS_KEY = 'bz_bypass_mode';

export const DEFAULT_BYPASS: BypassState = {
  enabled: false,
  includePayments: false,
  includeSensitive: false,
  expiresAt: null,
  enabledAt: null,
};

/** Maximum finite timer duration (24 hours). Null means "until Chrome closes". */
export const MAX_BYPASS_DURATION_MS = 24 * 60 * 60_000;

export function normalizeBypass(raw: unknown): BypassState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BYPASS };
  const s = raw as Record<string, unknown>;
  const enabled = s.enabled === true;
  if (!enabled) return { ...DEFAULT_BYPASS };
  const expiresAt = typeof s.expiresAt === 'number' && Number.isFinite(s.expiresAt) && s.expiresAt > 0
    ? Math.round(s.expiresAt)
    : null;
  const enabledAt = typeof s.enabledAt === 'number' && Number.isFinite(s.enabledAt) && s.enabledAt > 0
    ? Math.round(s.enabledAt)
    : null;
  return {
    enabled: true,
    includePayments: s.includePayments === true,
    includeSensitive: s.includeSensitive === true,
    expiresAt,
    enabledAt,
  };
}

export function isBypassActive(state: BypassState, now = Date.now()): boolean {
  if (!state.enabled) return false;
  return state.expiresAt === null || state.expiresAt > now;
}

/** Whether active Bypass Mode auto-approves this permission category. */
export function bypassAllowsCategory(state: BypassState, category: PermissionCategory, now = Date.now()): boolean {
  if (!isBypassActive(state, now)) return false;
  if (category === 'payment') return state.includePayments === true;
  return true;
}

/** Whether active Bypass Mode allows typing into sensitive fields. */
export function bypassAllowsSensitive(state: BypassState, now = Date.now()): boolean {
  return isBypassActive(state, now) && state.includeSensitive === true;
}
