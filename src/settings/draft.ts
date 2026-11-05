/**
 * The Settings page's draft (0.9).
 *
 * Every editable setting on the page — permission categories, site allowances,
 * chat history and the profile name — is held in page state until the person
 * presses Save. This module is pure so the page and the unit tests share the
 * same rules:
 *
 * - `valuesFromStorage` turns whatever is stored into a valid draft.
 * - `isDirty` / `dirtySections` decide whether the save bar and the section
 *   dots show.
 * - `rebaseDraft` lets a change made elsewhere (an approval card's "Always
 *   allow on this site") update the saved baseline while the person's own
 *   unsaved edits are kept.
 */

import { CATEGORIES, DEFAULT_PERMISSIONS, PERMISSIONS_KEY, normalizePermissions } from '../permissions/rules';
import type { Permissions, SiteAllowance } from '../permissions/rules';

export const HISTORY_DAYS_KEY = 'bz_history_days';
export const PROFILE_LABEL_KEY = 'bz_profile_label';

/** The three retention choices the page offers; anything else keeps the default. */
export const HISTORY_DAYS_OPTIONS = [7, 30, 0] as const;
export const DEFAULT_HISTORY_DAYS = 7;
export const DEFAULT_PROFILE_LABEL = '';

export const STORAGE_KEYS = [PERMISSIONS_KEY, HISTORY_DAYS_KEY, PROFILE_LABEL_KEY] as const;

export interface SettingsValues {
  permissions: Permissions;
  historyDays: number;
  profileLabel: string;
}

export type SettingsSection = 'general' | 'permissions';

export const DEFAULT_SETTINGS: SettingsValues = {
  permissions: DEFAULT_PERMISSIONS,
  historyDays: DEFAULT_HISTORY_DAYS,
  profileLabel: DEFAULT_PROFILE_LABEL,
};

export function normalizeHistoryDays(raw: unknown): number {
  const days = Number(raw);
  return (HISTORY_DAYS_OPTIONS as readonly number[]).includes(days) ? days : DEFAULT_HISTORY_DAYS;
}

/** The same cleanup the service worker applies to a profile name. */
export function normalizeProfileLabel(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '';
}

export function valuesFromStorage(stored: Record<string, unknown>): SettingsValues {
  return {
    permissions: normalizePermissions(stored[PERMISSIONS_KEY]),
    historyDays: normalizeHistoryDays(stored[HISTORY_DAYS_KEY]),
    profileLabel: normalizeProfileLabel(stored[PROFILE_LABEL_KEY]),
  };
}

const siteKey = (site: SiteAllowance): string => `${site.origin}|${site.category}`;

/** Sites compare as a set: the order they were stored in is not a setting. */
function sameSites(a: SiteAllowance[], b: SiteAllowance[]): boolean {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(siteKey));
  return b.every((site) => keys.has(siteKey(site)));
}

export function permissionsEqual(a: Permissions, b: Permissions): boolean {
  return CATEGORIES.every((category) => a.categories[category] === b.categories[category]) && sameSites(a.sites, b.sites);
}

export function settingsEqual(a: SettingsValues, b: SettingsValues): boolean {
  return permissionsEqual(a.permissions, b.permissions)
    && a.historyDays === b.historyDays
    && a.profileLabel.trim() === b.profileLabel.trim();
}

export function isDirty(draft: SettingsValues, saved: SettingsValues): boolean {
  return !settingsEqual(draft, saved);
}

export function dirtySections(draft: SettingsValues, saved: SettingsValues): SettingsSection[] {
  const sections: SettingsSection[] = [];
  if (draft.historyDays !== saved.historyDays || draft.profileLabel.trim() !== saved.profileLabel.trim()) sections.push('general');
  if (!permissionsEqual(draft.permissions, saved.permissions)) sections.push('permissions');
  return sections;
}

/**
 * Carry a saved-state update from elsewhere onto the person's draft.
 *
 * A value the person changed locally keeps the draft's value. Everything else
 * takes the new saved value, including a site allowance another surface added
 * while the page was open. A site the person removed stays removed.
 */
export function rebaseDraft(draft: SettingsValues, saved: SettingsValues, nextSaved: SettingsValues): SettingsValues {
  const categories = { ...nextSaved.permissions.categories };
  for (const category of CATEGORIES) {
    if (draft.permissions.categories[category] !== saved.permissions.categories[category]) {
      categories[category] = draft.permissions.categories[category];
    }
  }

  const removed = new Set(
    saved.permissions.sites.filter((site) => !draft.permissions.sites.some((entry) => siteKey(entry) === siteKey(site))).map(siteKey),
  );
  const added = draft.permissions.sites.filter((site) => !saved.permissions.sites.some((entry) => siteKey(entry) === siteKey(site)));
  const sites = nextSaved.permissions.sites.filter((site) => !removed.has(siteKey(site)));
  for (const site of added) {
    if (!sites.some((entry) => siteKey(entry) === siteKey(site))) sites.push(site);
  }

  return {
    permissions: normalizePermissions({ categories, sites }),
    historyDays: draft.historyDays !== saved.historyDays ? draft.historyDays : nextSaved.historyDays,
    profileLabel: draft.profileLabel.trim() !== saved.profileLabel.trim() ? draft.profileLabel : nextSaved.profileLabel,
  };
}
