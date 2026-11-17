/**
 * Profile aliases (0.9.1, B1): the other names an agent may match for this
 * Chrome profile, beside the name it was given.
 *
 * Settings → "Other names" is one comma-separated field; the service worker
 * stores the list beside `bz_profile_label` and sends it to the bridge (in the
 * hello and in every `profile_update`). The rules are here, once, so the page,
 * the service worker and the unit tests agree: up to 5 names, 32 characters
 * each, trimmed, no duplicates — and a name that differs only in case is the
 * same name.
 */

/** Stored beside the profile name: an array of names. */
export const PROFILE_ALIASES_KEY = 'bz_profile_aliases';
export const MAX_PROFILE_ALIASES = 5;
export const MAX_PROFILE_ALIAS_LENGTH = 32;

/** One name, as typed or as stored: no control characters, one line, the bounds applied. */
function cleanAlias(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PROFILE_ALIAS_LENGTH);
}

/**
 * Anything (a stored array, the field's text, a message from the page) as a
 * valid list. Anything past the fifth name is dropped rather than kept unseen.
 */
export function normalizeAliases(raw: unknown): string[] {
  const list: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const entry of list) {
    const alias = cleanAlias(entry);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
    if (aliases.length >= MAX_PROFILE_ALIASES) break;
  }
  return aliases;
}

/** A stored list as the field's text, so the page shows what will be sent. */
export function aliasText(raw: unknown): string {
  return normalizeAliases(raw).join(', ');
}

/** Two texts mean the same names: order and spacing are not a setting, the names are. */
export function aliasesEqual(a: unknown, b: unknown): boolean {
  const left = normalizeAliases(a);
  const right = normalizeAliases(b);
  return left.length === right.length && left.every((alias, index) => alias === right[index]);
}
