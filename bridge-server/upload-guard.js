'use strict';

/**
 * What file_upload must never send, and whether a file is inside a folder. Pure path rules (no file is read), kept apart
 * from the MCP server so they can be tested (SEC-H3).
 */

const fs = require('fs');
const path = require('path');

/** Lower case, forward slashes, no trailing slash: one spelling to compare paths in. */
function normalise(p) {
  return String(p).toLowerCase().replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/::\$data$/, '').replace(/\/+$/, '');
}

/** The config directory as the file system really has it (a symlinked BROWSERZAP_HOME still matches a realpath'd file). */
function realConfigDir(dir) {
  try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); }
}

/**
 * The path as the file system spells it (Windows 8.3 short names expanded): the nearest existing folder is resolved and
 * the rest of the name is kept, so a path that does not exist yet is judged the same way.
 */
function realFile(file) {
  let rest = '';
  let dir = String(file);
  for (let i = 0; i < 64; i++) {
    try { return rest ? path.join(fs.realpathSync.native(dir), rest) : fs.realpathSync.native(dir); } catch { /* go up one */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    rest = rest ? path.join(path.basename(dir), rest) : path.basename(dir);
    dir = parent;
  }
  return String(file);
}

/**
 * Is `file` inside `dir` by identity (device and inode of an ancestor), whatever the spelling? Catches what a text compare
 * cannot: a Windows admin share (\\localhost\C$\...), a junction, a hard-to-guess alias of the same folder.
 */
function sameFolderAs(file, dir) {
  let want;
  try { want = fs.statSync(dir, { bigint: true }); } catch { return false; }
  if (!want.ino) return false;
  let at = String(file);
  for (let i = 0; i < 64; i++) {
    try {
      const got = fs.statSync(at, { bigint: true });
      if (got.ino === want.ino && got.dev === want.dev) return true;
    } catch { /* not there: look at its folder */ }
    const parent = path.dirname(at);
    if (parent === at) return false;
    at = parent;
  }
  return false;
}

/**
 * What a file looks like when it must never leave the machine through file_upload, or null. `file` is a real path.
 * @param {string} file
 * @param {string} configDir BrowserZap's own data folder
 */
function secretLooking(file, configDir) {
  const lower = normalise(realFile(file));
  const name = path.posix.basename(lower);
  const config = normalise(realConfigDir(configDir));
  if (lower === config || lower.startsWith(`${config}/`) || sameFolderAs(file, configDir)) return 'BrowserZap\'s own data (pairing secret, workflows)';
  if (/\/\.(ssh|gnupg|aws|azure|kube|docker|password-store|claude|codex|gemini|cursor|codeium|commandcode|browserzap-(extension|licensing)|config\/(gcloud|gh|opencode))\//.test(lower)) return 'a credentials folder';
  if (/\/(\.cargo\/credentials(\.toml)?|\.composer\/auth\.json|\.m2\/settings\.xml)$/.test(lower)) return 'a key or credentials file';
  if (/\/(library\/keychains|appdata\/(roaming|local)\/microsoft\/(credentials|protect|vault)|\.local\/share\/keyrings)\//.test(lower)) return 'a credentials store (keychain or vault)';
  if (isBrowserProfile(lower)) return 'a browser profile (cookies, saved passwords)';
  if (/^(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|known_hosts|authorized_keys|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.bzkey|\.git-credentials|credentials(\.json)?|secrets\.(json|ya?ml)|\.env(\..+)?|\.claude\.json(\..+)?|claude_desktop_config\.json)$/.test(name)) return 'a key or credentials file';
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|ovpn|keychain|keychain-db|tfvars)$/.test(name)) return 'a private key or password store';
  return null;
}

function isBrowserProfile(lower) {
  // Windows: AppData\Local\Google\Chrome\User Data\..., Microsoft\Edge, BraveSoftware, Mozilla\Firefox\Profiles.
  if (/\/(google\/chrome|microsoft\/edge|bravesoftware|mozilla\/firefox)\/(user data|profiles?)\//.test(lower)) return true;
  // macOS: ~/Library/Application Support/Google/Chrome/..., Microsoft Edge, BraveSoftware, Firefox.
  if (/\/library\/application support\/(google\/chrome|microsoft edge|bravesoftware|chromium|firefox)\//.test(lower)) return true;
  // Linux: ~/.config/google-chrome/..., chromium, microsoft-edge, BraveSoftware; ~/.mozilla/firefox; snap Chromium.
  if (/\/\.config\/(google-chrome[^/]*|chromium|microsoft-edge[^/]*|bravesoftware)\//.test(lower)) return true;
  return /\/(\.mozilla\/firefox|snap\/(chromium|firefox)\/[^/]+\/\.config)\//.test(lower);
}

/**
 * Is `child` inside `parent` (or the same)? Both are resolved first. A name that merely starts with two dots
 * ("..notes.txt") is inside; only ".." as a whole path segment leaves.
 */
function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  if (rel === '') return true;
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

module.exports = { secretLooking, isInside, normalise };
