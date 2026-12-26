/**
 * Bypass Mode (human-only, browser-session scoped): lets the person temporarily
 * allow agents to run non-payment confirmation prompts (submit, delete, upload,
 * confirm dialogs) without asking.
 *
 * Guardrails that never change (D-0.10-1):
 * - Stored in chrome.storage.session only: automatically resets to OFF when Chrome closes.
 * - Toggleable only from extension pages (Settings / Side Panel); no MCP tool, bridge
 *   message or web page script can enable or extend it.
 * - Block always wins: a category set to Block in Settings → Permissions is still blocked.
 * - Payments always ask (or stay blocked) — never bypassed.
 * - Passwords, one-time codes and card numbers are never typed by the agent — never bypassed.
 * - The human Stop kill-switch, Chrome's Cancel button, tab isolation, allowedOrigins,
 *   CAPTCHA/MFA handoff and local secret-file upload guards remain active.
 *
 * Pure, so the service worker, UI and unit tests share it.
 */

import { type PermissionCategory, type PermissionChoice, type Permissions, permissionFor } from './rules';

export interface BypassState {
  enabled: boolean;
  /** Epoch ms when Bypass Mode expires automatically, or null for "until Chrome closes". */
  expiresAt: number | null;
  enabledAt: number | null;
}

/** chrome.storage.session key (resets automatically on browser close). */
export const BYPASS_KEY = 'bz_bypass_mode';

export const DEFAULT_BYPASS: BypassState = {
  enabled: false,
  expiresAt: null,
  enabledAt: null,
};

/** Maximum finite timer duration (24 hours). Null means "until Chrome closes". */
export const MAX_BYPASS_DURATION_MS = 24 * 60 * 60_000;

export function normalizeBypass(raw: unknown): BypassState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_BYPASS };
  const s = raw as Record<string, unknown>;
  if (s.enabled !== true) return { ...DEFAULT_BYPASS };
  const expiresAt = typeof s.expiresAt === 'number' && Number.isFinite(s.expiresAt) && s.expiresAt > 0
    ? Math.round(s.expiresAt)
    : null;
  const enabledAt = typeof s.enabledAt === 'number' && Number.isFinite(s.enabledAt) && s.enabledAt > 0
    ? Math.round(s.enabledAt)
    : null;
  return {
    enabled: true,
    expiresAt,
    enabledAt,
  };
}

export function isBypassActive(state: BypassState, now = Date.now()): boolean {
  if (!state.enabled) return false;
  return state.expiresAt === null || state.expiresAt > now;
}

/** Whether active Bypass Mode can auto-approve this permission category (never payments). */
export function bypassAllowsCategory(state: BypassState, category: PermissionCategory, now = Date.now()): boolean {
  if (!isBypassActive(state, now)) return false;
  return category !== 'payment';
}

export type EffectiveDecision =
  | { choice: 'block' }
  | { choice: 'allow'; by: 'setting' | 'bypass' }
  | { choice: 'ask' };

/**
 * Combined permission verdict for one action:
 * 1. Block always wins (even over Bypass Mode and site allowances).
 * 2. Payments always ask (never allowed by settings or Bypass Mode).
 * 3. If Settings already allows the action (global or per-site), attribute to 'setting'.
 * 4. Otherwise active Bypass Mode allows upload / submit / delete without asking ('bypass').
 * 5. Otherwise ask the person.
 */
export function resolvePermissionDecision(
  permissions: Permissions,
  bypass: BypassState,
  category: PermissionCategory,
  origin: string,
  now = Date.now(),
): EffectiveDecision {
  const choice: PermissionChoice = permissionFor(permissions, category, origin);
  if (choice === 'block') return { choice: 'block' };
  if (choice === 'allow') return { choice: 'allow', by: 'setting' };
  if (bypassAllowsCategory(bypass, category, now)) return { choice: 'allow', by: 'bypass' };
  return { choice: 'ask' };
}
