/**
 * Chrome Web Store package (scripts/package-store.mjs) and the extension ids
 * the native host lets in. The store refuses a manifest `key`, so the store zip
 * must drop it while the unpacked build keeps it; the zip must open with
 * manifest.json at its root and the files byte-for-byte intact.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { storeManifest, storeFiles, zip } from '../scripts/package-store.mjs';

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

test('the native host lets in the unpacked build and, once set, the store build', () => {
  assert.equal(ids.ALLOWED_EXTENSION_IDS[0], ids.EXTENSION_ID);
  if (ids.STORE_EXTENSION_ID) {
    assert.match(ids.STORE_EXTENSION_ID, /^[a-p]{32}$/);
    assert.deepEqual(ids.ALLOWED_EXTENSION_IDS, [ids.EXTENSION_ID, ids.STORE_EXTENSION_ID]);
  } else {
    assert.deepEqual(ids.ALLOWED_EXTENSION_IDS, [ids.EXTENSION_ID]);
  }
  assert.deepEqual(ids.allowedOrigins(['aaaa', 'bbbb']), ['chrome-extension://aaaa/', 'chrome-extension://bbbb/']);
});
