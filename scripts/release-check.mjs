#!/usr/bin/env node
/**
 * Release check (docs/RELEASE.md).
 *
 * Run before tagging: it proves the version the package claims is the version
 * the extension carries, then runs the same three things a release needs —
 * verification, a build, and the package-content check.
 *
 *   npm run release:check
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}

function protocolOf(rel) {
  const source = fs.readFileSync(path.join(root, rel), 'utf8');
  const match = source.match(/const PROTOCOL_VERSION = (\d+);/);
  return match ? Number(match[1]) : null;
}

function fail(message) {
  process.stderr.write(`\n[release-check] FAILED\n${message}\n`);
  process.exit(1);
}

/** npm when started through `npm run`, a shell lookup otherwise. */
function npmCli() {
  return [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => candidate?.endsWith('.js') && fs.existsSync(candidate));
}

function npmStep(label, argv) {
  const cli = npmCli();
  process.stdout.write(`\n[release-check] ${label} …\n`);
  const result = cli
    ? spawnSync(process.execPath, [cli, ...argv], { cwd: root, stdio: 'inherit' })
    : spawnSync(['npm', ...argv].join(' '), { cwd: root, stdio: 'inherit', shell: true });
  if (result.status !== 0) fail(`"${label}" failed (exit ${result.status}). Nothing was tagged.`);
}

function nodeStep(label, argv) {
  process.stdout.write(`\n[release-check] ${label} …\n`);
  const result = spawnSync(process.execPath, argv, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) fail(`"${label}" failed (exit ${result.status}). Nothing was tagged.`);
}

// ─── 1. The version must be the same everywhere ──────────────────────────────

const pkg = readJson('package.json');
const manifest = readJson('src/manifest.json');
const versions = { 'package.json': pkg.version, 'src/manifest.json': manifest.version };
const mismatched = Object.entries(versions).filter(([, version]) => version !== pkg.version);

if (mismatched.length) {
  fail(
    `version mismatch — bump them together (docs/RELEASE.md §1):\n${Object.entries(versions)
      .map(([file, version]) => `  ${file.padEnd(20)} ${version}`)
      .join('\n')}`,
  );
}

const bridgeProtocol = protocolOf('bridge-server/constants.js');
const extensionProtocol = protocolOf('src/bridge/websocket-bridge.ts');
if (bridgeProtocol === null || bridgeProtocol !== extensionProtocol) {
  fail(
    `bridge protocol mismatch — bridge-server/constants.js says ${bridgeProtocol}, ` +
      `src/bridge/websocket-bridge.ts says ${extensionProtocol}. Bump both (docs/RELEASE.md §1).`,
  );
}

process.stdout.write(`[release-check] version ${pkg.version} (package.json, src/manifest.json)\n`);
process.stdout.write(`[release-check] bridge protocol ${bridgeProtocol}\n`);

// ─── 2. Verify, build, check the package ────────────────────────────────────

npmStep('verify (lint + typecheck + tests)', ['run', 'verify']);
npmStep('build (webpack + side-panel CSS + extension/)', ['run', 'build']);

// The build regenerates both manifests; they must carry the version just checked.
const built = {
  'dist/chrome/manifest.json': readJson('dist/chrome/manifest.json').version,
  'extension/manifest.json': readJson('extension/manifest.json').version,
};
const stale = Object.entries(built).filter(([, version]) => version !== pkg.version);
if (stale.length) {
  fail(
    `the build produced a different version:\n${Object.entries(built)
      .map(([file, version]) => `  ${file.padEnd(26)} ${version}`)
      .join('\n')}\nExpected ${pkg.version} everywhere.`,
  );
}

nodeStep('package check (npm pack --dry-run)', ['--test', 'tests/release-package.test.mjs']);

process.stdout.write(
  `\n[release-check] PASS — ${pkg.version} (protocol ${bridgeProtocol}) is ready to tag: ` +
    `git tag -a v${pkg.version} -m "BrowserZap ${pkg.version}"\n`,
);
