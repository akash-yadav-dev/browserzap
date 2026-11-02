#!/usr/bin/env node
/**
 * Builds the zip uploaded to the Chrome Web Store from `extension/`.
 *
 *   node scripts/package-store.mjs [--out <file.zip>]
 *
 * The store signs the extension itself and refuses a manifest that carries a
 * `key`, so the store build is the unpacked build minus `key`. The unpacked
 * build keeps its key: that is what gives Load-unpacked users a stable id
 * (bridge-server/extension-id.js, docs/RELEASE.md §3b).
 *
 * Checks before writing: manifest.json is at the zip root, its version equals
 * package.json, and there are no source maps. The zip is written with Node's
 * zlib (no zip tool needed), entries sorted and dated 1980-01-01 so the same
 * build gives the same bytes.
 *
 * Since 0.7.0 a `<zip>.sha256` file is written next to the zip, in sha256sum
 * format (`<hex>  <file name>\n`). The zip is reproducible, so the artifact
 * from `.github/workflows/store-package.yml` and the one `release.yml` builds
 * from the same commit carry the same hash (WP10): a download that does not
 * match is a different build, and must not be uploaded.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { E2E_MARKER_FILE, hasE2EMarker } = createRequire(import.meta.url)('./e2e-build.cjs');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** One sha256sum line: the lowercase hash, two spaces, the file name, a newline. */
export function sha256Line(data, fileName) {
  return `${crypto.createHash('sha256').update(data).digest('hex')}  ${fileName}\n`;
}

/** The store manifest: the unpacked manifest without `key`. */
export function storeManifest(manifest) {
  const { key: _key, ...rest } = manifest;
  return rest;
}

function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** A zip archive of `files` ({ name, data }[]), deflated, with fixed timestamps. */
export function zip(files) {
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);         // version needed
    local.writeUInt16LE(0x0800, 6);     // UTF-8 names
    local.writeUInt16LE(8, 8);          // deflate
    local.writeUInt16LE(0, 10);         // time
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, deflated);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);       // version made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + deflated.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** Read `extension/`, check it and return the files for the store zip. */
export function storeFiles(extensionDir, expectedVersion) {
  const manifestFile = path.join(extensionDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error(`${manifestFile} not found. Run "npm run build" first.`);
  // The E2E build runs the three long timers at 2–3 s (dist/chrome-e2e, then
  // extension-e2e). Shipping it would make a release detach the debugger, trim
  // tabs and drop sessions almost immediately, so it is refused by name.
  if (hasE2EMarker(extensionDir)) {
    throw new Error(
      `${E2E_MARKER_FILE} is present: this is the E2E build (npm run build:e2e), not a release. ` +
        'Run "npm run build" and package extension/.',
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.version !== expectedVersion) {
    throw new Error(`extension/manifest.json is ${manifest.version}, package.json is ${expectedVersion}. Run "npm run build".`);
  }
  const names = listFiles(extensionDir).filter((name) => name !== 'manifest.json').sort();
  const maps = names.filter((name) => name.endsWith('.map'));
  if (maps.length) throw new Error(`source maps must not ship: ${maps.join(', ')}`);
  return [
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(storeManifest(manifest), null, 2)}\n`) },
    ...names.map((name) => ({ name, data: fs.readFileSync(path.join(extensionDir, name)) })),
  ];
}

// Compare real paths: on macOS the temp folder is a symlink (/var → /private/var), and
// a plain comparison silently skipped the build there.
const realPath = (file) => { try { return fs.realpathSync(file); } catch { return path.resolve(file); } };
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex > 0 ? path.resolve(process.argv[outIndex + 1]) : path.join(root, `browserzap-extension-${version}.zip`);
  try {
    const files = storeFiles(path.join(root, 'extension'), version);
    const bytes = zip(files);
    const name = path.basename(out);
    const line = sha256Line(bytes, name);
    fs.writeFileSync(out, bytes);
    // Next to the zip, never inside it: the store rejects unknown root files.
    fs.writeFileSync(`${out}.sha256`, line);
    process.stdout.write(`[package-store] ${out} — ${files.length} files, no manifest key, v${version}\n`);
    process.stdout.write(`[package-store] sha256 ${line.trimEnd()}\n`);
    process.stdout.write(`[package-store] written ${out}.sha256\n`);
  } catch (err) {
    process.stderr.write(`[package-store] ${err.message}\n`);
    process.exit(1);
  }
}
