/**
 * Chrome native messaging: the one-time setup channel that replaces the
 * pasted pairing token.
 *
 * The extension asks the `com.browserzap.bridge` helper for the bridge's port
 * and token. Chrome starts the helper as a separate OS process, so the token
 * is handed over by the browser itself — no copy-paste, and no window in which
 * an unauthenticated client may claim the bridge. The helper is only a
 * key-holder and starter: all page actions still go over the authenticated
 * loopback WebSocket (docs/ADR/ADR-010-native-messaging-host.md).
 *
 * If the helper is not registered, the call rejects immediately and the caller
 * falls back to the existing polling + ADR-009 auto-pair path. Nothing here
 * touches the network: sendNativeMessage is an extension API, not fetch/XHR.
 */

export const NATIVE_HOST_NAME = 'com.browserzap.bridge';

/** Native host → Chrome messages are capped at 1 MiB; ours is a few hundred bytes. */
const NATIVE_TIMEOUT_MS = 15_000;

export interface NativeHello {
  port: number;
  token: string;
  protocolVersion: number;
}

/**
 * Ask the native host for credentials. Resolves null when native messaging is
 * unavailable (host not registered, Chrome not running it, a malformed reply)
 * or when the helper does not answer within a bounded time.
 *
 * The token is returned to the caller for storage; it is never logged here.
 */
let lastError: string | null = null;

/** The helper's last error reply ("bridge_foreign", "bridge_unavailable"), or null after a good hello. */
export function lastNativeError(): string | null {
  return lastError;
}

export function requestNativeHello(): Promise<NativeHello | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendNativeMessage) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: NativeHello | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), NATIVE_TIMEOUT_MS);

    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: 'hello' }, (response: unknown) => {
        // lastError is how Chrome reports "host not found"; reading it also
        // marks it as handled, so it cannot surface as an unchecked error.
        if (chrome.runtime.lastError || !response || typeof response !== 'object') {
          finish(null);
          return;
        }
        const reply = response as Record<string, unknown>;
        if (reply.type === 'error' && typeof reply.error === 'string') {
          lastError = reply.error.slice(0, 40);
          finish(null);
          return;
        }
        if (typeof reply.token !== 'string' || reply.token.length === 0) {
          finish(null);
          return;
        }
        lastError = null;
        finish({
          token: reply.token,
          port: Number(reply.port) || 0,
          protocolVersion: Number(reply.protocolVersion) || 0,
        });
      });
    } catch {
      finish(null);
    }
  });
}
