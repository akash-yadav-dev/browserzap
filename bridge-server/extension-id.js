'use strict';
/**
 * The BrowserZap extension's stable identity.
 *
 * The public half of an RSA key pair is embedded as `key` in
 * src/manifest.json, so an unpacked build and a store build share one
 * extension id. The private half lives outside the repository at
 * %USERPROFILE%\.browserzap-extension\key.pem and is never committed.
 *
 * The Chrome Web Store signs its own build and does not accept a manifest
 * `key`, so the store build may get a different id. Fill in
 * STORE_EXTENSION_ID from the developer dashboard after the first upload; the
 * native host then lets both builds in, once `setup --dev` allows the unpacked
 * one (docs/RELEASE.md §3b).
 *
 * Everything that has to name the extension — the native messaging host
 * manifest's allowed_origins, `browserzap doctor`, the tests — reads the id
 * from here. `extensionIdFromKey` derives it again from the manifest key, so a
 * changed key fails `doctor` and the tests instead of silently breaking native
 * messaging.
 *
 * The store build is the only build a user has (D3), so the store id is the
 * only one allowed by default. `browserzap setup --dev` saves
 * `{ "allowDevExtension": true }` in the config dir (next to the pairing
 * secret, user-only permissions) and the unpacked id is allowed on top of it.
 * Chrome starts the native host itself, so an env var in the user's shell can
 * never carry that choice (F2): the file can.
 *
 * Derived from the manifest key in src/manifest.json. Chrome computes:
 *   id = SHA-256(SPKI DER public key), first 16 bytes, each hex nibble 0-f → a-p
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** chrome-extension://gienkaoaimdjmcjdejjanmbkpfakmkno/ */
const EXTENSION_ID = 'gienkaoaimdjmcjdejjanmbkpfakmkno';

/** The Chrome Web Store build's id (assigned on the first upload, 2026-10-29). */
const STORE_EXTENSION_ID = 'bbnmhaonicbmljhbahimpgfafbjoijpe';

/** Every build the native host lets in: the unpacked build first, then the store build. */
const ALLOWED_EXTENSION_IDS = Object.freeze([EXTENSION_ID, STORE_EXTENSION_ID].filter(Boolean));

/** Name Chrome uses for the native messaging host; also the registry key's leaf. */
const HOST_NAME = 'com.browserzap.bridge';

/** Written by `browserzap setup --dev` in the config dir; its absence means store only. */
const DEV_FLAG_FILENAME = 'allow-dev-extension';

function extensionOrigin(id = EXTENSION_ID) {
  return `chrome-extension://${id}/`;
}

/** allowed_origins for the native host manifest, one per allowed build. */
function allowedOrigins(ids = ALLOWED_EXTENSION_IDS) {
  return ids.map((id) => extensionOrigin(id));
}

/**
 * Whether the saved dev flag in `dir` allows the unpacked developer build.
 *
 * Fail closed: a missing, unreadable or malformed file means store only (D4).
 */
function devExtensionAllowed(dir) {
  if (typeof dir !== 'string' || !dir) return false;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, DEV_FLAG_FILENAME), 'utf8'));
    return saved?.allowDevExtension === true;
  } catch {
    return false;
  }
}

/**
 * Save (or clear) the dev flag. `setup` calls this before it writes the host
 * manifest, so the manifest and the host's own check read the same answer.
 */
function setDevExtensionAllowed(dir, allowed) {
  if (typeof dir !== 'string' || !dir) return false;
  const file = path.join(dir, DEV_FLAG_FILENAME);
  if (!allowed) {
    try { fs.rmSync(file, { force: true }); } catch { /* already gone */ }
    return false;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, '{"allowDevExtension":true}\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return true;
}

/**
 * Every extension id the native host may let in: the store id, plus the
 * unpacked id when `setup --dev` saved the flag.
 *
 * `dir` defaults to the config dir, resolved lazily so importing this module
 * never reads the filesystem or triggers the legacy-folder check.
 */
function allowedExtensionIds({ dir } = {}) {
  const configDir = dir === undefined ? require('./secret').configDir() : dir;
  const ids = devExtensionAllowed(configDir) ? [EXTENSION_ID, STORE_EXTENSION_ID] : [STORE_EXTENSION_ID];
  return ids.filter(Boolean);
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

module.exports = {
  EXTENSION_ID,
  STORE_EXTENSION_ID,
  ALLOWED_EXTENSION_IDS,
  HOST_NAME,
  DEV_FLAG_FILENAME,
  extensionOrigin,
  allowedOrigins,
  devExtensionAllowed,
  setDevExtensionAllowed,
  allowedExtensionIds,
  extensionIdFromKey,
};
