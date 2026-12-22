import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'public', 'assets');

const ASSETS = [
  {
    file: 'samurai-rigged.glb',
    url: 'https://grab3d.com/dl/samurai-rigged/samurai-rigged.glb',
    source: 'https://grab3d.com/models/characters/samurai/',
    licence: 'CC0 1.0 (public domain)',
  },
];

await mkdir(DIR, { recursive: true });

for (const asset of ASSETS) {
  process.stdout.write(`fetching ${asset.file} ... `);
  const res = await fetch(asset.url, {
    headers: { 'user-agent': 'browserzap-teaser/1.0' },
  });
  if (!res.ok) {
    throw new Error(`${asset.url} -> HTTP ${res.status} ${res.statusText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const dest = path.join(DIR, asset.file);
  await writeFile(dest, buf);
  const sha = createHash('sha256').update(buf).digest('hex');
  console.log(`${(buf.length / 1024 / 1024).toFixed(1)} MB`);
  console.log(`  path     ${path.relative(ROOT, dest)}`);
  console.log(`  sha256   ${sha}`);
  console.log(`  source   ${asset.source}`);
  console.log(`  licence  ${asset.licence}`);
}
