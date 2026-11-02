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
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'dist', 'chrome');
// `--dest extension-e2e` is the compile-time E2E build (npm run build:e2e).
// The default is the folder a developer loads unpacked.
const destIndex = process.argv.indexOf('--dest');
const destName = destIndex === -1 ? 'extension' : process.argv[destIndex + 1];
if (!destName || !/^[A-Za-z0-9._-]+$/.test(destName)) {
  process.stderr.write('[package-extension] --dest needs a plain folder name, e.g. extension-e2e\n');
  process.exit(2);
}
const dest = path.join(root, destName);

if (!fs.existsSync(path.join(source, 'manifest.json'))) {
  process.stderr.write(
    `[package-extension] dist/chrome/manifest.json not found.\n` +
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
