#!/usr/bin/env node
/**
 * Cross-platform replacement for upstream's
 *   `rm -rf extension extension-firefox && cp -r dist/chrome extension && cp -r dist/firefox extension-firefox`
 *
 * Produces `extension/` — the folder a user points Chrome's "Load unpacked" at.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'dist', 'chrome');
const dest = path.join(root, 'extension');

if (!fs.existsSync(path.join(source, 'manifest.json'))) {
  process.stderr.write(
    `[package-extension] dist/chrome/manifest.json not found.\n` +
      `[package-extension] Run "npm run build" first (webpack must succeed before packaging).\n`,
  );
  process.exit(1);
}

fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(source, dest, { recursive: true });

const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
const entries = fs.readdirSync(dest).sort();

process.stdout.write(`[package-extension] extension/ ready — ${manifest.name} v${manifest.version}\n`);
process.stdout.write(`[package-extension] contents: ${entries.join(', ')}\n`);
process.stdout.write(
  `[package-extension] Load it: chrome://extensions → Developer mode → Load unpacked → ${dest}\n`,
);
