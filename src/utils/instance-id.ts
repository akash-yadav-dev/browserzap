/**
 * Returns a stable per-install UUID for this extension, generating and
 * persisting one in chrome.storage.local on first access.
 *
 * The bridge uses this to distinguish a reconnect of the same extension
 * (OK — replace the old socket) from a second, different extension trying
 * to claim the same port (conflict — reject with close code 4002).
 */

const STORAGE_KEY = 'bz_instance_id';
/** The key used before 0.3.1 (named after the original project); moved once, so the bridge still recognises this install (audit AU-29). */
const LEGACY_STORAGE_KEY = 'obc_instance_id';

/** Read the install identity alongside the settings needed by the same operation. */
export async function readInstall(keys: string[]) {
  const stored = await chrome.storage.local.get([STORAGE_KEY, LEGACY_STORAGE_KEY, ...keys]);
  return { stored, instanceId: await resolveInstanceId(stored) };
}

async function resolveInstanceId(stored: Record<string, unknown>): Promise<string> {
  const existing = stored[STORAGE_KEY];
  if (typeof existing === 'string' && existing) return existing;
  const legacy = stored[LEGACY_STORAGE_KEY];
  const id = typeof legacy === 'string' && legacy ? legacy : crypto.randomUUID();
  await chrome.storage.local.set({ [STORAGE_KEY]: id });
  if (legacy !== undefined) await chrome.storage.local.remove(LEGACY_STORAGE_KEY);
  return id;
}
