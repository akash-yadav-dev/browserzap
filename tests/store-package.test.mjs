/**
 * Chrome Web Store package (scripts/package-store.mjs) and the extension ids
 * the native host lets in. The store refuses a manifest `key`, so the store zip
 * must drop it while the unpacked build keeps it; the zip must open with
 * manifest.json at its root and the files byte-for-byte intact.
 *
 * Since 0.7.0 the package also writes `<zip>.sha256`, and the extension ids are
 * store-only unless a developer ran `setup --dev` (WP4/WP10, D4).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { storeManifest, storeFiles, zip, sha256Line } from '../scripts/package-store.mjs';

const require = createRequire(import.meta.url);
const ids = require('../bridge-server/extension-id.js');
const repo = path.resolve(import.meta.dirname, '..');

/** Read a zip back: { name → Buffer } from its local headers. */
function unzip(buf) {
  const out = new Map();
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const crc = buf.readUInt32LE(at + 14);
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extraLen = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const start = at + 30 + nameLen + extraLen;
    const raw = buf.subarray(start, start + size);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(zlib.crc32(data), crc, `crc of ${name}`);
    out.set(name, data);
    at = start + size;
  }
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50, 'end of central directory');
  return out;
}

function fakeExtension(manifest, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-store-'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('the store manifest is the unpacked manifest without key', () => {
  const src = JSON.parse(fs.readFileSync(path.join(repo, 'src', 'manifest.json'), 'utf8'));
  assert.ok(src.key, 'the unpacked build keeps its key (stable id for Load unpacked)');
  const store = storeManifest(src);
  assert.equal('key' in store, false);
  assert.deepEqual({ ...store, key: src.key }, src);
});

test('the store zip opens with manifest.json at the root, no key, files intact', () => {
  const dir = fakeExtension(
    { manifest_version: 3, name: 'BrowserZap', version: '9.9.9', key: 'abc' },
    { 'background.js': 'console.log(1)', 'icons/icon16.png': Buffer.from([0, 1, 2, 255]) },
  );
  try {
    const entries = unzip(zip(storeFiles(dir, '9.9.9')));
    assert.deepEqual([...entries.keys()], ['manifest.json', 'background.js', 'icons/icon16.png']);
    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    assert.equal(manifest.key, undefined);
    assert.equal(manifest.version, '9.9.9');
    assert.deepEqual(entries.get('icons/icon16.png'), Buffer.from([0, 1, 2, 255]));
    assert.equal(entries.get('background.js').toString(), 'console.log(1)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the store package refuses a stale build and source maps', () => {
  const stale = fakeExtension({ manifest_version: 3, version: '0.0.1' });
  const maps = fakeExtension({ manifest_version: 3, version: '1.0.0' }, { 'background.js.map': '{}' });
  try {
    assert.throws(() => storeFiles(stale, '1.0.0'), /is 0\.0\.1, package\.json is 1\.0\.0/);
    assert.throws(() => storeFiles(maps, '1.0.0'), /source maps must not ship/);
  } finally {
    fs.rmSync(stale, { recursive: true, force: true });
    fs.rmSync(maps, { recursive: true, force: true });
  }
});

test('the same build gives the same zip bytes', () => {
  const files = [{ name: 'manifest.json', data: Buffer.from('{}') }, { name: 'a.js', data: Buffer.from('x') }];
  assert.deepEqual(zip(files), zip(files));
});

test('the native host lets in the store build only, and the unpacked build after setup --dev', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-extension-ids-'));
  try {
    assert.equal(ids.STORE_EXTENSION_ID, 'bbnmhaonicbmljhbahimpgfafbjoijpe');
    assert.match(ids.STORE_EXTENSION_ID, /^[a-p]{32}$/);
    assert.equal(ids.DEV_FLAG_FILENAME, 'allow-dev-extension');

    // D4: in production the helper accepts the Chrome Web Store build only.
    assert.equal(ids.devExtensionAllowed(dir), false, 'no saved flag means store only');
    assert.deepEqual(ids.allowedExtensionIds({ dir }), [ids.STORE_EXTENSION_ID]);
    assert.deepEqual(ids.allowedOrigins(ids.allowedExtensionIds({ dir })), [`chrome-extension://${ids.STORE_EXTENSION_ID}/`]);

    // The saved flag is what adds the unpacked build back, for a developer.
    ids.setDevExtensionAllowed(dir, true);
    assert.equal(ids.devExtensionAllowed(dir), true);
    assert.deepEqual(
      [...ids.allowedExtensionIds({ dir })].sort(),
      [ids.EXTENSION_ID, ids.STORE_EXTENSION_ID].sort(),
      'a developer gets both builds',
    );

    // allowedOrigins stays pure: the manifest writer and doctor pass ids in.
    assert.deepEqual(ids.allowedOrigins(['aaaa', 'bbbb']), ['chrome-extension://aaaa/', 'chrome-extension://bbbb/']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── The sha256 the release publishes next to the zip (WP10) ─────────────────

test('a store build hashes to the sha256 line written next to the zip', () => {
  const dir = fakeExtension(
    { manifest_version: 3, name: 'BrowserZap', version: '9.9.9', key: 'abc' },
    { 'background.js': 'console.log(1)' },
  );
  try {
    const bytes = zip(storeFiles(dir, '9.9.9'));
    assert.deepEqual(zip(storeFiles(dir, '9.9.9')), bytes, 'the same build gives the same bytes, so the same hash');

    const line = sha256Line(bytes, 'browserzap-extension-9.9.9.zip');
    assert.match(line, /^[0-9a-f]{64} {2}browserzap-extension-9\.9\.9\.zip\n$/, 'sha256sum format: hex, two spaces, the file name');
    assert.equal(line.split('  ')[0], crypto.createHash('sha256').update(bytes).digest('hex'), 'the hash is the hash of the zip');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('package:store writes the zip and its .sha256, and prints the hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-store-run-'));
  try {
    // A stand-in release root: the real script, its package.json and a build.
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(path.join(repo, 'scripts', 'package-store.mjs'), path.join(root, 'scripts', 'package-store.mjs'));
    // The E2E-build guard it requires (the marker name lives in one place).
    fs.copyFileSync(path.join(repo, 'scripts', 'e2e-build.cjs'), path.join(root, 'scripts', 'e2e-build.cjs'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'browserzap', version: '9.9.9' }));
    const extension = path.join(root, 'extension');
    fs.mkdirSync(extension);
    fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'BrowserZap', version: '9.9.9', key: 'abc' }));
    fs.writeFileSync(path.join(extension, 'background.js'), 'console.log(1)');

    const run = () => spawnSync(process.execPath, [path.join(root, 'scripts', 'package-store.mjs')], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
    });

    const first = run();
    assert.equal(first.error, undefined, `the script did not finish: ${first.error?.message}`);
    assert.equal(first.status, 0, first.stderr);

    const zipFile = path.join(root, 'browserzap-extension-9.9.9.zip');
    const shaFile = `${zipFile}.sha256`;
    assert.equal(fs.existsSync(zipFile), true);
    assert.equal(fs.existsSync(shaFile), true, 'the .sha256 sits next to the zip, never inside it');

    const bytes = fs.readFileSync(zipFile);
    const hex = crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(fs.readFileSync(shaFile, 'utf8'), `${hex}  browserzap-extension-9.9.9.zip\n`);
    assert.match(first.stdout, new RegExp(hex), 'the success message prints the hash for the job summary');

    // A second build of the same commit must agree, or the artifact the owner
    // downloads from CI would not be the one this release builds.
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(fs.readFileSync(zipFile), bytes, 'the zip is reproducible');
    assert.equal(fs.readFileSync(shaFile, 'utf8'), `${hex}  browserzap-extension-9.9.9.zip\n`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ─── The E2E build can never become a store package (0.8, build guard) ───────

test('a folder built with the E2E timers is refused by the store packager', () => {
  const require = createRequire(import.meta.url);
  const { E2E_MARKER_FILE } = require('../scripts/e2e-build.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-e2e-guard-'));
  try {
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'BrowserZap', version: '9.9.9' }));
    fs.writeFileSync(path.join(dir, 'background.js'), 'console.log(1)');
    assert.doesNotThrow(() => storeFiles(dir, '9.9.9'), 'a production folder packages');
    fs.writeFileSync(path.join(dir, E2E_MARKER_FILE), '{"e2e":true}\n');
    assert.throws(() => storeFiles(dir, '9.9.9'), /E2E build/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the E2E webpack build writes to its own folder and emits the marker the packager refuses', () => {
  const require = createRequire(import.meta.url);
  const { E2E_DIST_DIR, E2E_MARKER_FILE } = require('../scripts/e2e-build.cjs');
  const configure = require('../webpack.config.js');
  const prod = configure({}, { mode: 'production' });
  const e2e = configure({ e2e: true }, { mode: 'production' });
  const slashes = (p) => p.split(path.sep).join('/');
  assert.ok(slashes(prod.output.path).endsWith('/dist/chrome'), 'production stays in dist/chrome');
  assert.ok(slashes(e2e.output.path).endsWith(E2E_DIST_DIR), `E2E build goes to ${E2E_DIST_DIR}`);

  // Run every plugin of the E2E config against a stand-in compiler and collect what it emits.
  const emitted = [];
  const tap = (fn) => ({ tap: (_opts, cb) => fn(cb) });
  const compilation = { hooks: { processAssets: tap((cb) => cb()) }, emitAsset: (name) => emitted.push(name) };
  const compiler = { hooks: new Proxy({}, { get: (_t, hook) => (hook === 'thisCompilation' ? tap((cb) => cb(compilation)) : { tap() {}, tapAsync() {}, tapPromise() {} }) }) };
  for (const plugin of e2e.plugins) {
    if (plugin.constructor.name === 'E2EMarkerPlugin') plugin.apply(compiler);
  }
  assert.deepEqual(emitted, [E2E_MARKER_FILE], 'the marker name is the one package-store checks');
  assert.ok(!prod.plugins.some((p) => p.constructor.name === 'E2EMarkerPlugin'), 'a production build carries no marker');
});

test('the extension carries the licence text of every package bundled into it', () => {
  const configure = createRequire(import.meta.url)('../webpack.config.js');
  const copy = configure({}, { mode: 'production' }).plugins.find((plugin) => Array.isArray(plugin.patterns));
  const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  const fromModules = copy.patterns.map(({ from }) => from).filter((from) => from.startsWith('node_modules/')).map((from) => from.slice('node_modules/'.length));
  const licensed = new Set(fromModules.filter((from) => from.endsWith('/LICENSE')).map(packageOf));

  // Bundled: what src/ imports, files copied out of node_modules (the font), and the two tools whose own output ships.
  const bundled = new Set(['tailwindcss', 'webpack', ...fromModules.filter((from) => !from.endsWith('/LICENSE')).map(packageOf)]);
  for (const file of fs.readdirSync(path.join(repo, 'src'), { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = fs.readFileSync(path.join(repo, 'src', file), 'utf8');
    for (const [, spec] of source.matchAll(/^\s*(?:import|export)\b(?:[^'"`;]*\bfrom)?\s*['"]([^'"\s.][^'"\s]*)['"]/gm)) bundled.add(packageOf(spec));
  }
  assert.ok(bundled.has('preact') && bundled.has('lucide-preact'), 'the scan of src/ found the known imports');
  assert.deepEqual([...bundled].filter((name) => !licensed.has(name)), [], 'add these to BUNDLED_PACKAGES in webpack.config.js');
});
