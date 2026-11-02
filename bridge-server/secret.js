/**
 * BrowserZap — per-install bridge secret.
 *
 * The bridge WebSocket is the only network listener in the system. Upstream
 * shipped it bound to 0.0.0.0 with no authentication at all (finding SEC-01 in
 * docs/archive/REPOSITORY_AUDIT.md), which let any local or LAN process drive the
 * user's logged-in browser.
 *
 * BrowserZap closes that by requiring a shared secret on the first frame of every
 * connection. This module owns generation, storage and comparison of that
 * secret.
 *
 * Storage location:
 *   Windows: %LOCALAPPDATA%\BrowserZap\bridge-secret
 *   other:   $XDG_CONFIG_HOME/BrowserZap/bridge-secret  (default ~/.config/BrowserZap)
 *   override: $BROWSERZAP_HOME
 *
 * The secret never leaves the machine and is never logged.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRET_BYTES = 32;
const SECRET_FILENAME = 'bridge-secret';

/** Before 0.3.0 the product was called Browsio and kept its files under this folder name. */
const LEGACY_DIR_NAME = 'Browsio';
let legacyChecked = false;

function configDir() {
  if (process.env.BROWSERZAP_HOME) return process.env.BROWSERZAP_HOME;
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const dir = path.join(base, 'BrowserZap');
  if (!legacyChecked) {
    legacyChecked = true;
    migrateLegacyDir(path.join(base, LEGACY_DIR_NAME), dir);
  }
  return dir;
}

/**
 * One-time move of the pre-rename folder, so an existing install keeps its
 * pairing (the extension already holds this secret), workflows and licence.
 * Never overwrites: if the new folder exists, the old one is left alone.
 */
function migrateLegacyDir(legacy, dir) {
  try {
    if (fs.existsSync(dir) || !fs.existsSync(legacy)) return;
    fs.renameSync(legacy, dir);
  } catch {
    // Folder in use or not movable: start fresh; re-pairing is documented.
  }
}

function secretPath() {
  return path.join(configDir(), SECRET_FILENAME);
}

/**
 * Read the existing secret, or null if none has been created yet.
 * Never creates anything — reading is side-effect free.
 */
function readSecret() {
  try {
    const value = fs.readFileSync(secretPath(), 'utf8').trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Read the secret, creating it on first use.
 *
 * The file is written with mode 0600. On Windows the POSIX mode is largely
 * advisory — the file inherits the user's profile ACL, which is already
 * user-scoped under %LOCALAPPDATA%. Documented in docs/SECURITY.md.
 */
function getOrCreateSecret() {
  const existing = readSecret();
  if (existing) return existing;

  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const secret = crypto.randomBytes(SECRET_BYTES).toString('hex');
  const file = secretPath();

  // 'wx' fails if the file appeared between our read and write, so two racing
  // processes cannot end up with different secrets.
  try {
    fs.writeFileSync(file, secret + '\n', { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') {
      const raced = readSecret();
      if (raced) return raced;
    }
    throw err;
  }

  return secret;
}

/** Constant-time comparison. Length is compared first (crypto requires equal lengths). */
function secretMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  SECRET_BYTES,
  configDir,
  secretPath,
  readSecret,
  getOrCreateSecret,
  secretMatches,
};
