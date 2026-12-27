/**
 * Permissions (0.8.5): what an agent may do without asking.
 *
 * Two kinds of action. Preparation is reversible (typing, attaching a file the
 * person named, ordinary clicks) and never asks. A commit is final (submit,
 * send, delete, pay) and asks: Approve once / Deny. The person can change a
 * category to Allow, Ask or Block in Settings → Permissions, or allow one kind
 * of action on one site from the approval card ("Always allow on this site").
 *
 * Three rules keep it safe, and nothing else is configurable:
 * - Block always wins, over a site allowance too.
 * - Payments can never be allowed, only asked or blocked.
 * - Only an extension page (the person) writes these settings; no agent tool can.
 *
 * Pure, so the service worker, the settings page and the unit tests share it
 * (tests/permissions.test.mjs).
 */

import type { Risk } from '../types/engine';

export type PermissionCategory = 'upload' | 'submit' | 'delete' | 'payment';
export type PermissionChoice = 'allow' | 'ask' | 'block';

export interface SiteAllowance {
  origin: string;
  category: PermissionCategory;
  addedAt: number;
}

export interface Permissions {
  categories: Record<PermissionCategory, PermissionChoice>;
  sites: SiteAllowance[];
}

/** chrome.storage.local key. */
export const PERMISSIONS_KEY = 'bz_permissions';

export const CATEGORIES: PermissionCategory[] = ['upload', 'submit', 'delete', 'payment'];

export const CATEGORY_INFO: Record<PermissionCategory, { label: string; examples: string; kind: 'preparation' | 'commit'; choices: PermissionChoice[] }> = {
  upload: { label: 'Attach files', examples: 'Uploading a file you named to a form or an editor', kind: 'preparation', choices: ['allow', 'ask', 'block'] },
  submit: { label: 'Submit and send', examples: 'Submit, Send, Post, Publish, Save changes', kind: 'commit', choices: ['allow', 'ask', 'block'] },
  delete: { label: 'Delete', examples: 'Delete, Remove, Archive, Cancel subscription', kind: 'commit', choices: ['allow', 'ask', 'block'] },
  payment: { label: 'Payments', examples: 'Pay, Buy, Place order, Subscribe', kind: 'commit', choices: ['ask', 'block'] },
};

export const DEFAULT_PERMISSIONS: Permissions = {
  categories: { upload: 'allow', submit: 'ask', delete: 'ask', payment: 'ask' },
  sites: [],
};

const MAX_SITES = 200;

function isCategory(value: unknown): value is PermissionCategory {
  return typeof value === 'string' && (CATEGORIES as string[]).includes(value);
}

function isChoice(value: unknown): value is PermissionChoice {
  return value === 'allow' || value === 'ask' || value === 'block';
}

/** Whatever is stored, a valid object comes out: unknown keys dropped, payments never allowed. */
export function normalizePermissions(raw: unknown): Permissions {
  const source = (raw && typeof raw === 'object' ? raw : {}) as { categories?: Record<string, unknown>; sites?: unknown };
  const categories = { ...DEFAULT_PERMISSIONS.categories };
  for (const category of CATEGORIES) {
    const choice = source.categories?.[category];
    if (isChoice(choice) && CATEGORY_INFO[category].choices.includes(choice)) categories[category] = choice;
  }
  const sites: SiteAllowance[] = [];
  if (Array.isArray(source.sites)) {
    for (const entry of source.sites as Array<Record<string, unknown>>) {
      if (!entry || typeof entry.origin !== 'string' || !/^https?:\/\/[^/]+$/.test(entry.origin)) continue;
      if (!isCategory(entry.category) || entry.category === 'payment') continue;
      if (sites.some((s) => s.origin === entry.origin && s.category === entry.category)) continue;
      sites.push({ origin: entry.origin, category: entry.category, addedAt: Number(entry.addedAt) || 0 });
      if (sites.length >= MAX_SITES) break;
    }
  }
  return { categories, sites };
}

/** The category of an action that would otherwise need an approval. */
export function categoryOf(risk: Risk, explicit?: PermissionCategory): PermissionCategory {
  if (explicit) return explicit;
  if (risk === 'financial') return 'payment';
  if (risk === 'destructive') return 'delete';
  return 'submit';
}

/**
 * "Remove payment method" is judged as a payment, and it deletes too: a Block on deleting must stop it as well.
 * `label` is what the person would be asked about (the control's role and name, or the dialog's words).
 */
export function blockedAsDelete(permissions: Permissions, category: PermissionCategory, label: string, deletes: RegExp): boolean {
  return category === 'payment' && permissions.categories.delete === 'block' && deletes.test(label);
}

/** Allow, ask or block this category on this site. Block wins; payments are never allowed. */
export function permissionFor(permissions: Permissions, category: PermissionCategory, origin: string): PermissionChoice {
  const choice = permissions.categories[category];
  if (choice === 'block') return 'block';
  if (category === 'payment') return 'ask';
  if (choice === 'allow') return 'allow';
  return permissions.sites.some((s) => s.origin === origin && s.category === category) ? 'allow' : 'ask';
}

/** Whether "Always allow on this site" may be offered for this category. */
export function canAllowOnSite(category: PermissionCategory): boolean {
  return category !== 'payment';
}

export function withSiteAllowed(permissions: Permissions, origin: string, category: PermissionCategory, now = Date.now()): Permissions {
  if (!canAllowOnSite(category)) return permissions;
  if (permissions.sites.some((s) => s.origin === origin && s.category === category)) return permissions;
  return normalizePermissions({ ...permissions, sites: [...permissions.sites, { origin, category, addedAt: now }] });
}

export function withoutSite(permissions: Permissions, origin: string, category: PermissionCategory): Permissions {
  return { ...permissions, sites: permissions.sites.filter((s) => !(s.origin === origin && s.category === category)) };
}

export function withCategory(permissions: Permissions, category: PermissionCategory, choice: PermissionChoice): Permissions {
  return normalizePermissions({ ...permissions, categories: { ...permissions.categories, [category]: choice } });
}

/** Short words for the agent and the activity log. */
export function describeCategory(category: PermissionCategory): string {
  return CATEGORY_INFO[category].label.toLowerCase();
}
