#!/usr/bin/env node
/**
 * BrowserZap lint.
 *
 * Two jobs:
 *   1. Syntax-check every plain JavaScript/ESM file the project ships.
 *   2. Enforce the security invariants recorded in docs/ARCHITECTURE.md §11 and
 *      docs/ADR/ADR-002-transports.md, so a regression fails a check instead of
 *      being noticed in review.
 *
 * This is deliberately dependency-free rather than a full ESLint setup: the
 * rules below are the ones that actually matter for this product, and adding a
 * linter toolchain would grow the dependency surface the licence audit has to
 * cover. TypeScript sources are checked by `npm run typecheck`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const notes = [];

function rel(p) {
  return path.relative(root, p).split(path.sep).join('/');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

/**
 * Remove comments so a rule does not fire on prose. The bridge documents what it
 * deliberately does NOT do, and that documentation mentions the removed action
 * by name — a naive scan would flag its own explanation.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/**
 * Remove the *contents* of string literals while keeping interpolations, so a
 * scan can tell `log('bad token')` (a message) apart from `log(\`token=${token}\`)`
 * (a leak).
 */
function stripStringContents(line) {
  return line
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, (match) => {
      const inner = match.slice(1, -1);
      const interpolations = inner.match(/\$\{[^}]*\}/g) || [];
      return interpolations.join(' ');
    });
}

function listFiles(dir, extension, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'extension') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, extension, out);
    else if (entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

// ─── 1. Syntax ───────────────────────────────────────────────────────────────

const jsFiles = [
  ...listFiles(path.join(root, 'bridge-server'), '.js'),
  ...listFiles(path.join(root, 'scripts'), '.mjs'),
  ...listFiles(path.join(root, 'scripts'), '.cjs'),
  ...listFiles(path.join(root, 'pro'), '.js'),
  ...listFiles(path.join(root, 'pro'), '.mjs'),
];

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    problems.push(`syntax error in ${rel(file)}\n${err.stderr?.toString().trim() ?? err.message}`);
  }
}
notes.push(`syntax-checked ${jsFiles.length} file(s)`);

// ─── 2. Security invariants ──────────────────────────────────────────────────

// INV-1: no arbitrary code execution surface anywhere.
const codeFiles = [
  ...listFiles(path.join(root, 'bridge-server'), '.js'),
  ...listFiles(path.join(root, 'src'), '.ts'),
  ...listFiles(path.join(root, 'src'), '.tsx'),
];
for (const file of codeFiles) {
  const content = stripComments(read(file));
  if (/\bexecute_js\b/.test(content)) {
    problems.push(
      `INV-1 ${rel(file)}: references execute_js outside a comment. Arbitrary code execution must not ` +
        `exist (docs/ARCHITECTURE.md §11, finding SEC-02).`,
    );
  }
}

// INV-2: the bridge must never bind a wildcard address.
// BIND_HOST is defined in constants.js (server.js imports it): none of these files may name a wildcard address, and the
// one definition must be the loopback address. profile-router.js is the profile half of what server.js used to hold.
for (const name of ['server.js', 'constants.js', 'profile-router.js']) {
  const source = read(path.join(root, 'bridge-server', name));
  if (/0\.0\.0\.0/.test(source.replace(/\/\/.*$/gm, ''))) {
    problems.push(`INV-2 bridge-server/${name}: contains 0.0.0.0 outside a comment (finding SEC-01).`);
  }
}
const constantsSource = read(path.join(root, 'bridge-server', 'constants.js'));
if (!/const BIND_HOST\s*=\s*'127\.0\.0\.1'/.test(constantsSource)) {
  problems.push("INV-2 bridge-server/constants.js: BIND_HOST must be '127.0.0.1'.");
}
if (/BIND_HOST\s*=[^=]/.test(read(path.join(root, 'bridge-server', 'server.js')).replace(/\/\/.*$/gm, ''))) {
  problems.push('INV-2 bridge-server/server.js: BIND_HOST must come from constants.js, not be set here.');
}

// INV-3: the extension must not load remote resources into extension pages.
const extensionPageFiles = [
  path.join(root, 'src', 'sidepanel', 'sidepanel.html'),
  path.join(root, 'src', 'sidepanel', 'sidepanel.css'),
  // The Settings page is an extension page too (SEC-M12): same rule, no third-party loads.
  path.join(root, 'src', 'settings', 'settings.html'),
];
for (const file of extensionPageFiles) {
  if (!fs.existsSync(file)) continue;
  const content = read(file);
  const remote = content.match(/https?:\/\/[^\s"')]+/g) || [];
  const offenders = remote.filter((url) => !url.includes('127.0.0.1') && !url.includes('localhost'));
  if (offenders.length) {
    problems.push(
      `INV-3 ${rel(file)}: loads remote resource(s) ${offenders.join(', ')}. ` +
        `Extension pages must not fetch third-party assets (finding SEC-08).`,
    );
  }
}

// INV-4: extension and MCP client must reach the bridge over loopback by literal IP.
const bridgeClient = read(path.join(root, 'src', 'bridge', 'websocket-bridge.ts'));
if (/ws:\/\/localhost/.test(bridgeClient)) {
  problems.push("INV-4 src/bridge/websocket-bridge.ts: use ws://127.0.0.1, not ws://localhost.");
}

// INV-5: the pairing token must never be written to a log or an error message.
for (const file of codeFiles) {
  // Raw source is used here so the reported line numbers match the file exactly.
  const lines = read(file).split('\n');
  lines.forEach((line, index) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const isLog = /console\.(log|warn|error)|(^|[^\w.])log\(|logger\./.test(line);
    if (!isLog) return;
    const withoutLiterals = stripStringContents(line);
    if (/\b(token|secret|PAIRING_TOKEN|pairingToken)\b/.test(withoutLiterals)) {
      problems.push(
        `INV-5 ${rel(file)}:${index + 1}: pairing secret may reach a log statement — ${line.trim()}`,
      );
    }
  });
}

// INV-6: manifest keeps its declared permission set (drift must be deliberate).
const manifest = JSON.parse(read(path.join(root, 'src', 'manifest.json')));
const expectedPermissions = ['debugger', 'scripting', 'tabs', 'tabGroups', 'sidePanel', 'storage', 'notifications', 'alarms', 'nativeMessaging'];
const actual = [...manifest.permissions].sort();
if (JSON.stringify(actual) !== JSON.stringify([...expectedPermissions].sort())) {
  problems.push(
    `INV-6 src/manifest.json: permission set changed.\n` +
      `      expected: ${[...expectedPermissions].sort().join(', ')}\n` +
      `      actual:   ${actual.join(', ')}\n` +
      `      If this is intentional, update INV-6 here and the rationale in docs/SECURITY.md.`,
  );
}

// INV-7: the extension makes no network request of its own. Its one socket is
// the loopback bridge.
for (const file of [...listFiles(path.join(root, 'src'), '.ts'), ...listFiles(path.join(root, 'src'), '.tsx')]) {
  const content = stripComments(read(file));
  const isBridgeClient = rel(file) === 'src/bridge/websocket-bridge.ts';
  for (const [pattern, what] of [
    [/\bfetch\s*\(/, 'fetch()'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\bsendBeacon\b/, 'sendBeacon'],
    [/\bEventSource\b/, 'EventSource'],
    [/new\s+WebSocket\s*\(/, 'a WebSocket'],
    [/\blicen[cs]e\b/i, 'licence logic'],
  ]) {
    if (isBridgeClient && what === 'a WebSocket') continue;
    if (pattern.test(content)) {
      problems.push(`INV-7 ${rel(file)}: uses ${what}. The extension must not reach the network or handle licensing (ADR-006, ADR-009).`);
    }
  }
}

// INV-8: one project licence (AGPL-3.0-only), shipped with the upstream MIT notice.
// That notice must stay (it is the MIT licence's one condition), but only inside
// THIRD_PARTY_NOTICES.md: GitHub shows any second licence file as a second licence.
const pkg = JSON.parse(read(path.join(root, 'package.json')));
if (pkg.license !== 'AGPL-3.0-only') problems.push(`INV-8 package.json: license is "${pkg.license}", not "AGPL-3.0-only"`);
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  if (!pkg.files?.includes(name)) problems.push('INV-8 missing package notice: ' + name);
}
for (const name of fs.readdirSync(root)) {
  if (/^(un)?licen[cs]e|^copying/i.test(name) && name !== 'LICENSE') {
    problems.push(`INV-8 ${name}: a second licence file. Put third-party notices in THIRD_PARTY_NOTICES.md`);
  }
}
const thirdPartyNotices = read(path.join(root, 'THIRD_PARTY_NOTICES.md')).replace(/\s+/g, ' ');
for (const text of [
  'Copyright (c) 2026 smankoo',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'The above copyright notice and this permission notice shall be included in all copies',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
]) {
  if (!thirdPartyNotices.includes(text)) problems.push(`INV-8 THIRD_PARTY_NOTICES.md: the upstream MIT notice lost "${text}"`);
}

const wildcardHosts = manifest.host_permissions?.includes('<all_urls>');
notes.push(`manifest host_permissions ${wildcardHosts ? 'includes' : 'excludes'} <all_urls>`);

// ─── Report ──────────────────────────────────────────────────────────────────

for (const note of notes) process.stdout.write(`[lint] ${note}\n`);

if (problems.length) {
  process.stderr.write(`\n[lint] ${problems.length} problem(s):\n`);
  for (const problem of problems) process.stderr.write(`[lint]   ${problem}\n`);
  process.exit(1);
}

process.stdout.write('[lint] PASS\n');
