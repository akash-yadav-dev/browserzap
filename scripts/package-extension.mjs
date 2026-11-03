#!/usr/bin/env node
/**
 * Cross-platform replacement for upstream's
 *   `rm -rf extension extension-firefox && cp -r dist/chrome extension && cp -r dist/firefox extension-firefox`
 *
 * Produces `extension/` — the folder a user points Chrome's "Load unpacked" at.
 *
 * The folder is synced in place rather than deleted and recreated. Chrome keeps
 * watching an unpacked extension's folder; if it reloads while the folder is
 * missing it shows "Failed to load extension … Manifest file is missing or
 * unreadable". manifest.json is written last, so the folder is never without a
 * manifest and never has a manifest pointing at files that are not there yet.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { E2E_EXTENSION_DIR, E2E_MARKER_FILE, hasE2EMarker } = createRequire(import.meta.url)('./e2e-build.cjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// `--from` picks the build: dist/chrome (npm run build) or dist/chrome-e2e
// (npm run build:e2e). `--dest extension-e2e` is the compile-time E2E build;
// the default dest is the folder a developer loads unpacked.
const destIndex = process.argv.indexOf('--dest');
const destName = destIndex === -1 ? 'extension' : process.argv[destIndex + 1];
if (!destName || !/^[A-Za-z0-9._-]+$/.test(destName)) {
  process.stderr.write('[package-extension] --dest needs a plain folder name, e.g. extension-e2e\n');
  process.exit(2);
}
const fromIndex = process.argv.indexOf('--from');
const fromName = fromIndex === -1 ? 'dist/chrome' : process.argv[fromIndex + 1];
const source = path.resolve(root, fromName ?? '');
const inside = path.relative(root, source);
if (!fromName || inside.startsWith('..') || path.isAbsolute(inside)) {
  process.stderr.write('[package-extension] --from needs a folder inside the repository, e.g. dist/chrome\n');
  process.exit(2);
}

// The guard: the E2E build may only ever be copied to extension-e2e/, and
// extension-e2e/ may only ever come from the E2E build.
if (hasE2EMarker(source) && destName !== E2E_EXTENSION_DIR) {
  process.stderr.write(
    `[package-extension] ${fromName}/ carries ${E2E_MARKER_FILE}: that is the E2E build (npm run build:e2e).\n` +
      `[package-extension] It may only be copied to ${E2E_EXTENSION_DIR}/, never to ${destName}/.\n`,
  );
  process.exit(1);
}
if (!hasE2EMarker(source) && destName === E2E_EXTENSION_DIR) {
  process.stderr.write(
    `[package-extension] ${E2E_EXTENSION_DIR}/ comes from the E2E build (npm run build:e2e), ` +
      `not from ${fromName}/.\n`,
  );
  process.exit(1);
}

const dest = path.join(root, destName);

if (!fs.existsSync(path.join(source, 'manifest.json'))) {
  process.stderr.write(
    `[package-extension] ${fromName}/manifest.json not found.\n` +
      `[package-extension] Run "npm run build" first (webpack must succeed before packaging).\n`,
  );
  process.exit(1);
}

function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

fs.mkdirSync(dest, { recursive: true });
const wanted = listFiles(source).sort((a, b) => (a === 'manifest.json') - (b === 'manifest.json'));
for (const rel of wanted) {
  const target = path.join(dest, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Write to a sibling temp file and rename, so Chrome never reads half a file.
  const tmp = `${target}.tmp-${process.pid}`;
  fs.copyFileSync(path.join(source, rel), tmp);
  fs.renameSync(tmp, target);
}

// Remove files from an older build (e.g. the retired content.js).
const keep = new Set(wanted);
for (const rel of listFiles(dest)) {
  if (!keep.has(rel)) fs.rmSync(path.join(dest, rel), { force: true });
}

const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
const entries = fs.readdirSync(dest).sort();

process.stdout.write(`[package-extension] ${destName}/ ready — ${manifest.name} v${manifest.version}\n`);
process.stdout.write(`[package-extension] contents: ${entries.join(', ')}\n`);
process.stdout.write(
  `[package-extension] Load it: chrome://extensions → Developer mode → Load unpacked → ${dest}\n` +
    '[package-extension] Already loaded? Press the reload icon on the BrowserZap card.\n',
);
