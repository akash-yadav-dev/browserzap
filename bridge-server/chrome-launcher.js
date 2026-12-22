/**
 * BrowserZap — open the user's own Google Chrome when no extension is connected.
 *
 * The point is the user's real browser: their default profile, their logins,
 * their extensions. So Chrome is started the way a person starts it:
 *
 *   - never with `--remote-debugging-port` (the extension does the work through
 *     `chrome.debugger`, so no debug port is needed)
 *   - never with `--enable-automation` (no "controlled by automated software")
 *   - never with `--user-data-dir` (a temporary profile would have no logins and
 *     no BrowserZap extension)
 *   - detached, and never closed again by BrowserZap
 *
 * Every operating-system call is injectable (`exists`, `registry`, `exec`,
 * `spawnChild`) so tests can exercise the decisions without starting a browser
 * (tests/chrome-launcher.test.mjs). See docs/AUTO_LAUNCH.md.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const { regExecutable, systemExecutable } = require('./system-bin');

/** Set to 0 (or false/off/no) to stop BrowserZap opening Chrome itself. */
const AUTO_LAUNCH_ENV = 'BROWSERZAP_AUTO_LAUNCH';
/** Optional Chrome profile *directory* (Default, "Profile 1", …), forwarded verbatim. */
const PROFILE_ENV = 'BROWSERZAP_PROFILE';

/** Windows App Paths entries, most authoritative first. */
const WINDOWS_APP_PATHS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
];

/** Where Chrome installs itself when the registry has no App Paths entry. */
function defaultChromePaths(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const bases = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    return bases.map((base) => path.win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  if (platform === 'darwin') {
    const home = env.HOME ? path.posix.join(env.HOME, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome') : null;
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', home].filter(Boolean);
  }
  // Linux (and anything else POSIX): the distribution packages' names.
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/google-chrome',
    '/snap/bin/google-chrome',
  ];
}

/**
 * The default value of one `HKCU|HKLM\…\App Paths\chrome.exe` key, or null.
 * `reg query <key> /ve` prints a line like `    (Default)    REG_SZ    C:\…`.
 */
function readRegistryDefault(key) {
  try {
    const output = execFileSync(regExecutable(), ['query', key, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(output);
    return match ? match[1].trim() : null;
  } catch {
    return null; // the key does not exist for this user or machine
  }
}

function stripQuotes(value) {
  return String(value).trim().replace(/^"(.*)"$/, '$1');
}

/**
 * Where Chrome is: the registry's App Paths entries first on Windows, then the
 * well-known install paths. Returns { path, source } or null.
 */
function findChrome({ platform = process.platform, env = process.env, exists = fs.existsSync, registry = readRegistryDefault } = {}) {
  if (platform === 'win32') {
    for (const key of WINDOWS_APP_PATHS) {
      const value = registry(key);
      if (!value) continue;
      const candidate = stripQuotes(value);
      if (exists(candidate)) return { path: candidate, source: 'registry' };
    }
  }
  for (const candidate of defaultChromePaths(platform, env)) {
    if (exists(candidate)) return { path: candidate, source: 'filesystem' };
  }
  return null;
}

/**
 * Whether Chrome is running. Windows asks tasklist; macOS and Linux ask pgrep.
 * When the check itself fails we treat Chrome as not running: starting it again
 * only opens a window in the instance that is already there.
 */
function isChromeRunning({ platform = process.platform, exec = execFileSync } = {}) {
  try {
    if (platform === 'win32') {
      const output = exec(systemExecutable('tasklist', process.env, platform), ['/FI', 'IMAGENAME eq chrome.exe', '/NH', '/FO', 'CSV'], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return /"?chrome\.exe"?/i.test(String(output));
    }
    const names = platform === 'darwin' ? ['Google Chrome'] : ['chrome', 'google-chrome', 'google-chrome-stable'];
    for (const name of names) {
      try {
        if (String(exec('pgrep', ['-x', name], { encoding: 'utf8' })).trim()) return true;
      } catch {
        // pgrep exits 1 when that name is not running
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** A Chrome profile directory name, cleaned; null when unusable. */
function cleanProfileDirectory(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);
  // A profile directory is a name inside Chrome's User Data folder, never a path.
  if (/[\\/]/.test(cleaned)) return null;
  return cleaned || null;
}

/** Chrome's User Data folder, where `Local State` lists the profiles. */
function userDataDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
  return path.posix.join(home, '.config', 'google-chrome');
}

/** Directory names Chrome itself uses, safe to pass when Local State cannot be read. */
const PROFILE_DIR_RE = /^(Default|Profile \d+)$/;

/**
 * Turn BROWSERZAP_PROFILE into a profile directory Chrome can open, or null.
 *
 * The variable holds the name a person gave the profile ("Work": the same name
 * the MCP server selects by), while Chrome's --profile-directory wants the folder
 * ("Profile 1"). Passing "Work" made Chrome create a new, empty profile. So:
 * a folder listed in Local State is used as is; otherwise a profile whose Chrome
 * name matches (any case) gives its folder; otherwise null, and Chrome opens the
 * last profile used — the session then picks its profile by name once connected.
 */
function resolveProfileDirectory(value, { readFile = (f) => fs.readFileSync(f, 'utf8'), dataDir = userDataDir() } = {}) {
  const wanted = cleanProfileDirectory(value);
  if (!wanted) return null;
  let cache = null;
  try {
    cache = JSON.parse(readFile(path.join(dataDir, 'Local State')))?.profile?.info_cache ?? null;
  } catch {
    cache = null;
  }
  if (!cache || typeof cache !== 'object') return PROFILE_DIR_RE.test(wanted) ? wanted : null;
  if (Object.hasOwn(cache, wanted)) return wanted;
  const byName = Object.entries(cache).find(([, info]) => typeof info?.name === 'string' && info.name.trim().toLowerCase() === wanted.toLowerCase());
  return byName ? byName[0] : null;
}

/**
 * The arguments Chrome is started with. One optional flag and nothing else:
 * a profile directory tells Chrome which of the user's own profiles to open.
 * No debugging port, no automation flag, no temporary profile.
 */
function buildLaunchArgs(profileDirectory = null) {
  const directory = cleanProfileDirectory(profileDirectory);
  return directory ? [`--profile-directory=${directory}`] : [];
}

/** Start Chrome detached, in the user's session, and forget about it. */
function launchChrome({ chromePath, profileDirectory = null, spawnChild = spawn } = {}) {
  try {
    const child = spawnChild(chromePath, buildLaunchArgs(profileDirectory), {
      detached: true,
      stdio: 'ignore',
      windowsHide: false, // the user must see the browser they asked for
    });
    child.unref?.();
    // A failed start is reported asynchronously; without a listener it would
    // take the MCP server down.
    child.once?.('error', () => {});
    return { launched: true, pid: child.pid ?? null };
  } catch (err) {
    return { launched: false, error: err.message };
  }
}

/** False only when the environment says so. Auto-launch is on by default. */
function autoLaunchEnabled({ env = process.env } = {}) {
  const raw = String(env[AUTO_LAUNCH_ENV] ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

/**
 * Make sure Chrome is up, starting it only when it is not already running.
 * Returns { status, launched, path?, pid?, error? } with status one of
 * `disabled · already_running · not_found · launched · launch_failed`.
 * It never starts more than one Chrome, and never closes one.
 */
function ensureChromeRunning(options = {}) {
  const env = options.env ?? process.env;
  if (!autoLaunchEnabled({ env })) return { status: 'disabled', launched: false, path: null };
  if (isChromeRunning(options)) return { status: 'already_running', launched: false, path: null };
  const found = findChrome(options);
  if (!found) return { status: 'not_found', launched: false, path: null };
  const requested = options.profileDirectory ?? env[PROFILE_ENV] ?? null;
  const profileDirectory = requested
    ? resolveProfileDirectory(requested, { readFile: options.readFile, dataDir: options.userDataDir ?? userDataDir({ platform: options.platform, env }) })
    : null;
  const result = launchChrome({ chromePath: found.path, profileDirectory, spawnChild: options.spawnChild });
  if (!result.launched) {
    return { status: 'launch_failed', launched: false, path: found.path, error: result.error ?? 'Chrome did not start.' };
  }
  return { status: 'launched', launched: true, path: found.path, pid: result.pid };
}

module.exports = {
  AUTO_LAUNCH_ENV,
  PROFILE_ENV,
  WINDOWS_APP_PATHS,
  autoLaunchEnabled,
  buildLaunchArgs,
  cleanProfileDirectory,
  defaultChromePaths,
  ensureChromeRunning,
  findChrome,
  isChromeRunning,
  launchChrome,
  readRegistryDefault,
  resolveProfileDirectory,
  userDataDir,
};
