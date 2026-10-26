'use strict';
/**
 * The BrowserZap extension's stable identity.
 *
 * The public half of an RSA key pair is embedded as `key` in
 * src/manifest.json, so an unpacked build and a store build share one
 * extension id. The private half lives outside the repository at
 * %USERPROFILE%\.browserzap-extension\key.pem and is never committed.
 *
 * Everything that has to name the extension — the native messaging host
 * manifest's allowed_origins, `browserzap doctor`, the tests — reads the id
 * from here. `extensionIdFromKey` derives it again from the manifest key, so a
 * changed key fails `doctor` and the tests instead of silently breaking native
 * messaging.
 *
 * Derived from the manifest key in src/manifest.json. Chrome computes:
 *   id = SHA-256(SPKI DER public key), first 16 bytes, each hex nibble 0-f → a-p
 */

const crypto = require('crypto');

/** chrome-extension://gienkaoaimdjmcjdejjanmbkpfakmkno/ */
const EXTENSION_ID = 'gienkaoaimdjmcjdejjanmbkpfakmkno';

/** Name Chrome uses for the native messaging host; also the registry key's leaf. */
const HOST_NAME = 'com.browserzap.bridge';

function extensionOrigin(id = EXTENSION_ID) {
  return `chrome-extension://${id}/`;
}

/**
 * Chrome's extension id for a manifest `key` value (base64 SPKI DER).
 * Returns null when the key is missing or is not a valid public key.
 */
function extensionIdFromKey(key) {
  if (typeof key !== 'string' || !key) return null;
  let der;
  try {
    der = Buffer.from(key, 'base64');
    crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
  const digest = crypto.createHash('sha256').update(der).digest().subarray(0, 16);
  return [...digest]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .split('')
    .map((nibble) => String.fromCharCode(97 + parseInt(nibble, 16)))
    .join('');
}

module.exports = { EXTENSION_ID, HOST_NAME, extensionOrigin, extensionIdFromKey };
