#!/usr/bin/env node
/**
 * An internal build for the owner's machine (docs/RELEASE_CHECKLIST.md, internal release): verify, build the
 * extension, pack the npm tarball outside the repository, and print how to install it. It never pushes a v* tag
 * (that publishes), never uploads to the store and never touches the website.
 *
 *   npm run release:internal
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(root, '..', 'browserzap-builds');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

function npm(label, args) {
  process.stdout.write(`\n[release-internal] ${label} …\n`);
  const cli = process.env.npm_execpath;
  const result = cli?.endsWith('.js')
    ? spawnSync(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit' })
    : spawnSync(['npm', ...args].join(' '), { cwd: root, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    process.stderr.write(`[release-internal] "${label}" failed (exit ${result.status}).\n`);
    process.exit(1);
  }
}

npm('verify', ['run', 'verify']);
npm('build', ['run', 'build']);
fs.mkdirSync(out, { recursive: true });
npm('pack', ['pack', '--pack-destination', out]);

process.stdout.write(`
[release-internal] ${version} is ready. Install it on this machine:
  npm install -g "${path.join(out, `browserzap-${version}.tgz`)}"
  browserzap setup --dev --no-clients
  browserzap restart-bridge
Then reload the unpacked extension (${path.join(root, 'extension')}) and restart your agent app.
Nothing was tagged, uploaded or published.
`);
