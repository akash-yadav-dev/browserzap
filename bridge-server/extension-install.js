'use strict';
/**
 * Installing and removing the unpacked extension copy (developer builds) and
 * everything `browserzap uninstall` takes away: the native host registration,
 * the agent guide, the installed extension copy and, with `--purge`, the config
 * folder.
 *
 * The uninstall path guards (`unsafeTarget`, the config-folder proof, symlinks
 * unlinked and never followed) live here and nowhere else. Chrome holds a loaded
 * unpacked extension in its own profile, so that copy is the one thing this
 * cannot remove.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const { configDir } = require('./secret');
const { STORE_EXTENSION_ID } = require('./extension-id');
const { unregisterNativeHost, hostManifestPath } = require('./host-install');
const { isInside: pathInside } = require('./upload-guard');

const EXTENSION_HOME = path.join(os.homedir(), 'BrowserZap', 'extension');
const EXTENSION_PARENT = path.dirname(EXTENSION_HOME);

function log(msg) {
  process.stderr.write(msg ? `[browserzap] ${msg}\n` : '\n');
}

/** The Chrome Web Store listing (STORE_EXTENSION_ID): the only install path for a user (D3). */
const STORE_URL = `https://chromewebstore.google.com/detail/${STORE_EXTENSION_ID}`;

// ─── Install Extension ───────────────────────────────────────────────────────

/**
 * Mirror `src` into `dest`, then remove files an older version left behind
 * (a retired content.js, a renamed bundle). Same rule as
 * scripts/package-extension.mjs: copy in place, never delete the folder, so
 * Chrome never sees a missing manifest.
 */
function syncDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const wanted = new Set();

  const copy = (from, base) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const full = path.join(from, entry.name);
      const rel = path.relative(base, full);
      if (entry.isDirectory()) {
        copy(full, base);
        continue;
      }
      wanted.add(rel);
      const to = path.join(dest, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(full, to);
    }
  };

  const prune = (dir, base) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(base, full);
      if (entry.isDirectory()) {
        prune(full, base);
        if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
      } else if (!wanted.has(rel)) {
        fs.rmSync(full, { force: true });
      }
    }
  };

  copy(src, src);
  prune(dest, dest);
}

/**
 * The extension build inside this package, or null.
 *
 * npm ships the bridge only (D3), so an installed copy has neither folder and
 * nothing to copy. A source checkout has extension/ after `npm run build`, or
 * dist/chrome when webpack output is all that exists yet.
 */
function builtExtensionDir() {
  for (const candidate of [path.join(__dirname, '..', 'extension'), path.join(__dirname, '..', 'dist', 'chrome')]) {
    if (fs.existsSync(path.join(candidate, 'manifest.json'))) return candidate;
  }
  return null;
}

function installExtension({ quiet = false } = {}) {
  const say = quiet ? () => {} : log;
  const bundled = builtExtensionDir();

  if (!bundled) {
    // The store is the install path for a user; this flag is a developer tool.
    process.stdout.write('The extension is not part of the npm package. Install it from the Chrome Web Store:\n');
    process.stdout.write(`  ${STORE_URL}\n`);
    process.stdout.write('(Chrome keeps it updated. "browserzap --extension" only works from a source checkout.)\n');
    return false;
  }

  const bundledVersion = JSON.parse(fs.readFileSync(path.join(bundled, 'manifest.json'), 'utf8')).version;
  const installedManifest = path.join(EXTENSION_HOME, 'manifest.json');

  if (fs.existsSync(installedManifest)) {
    const installedVersion = JSON.parse(fs.readFileSync(installedManifest, 'utf8')).version;
    if (installedVersion === bundledVersion) return true;
    say(`Updating extension: ${installedVersion} → ${bundledVersion}`);
  } else {
    say('Installing extension...');
  }

  syncDir(bundled, EXTENSION_HOME);

  say(`Extension installed to: ${EXTENSION_HOME}`);
  say('');
  say('To load it in Chrome:');
  say('  1. Open chrome://extensions');
  say('  2. Enable "Developer mode"');
  say('  3. Click "Load unpacked"');
  say(`  4. Select: ${EXTENSION_HOME}`);
  say('');
  say('One-time setup (registers the native messaging host, so the extension');
  say('connects automatically with no token to paste; --dev lets this unpacked');
  say('build in, which the store build does not need):');
  say('  browserzap setup --dev');
  say('');
  return true;
}

// ─── Uninstall ───────────────────────────────────────────────────────────────

/** What proves a folder is BrowserZap's config directory: the install secret or the pairing record (--purge needs one). */
const CONFIG_PROOF = ['bridge-secret', 'paired.json'];

/**
 * Why `target` must not be deleted, or null.
 *
 * --purge deletes a whole folder, so a wrong BROWSERZAP_HOME (or a symlinked
 * profile) must not be able to turn it into "delete my home directory".
 */
function unsafeTarget(target) {
  const resolved = path.resolve(target);
  if (path.parse(resolved).root === resolved) return 'it is a drive or filesystem root';
  if (pathInside(resolved, os.homedir())) return `it contains the home directory (${os.homedir()})`;
  if (pathInside(resolved, process.cwd())) return `it contains the current directory (${process.cwd()})`;
  if (pathInside(resolved, path.join(__dirname, '..'))) return 'it contains BrowserZap itself';
  return null;
}

function readManifestName(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).name ?? null;
  } catch {
    return null;
  }
}

/** Remove a file or folder; a symlink is unlinked, never followed. */
function removeTree(target) {
  if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target);
  else fs.rmSync(target, { recursive: true, force: true });
}

function isEmptyDir(dir) {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** Remove a folder BrowserZap created when nothing else is left in it. */
function removeIfEmpty(dir) {
  if (!isEmptyDir(dir)) return null;
  try {
    fs.rmdirSync(dir);
    return dir;
  } catch {
    return null;
  }
}

/**
 * Remove what BrowserZap installed; with `purge`, also its config directory.
 *
 * Non-interactive, prints exactly what it removed, and refuses anything that is
 * not one of BrowserZap's own folders. Chrome holds a loaded unpacked extension
 * in its own profile, so that copy is the one thing it cannot remove — the
 * message says where to do it.
 */
function uninstallExtension(purge, { register = true } = {}) {
  const removed = [];
  const kept = [];
  const refused = [];

  // Remove the native messaging host first: it is the integration layer, and
  // leaving a registered host behind after uninstall would be a surprise.
  const host = unregisterNativeHost({ configDir: configDir(), register });
  if (host.removed) removed.push(`${hostManifestPath(configDir())}  (native messaging host)`);

  // The agent guide setup offered (agent-guide.js): our SKILL.md and our marked block only.
  for (const item of require('./agent-guide').removeAgentGuide()) removed.push(`${item}  (agent guide)`);

  if (fs.existsSync(EXTENSION_HOME)) {
    const reason = unsafeTarget(EXTENSION_HOME);
    const name = readManifestName(EXTENSION_HOME);
    if (reason) {
      refused.push(`${EXTENSION_HOME} — ${reason}`);
    } else if (name !== null && !/^browserzap$/i.test(name)) {
      refused.push(`${EXTENSION_HOME} — it holds "${name}", not BrowserZap`);
    } else {
      removeTree(EXTENSION_HOME);
      removed.push(`${EXTENSION_HOME}  (installed extension copy)`);
      const parent = removeIfEmpty(EXTENSION_PARENT);
      if (parent) removed.push(`${parent}  (empty folder)`);
    }
  }

  const config = configDir();
  const configWhat = 'config, pairing token, workflows, run reports, screenshots and legacy data';
  if (purge && fs.existsSync(config)) {
    const reason = unsafeTarget(config);
    // Only a file BrowserZap alone writes counts as proof: `logs/` or `runs/` also exist in many unrelated folders.
    const ours = CONFIG_PROOF.some((name) => fs.existsSync(path.join(config, name)));
    if (reason) {
      refused.push(`${config} — ${reason}`);
    } else if (!ours && !isEmptyDir(config)) {
      refused.push(`${config} — it has no bridge-secret or paired.json, so it is not recognised as BrowserZap's folder`);
    } else {
      removeTree(config);
      removed.push(`${config}  (${configWhat})`);
    }
  } else if (fs.existsSync(config)) {
    kept.push(`${config}  (${configWhat})`);
  }

  const out = ['[browserzap] uninstall', ''];
  out.push(removed.length ? 'Removed:' : 'Nothing to remove — no installed extension copy or config folder was found.');
  for (const line of removed) out.push(`  ${line}`);
  if (kept.length) {
    out.push('', 'Kept:');
    for (const line of kept) out.push(`  ${line}`);
    out.push('', '  Run again with --purge to remove it too.');
  }
  out.push('', "Nothing outside BrowserZap's own folders and its marked agent-guide block was touched.");
  if (removed.length || kept.length) {
    out.push('Chrome keeps the copy it already loaded: chrome://extensions → BrowserZap → Remove.');
  }
  process.stdout.write(`${out.join('\n')}\n`);

  if (refused.length) {
    for (const line of refused) process.stderr.write(`[browserzap] refused: ${line}\n`);
    process.stderr.write('[browserzap] nothing was removed from that folder.\n');
    process.exit(1);
  }
  process.exit(0);
}

module.exports = {
  EXTENSION_HOME,
  STORE_URL,
  builtExtensionDir,
  installExtension,
  uninstallExtension,
};
