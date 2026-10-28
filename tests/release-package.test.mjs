/**
 * Release package check (plan M19: release docs and a package that can be
 * shipped). `npm pack --dry-run` is run against a stand-in release root built
 * from this checkout's real package.json, so the assertion is about the
 * allow-list npm actually applies — not about the developer's working tree.
 *
 * The stand-in also contains everything that must never ship (Pro, tests, docs,
 * the extension source, secrets, workflows, logs), so an accidental widening of
 * "files" fails here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));

/** Files a user needs in the tarball. */
const REQUIRED = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'LICENSE-UPSTREAM',
  'THIRD_PARTY_NOTICES.md',
  'bridge-server/index.js',
  'bridge-server/secret.js',
  'bridge-server/server.js',
  'bridge-server/mcp-server.js',
  'extension/manifest.json',
];

/** Root entries and file shapes that must never appear in the tarball. */
const FORBIDDEN_ROOTS = [
  '.commandcode/', '.git/', '.github/', '.upstream/',
  'artifacts/', 'docs/', 'fixtures/', 'icons/', 'logs/', 'node_modules/',
  'pro/', 'public/', 'reports/', 'scripts/', 'src/', 'tests/', 'workflows/',
];

const FORBIDDEN_FILES = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.npmrc$/i,
  /\.(pem|key|p12|pfx|log)$/i,
  /(^|\/)(bridge-secret|pairing-token)(\.|$)/i,
  /(^|\/)secrets?\.(json|txt|ya?ml|env)$/i,
  /(^|\/)credentials?\.(json|txt|ya?ml)$/i,
  /(^|\/)package-lock\.json$/i,
  /\.map$/i,
];

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/**
 * A release root: the real package.json and the folders it names, plus every
 * decoy that must be filtered out.
 */
function makeReleaseRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browserzap-pack-'));

  fs.copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'));
  fs.cpSync(path.join(repo, 'bridge-server'), path.join(root, 'bridge-server'), { recursive: true });
  for (const file of ['README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE-UPSTREAM', 'THIRD_PARTY_NOTICES.md']) {
    const from = path.join(repo, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(root, file));
  }

  // A built extension when one exists, so the real build is what gets packed;
  // otherwise a stand-in with the version the package claims.
  let realBuild = false;
  try {
    if (fs.existsSync(path.join(repo, 'extension', 'manifest.json'))) {
      fs.cpSync(path.join(repo, 'extension'), path.join(root, 'extension'), { recursive: true });
      realBuild = fs.existsSync(path.join(root, 'extension', 'manifest.json'));
    }
  } catch {
    realBuild = false;
  }
  if (!realBuild) {
    writeFile(
      path.join(root, 'extension', 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'BrowserZap', version: pkg.version }, null, 2),
    );
    writeFile(path.join(root, 'extension', 'background.js'), '// stand-in\n');
  }

  const decoys = {
    'pro/package.json': '{"name":"@browserzap/pro"}',
    'pro/index.js': '// proprietary\n',
    'tests/install.test.mjs': '// test\n',
    'docs/RELEASE.md': '# release\n',
    'docs/reports/browserzap-audit.html': '<html></html>',
    'reports/report.html': '<html></html>',
    'reports/browserzap-audit.html': '<html></html>',
    'src/manifest.json': '{"manifest_version":3}',
    'src/background/service-worker.ts': '// source\n',
    'scripts/clean.mjs': '// build\n',
    'fixtures/server.mjs': '// fixture\n',
    'icons/icon128.png': 'png',
    'public/index.html': '<html></html>',
    '.commandcode/taste/taste.md': '- preference\n',
    '.github/workflows/ci.yml': 'on: push\n',
    '.upstream/package.json': '{"name":"upstream"}',
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.gitignore': 'node_modules/\n',
    '.npmrc': '//registry.npmjs.org/:_authToken=decoy\n',
    '.env': 'TOKEN=decoy\n',
    '.env.production': 'TOKEN=decoy\n',
    'secrets.json': '{}',
    'bridge-secret': 'decoy',
    'pairing-token.txt': 'decoy',
    'signing-key.pem': '-----BEGIN PRIVATE KEY-----\n',
    'workflows/invoice.json': '{"name":"invoice"}',
    'logs/2026-10-01.jsonl': '{"kind":"call"}\n',
    'bridge-2026-10-01.log': 'log\n',
    'node_modules/ws/index.js': '// dependency, installed by npm\n',
    'package-lock.json': '{"lockfileVersion":3}',
    // A source map left by a development build: the readable source must not ship.
    'extension/background.js.map': '{"version":3}',
  };
  for (const [rel, content] of Object.entries(decoys)) writeFile(path.join(root, rel), content);

  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function npmPack(cwd) {
  const argv = ['pack', '--dry-run', '--json', '--ignore-scripts'];
  // Inside `npm test`, npm_execpath is the npm CLI itself; a direct `node --test`
  // has to find it next to the node binary, or fall back to the shell (a .cmd
  // file on Windows).
  const npmCli = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => candidate?.endsWith('.js') && fs.existsSync(candidate));

  const options = { cwd, encoding: 'utf8', timeout: 120_000 };
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...argv], options)
    : spawnSync(`npm ${argv.join(' ')}`, { ...options, shell: true });

  assert.equal(result.error, undefined, `npm pack did not finish: ${result.error?.message}`);
  assert.equal(result.status, 0, `npm pack failed:\n${result.stderr}`);
  const start = result.stdout.indexOf('[');
  assert.notEqual(start, -1, `npm pack printed no JSON:\n${result.stdout}`);
  const [report] = JSON.parse(result.stdout.slice(start));
  return { report, paths: report.files.map((file) => file.path) };
}

let release;
test.before(() => {
  release = makeReleaseRoot();
});
test.after(() => release?.cleanup());

test('the package ships what a user needs, and none of what must stay home', () => {
  const { report, paths } = npmPack(release.root);

  assert.equal(report.name, pkg.name);
  assert.equal(report.version, pkg.version);
  assert.ok(paths.length > 0);

  for (const file of REQUIRED) {
    assert.ok(paths.includes(file), `the package must ship ${file}; it ships:\n${paths.join('\n')}`);
  }

  const binTarget = path.join(...Object.values(pkg.bin)[0].split(/[\\/]/));
  assert.ok(paths.includes(binTarget.split(path.sep).join('/')), `the "bin" entry ${pkg.bin.browserzap} must be in the package`);

  for (const file of paths) {
    const root = FORBIDDEN_ROOTS.find((dir) => file.startsWith(dir));
    assert.equal(root, undefined, `${file} must not ship (it is under ${root})`);
    for (const pattern of FORBIDDEN_FILES) {
      assert.doesNotMatch(file, pattern, `${file} looks like a secret, a log or a lockfile and must not ship`);
    }
  }

  // Every bridge module must be present: a missing require() is a broken install.
  const bridge = fs.readdirSync(path.join(repo, 'bridge-server')).filter((name) => name.endsWith('.js'));
  for (const name of bridge) {
    assert.ok(paths.includes(`bridge-server/${name}`), `bridge-server/${name} is required at runtime and must ship`);
  }
});

test('the packed extension is the extension, not a stray folder', () => {
  const { paths } = npmPack(release.root);
  const extensionPaths = paths.filter((file) => file.startsWith('extension/'));
  assert.ok(extensionPaths.length >= 2, 'the extension folder is packed, not just its manifest');
  assert.ok(extensionPaths.includes('extension/manifest.json'));

  const packed = JSON.parse(fs.readFileSync(path.join(release.root, 'extension', 'manifest.json'), 'utf8'));
  assert.equal(packed.name, 'BrowserZap', 'the manifest in the package is BrowserZap, not a stray folder');
  // The version agreement between the build and package.json is asserted by
  // `npm run release:check`, which builds before it packs.
});

test('the repository itself has every file the package promises', () => {
  for (const file of ['README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE-UPSTREAM', 'THIRD_PARTY_NOTICES.md', 'bridge-server/index.js']) {
    assert.ok(fs.existsSync(path.join(repo, file)), `${file} is listed in "files" and must exist in the repository`);
  }
  assert.equal(pkg.files.includes('pro/'), false, 'the pro/ package is never part of the core package');
});
