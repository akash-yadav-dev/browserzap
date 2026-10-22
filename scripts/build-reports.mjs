#!/usr/bin/env node
/**
 * Build the HTML reports: compile Tailwind for docs/reports/src/*.html and
 * inline the CSS, writing self-contained files to docs/reports/ that open
 * straight from disk, offline, with no CDN.
 *
 *   npm run build:reports
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'docs', 'reports', 'src');
const out = path.join(root, 'docs', 'reports');
const cssOut = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bz-report-')), 'report.css');
const cli = path.join(root, 'node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs');

execFileSync(process.execPath, [cli, '-i', path.join(src, 'report.css'), '-o', cssOut, '--minify'], { stdio: 'pipe' });
const css = fs.readFileSync(cssOut, 'utf8');

for (const file of fs.readdirSync(src).filter((f) => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(src, file), 'utf8');
  if (!html.includes('<!-- TAILWIND_CSS -->')) throw new Error(`${file}: missing <!-- TAILWIND_CSS --> placeholder`);
  fs.writeFileSync(path.join(out, file), html.replace('<!-- TAILWIND_CSS -->', `<style>${css}</style>`));
  process.stdout.write(`[reports] ${path.join(out, file)} (${Math.round(css.length / 1024)} KB CSS inlined)\n`);
}
