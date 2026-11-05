/**
 * The person's permission settings in the service worker: read once, kept in
 * memory, refreshed whenever the settings page changes them. Writes come only
 * from extension pages (the settings page, the side panel, a trusted click on
 * the page's approval card); the bridge has no message that reaches this file.
 */

import {
  DEFAULT_PERMISSIONS,
  PERMISSIONS_KEY,
  type PermissionCategory,
  type Permissions,
  normalizePermissions,
  withSiteAllowed,
} from '../permissions/rules';

let cached: Permissions = DEFAULT_PERMISSIONS;
let loaded: Promise<void> | null = null;

function load(): Promise<void> {
  loaded ??= chrome.storage.local.get(PERMISSIONS_KEY)
    .then((stored) => { cached = normalizePermissions(stored[PERMISSIONS_KEY]); })
    .catch(() => { cached = DEFAULT_PERMISSIONS; });
  return loaded;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[PERMISSIONS_KEY]) cached = normalizePermissions(changes[PERMISSIONS_KEY].newValue);
});

export async function currentPermissions(): Promise<Permissions> {
  await load();
  return cached;
}

/** "Always allow on this site" from an approval the person just granted. */
export async function allowOnSite(origin: string, category: PermissionCategory): Promise<void> {
  await load();
  cached = withSiteAllowed(cached, origin, category);
  await chrome.storage.local.set({ [PERMISSIONS_KEY]: cached }).catch(() => {});
}
