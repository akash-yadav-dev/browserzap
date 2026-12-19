/**
 * Which top-level keys of the extension state the side panel still has to be sent (A16): the ones that changed since
 * the last broadcast. A key is compared by its JSON text, except where `fingerprints` names a cheaper test, because
 * two slices are expensive to write out on every broadcast:
 *
 * - `actionLog` (up to 200 entries) is only ever appended to or trimmed from the front, and an entry's `status`
 *   goes from pending to success or error in place, so its fingerprint is each entry's time and status in order.
 * - `comments` holds a base64 screenshot and attachments per comment (megabytes). Comment mode replaces its state
 *   object on every change and never edits one in place (tests/contract.test.mjs checks that), so the object itself
 *   is the fingerprint.
 *
 * A fingerprint must change whenever the slice changes in any way the panel shows; when in doubt a key has none and
 * is compared as JSON, as before.
 */

import type { ActionLogEntry, ExtensionState } from '../types/protocol';

export type Fingerprints = { [K in keyof ExtensionState]?: (value: ExtensionState[K]) => unknown };

/** Each entry's time and status, in order: an append, a trim and a status change all differ. */
export function logFingerprint(log: readonly ActionLogEntry[] | undefined): string {
  if (!log) return '';
  let out = String(log.length);
  for (const entry of log) out += `|${entry.timestamp}:${entry.status}`;
  return out;
}

export const STATE_FINGERPRINTS: Fingerprints = {
  actionLog: logFingerprint,
  comments: (comments) => comments,
};

export function createStateDelta(fingerprints: Fingerprints = STATE_FINGERPRINTS) {
  const sentJson = new Map<string, string>();
  const sentPrint = new Map<string, unknown>();

  return {
    /** The keys that differ from what was last sent, or null when nothing does. Remembers what it returns. */
    delta(state: ExtensionState): Partial<ExtensionState> | null {
      const delta: Record<string, unknown> = {};
      let changed = false;
      for (const [key, value] of Object.entries(state)) {
        const print = (fingerprints as Record<string, ((value: unknown) => unknown) | undefined>)[key];
        if (print) {
          const token = print(value);
          if (sentPrint.has(key) && Object.is(sentPrint.get(key), token)) continue;
          sentPrint.set(key, token);
        } else {
          const json = JSON.stringify(value) ?? 'undefined';
          if (sentJson.get(key) === json) continue;
          sentJson.set(key, json);
        }
        delta[key] = value;
        changed = true;
      }
      return changed ? delta as Partial<ExtensionState> : null;
    },
    /** The panel read the whole state: the next broadcast sends every key again. */
    reset(): void {
      sentJson.clear();
      sentPrint.clear();
    },
  };
}
