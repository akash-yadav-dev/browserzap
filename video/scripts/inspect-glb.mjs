import { readFile } from 'node:fs/promises';
import path from 'node:path';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/inspect-glb.mjs <file.glb>');
  process.exit(1);
}

const buf = await readFile(path.resolve(file));

const magic = buf.readUInt32LE(0);
if (magic !== 0x46546c67) throw new Error('not a GLB (bad magic)');
const version = buf.readUInt32LE(4);
const totalLength = buf.readUInt32LE(8);

let offset = 12;
let json = null;
const chunks = [];
while (offset < totalLength) {
  const chunkLength = buf.readUInt32LE(offset);
  const chunkType = buf.readUInt32LE(offset + 4);
  const start = offset + 8;
  chunks.push({
    type:
      chunkType === 0x4e4f534a ? 'JSON' : chunkType === 0x004e4942 ? 'BIN' : `0x${chunkType.toString(16)}`,
    length: chunkLength,
  });
  if (chunkType === 0x4e4f534a) {
    json = JSON.parse(buf.subarray(start, start + chunkLength).toString('utf8'));
  }
  offset = start + chunkLength + ((4 - (chunkLength % 4)) % 4);
}

const g = json;
const triCount = (meshIndex) => {
  const mesh = g.meshes[meshIndex];
  let tris = 0;
  for (const prim of mesh.primitives ?? []) {
    const mode = prim.mode ?? 4;
    if (mode !== 4) continue;
    const count = prim.indices != null ? g.accessors[prim.indices].count : g.accessors[prim.attributes.POSITION].count;
    tris += count / 3;
  }
  return tris;
};

let tris = 0;
for (let i = 0; i < (g.meshes?.length ?? 0); i++) tris += triCount(i);

const acc = (i) => g.accessors[i];

console.log(`file            ${path.basename(file)}  (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
console.log(`glTF version    ${version}  generator: ${g.asset?.generator ?? 'unknown'}`);
console.log(`chunks          ${chunks.map((c) => `${c.type}:${(c.length / 1024).toFixed(0)}k`).join('  ')}`);
console.log('');
console.log(`scenes          ${g.scenes?.length ?? 0}`);
console.log(`nodes           ${g.nodes?.length ?? 0}`);
console.log(`meshes          ${g.meshes?.length ?? 0}`);
console.log(`triangles       ${Math.round(tris).toLocaleString()}`);
console.log(`materials       ${g.materials?.length ?? 0}`);
console.log(`textures        ${g.textures?.length ?? 0}   images: ${g.images?.length ?? 0}`);
for (const [i, img] of (g.images ?? []).entries()) {
  const bv = g.bufferViews?.[img.bufferView];
  if (bv) console.log(`  image[${i}]     ${img.mimeType ?? '?'}  ${(bv.byteLength / 1024).toFixed(0)} KiB`);
}

console.log('');
if (!g.skins?.length) {
  console.log('skins           NONE  <-- not rigged');
} else {
  for (const [i, skin] of g.skins.entries()) {
    console.log(`skin[${i}]        ${skin.joints.length} joints  skeleton: ${skin.skeleton != null ? g.nodes[skin.skeleton].name : '-'}`);
    console.log(`  joints        ${skin.joints.slice(0, 12).map((j) => g.nodes[j].name).join(', ')}${skin.joints.length > 12 ? ', ...' : ''}`);
  }
}

console.log('');
if (!g.animations?.length) {
  console.log('animations      NONE');
} else {
  for (const [i, anim] of g.animations.entries()) {
    let min = Infinity;
    let max = -Infinity;
    for (const s of anim.samplers) {
      const a = acc(s.input);
      if (a.min?.[0] != null) min = Math.min(min, a.min[0]);
      if (a.max?.[0] != null) max = Math.max(max, a.max[0]);
    }
    const dur = max - min;
    console.log(
      `anim[${i}]        "${anim.name}"  ${anim.channels.length} channels  ${dur.toFixed(3)}s`,
    );
  }
}

console.log('');
const nodeNames = (g.nodes ?? []).map((n) => n.name).filter(Boolean);
console.log(`all nodes       ${nodeNames.join(', ')}`);

console.log('');
for (const [i, mesh] of (g.meshes ?? []).entries()) {
  const prim = mesh.primitives[0];
  const attrs = Object.keys(prim.attributes);
  console.log(`mesh[${i}]        "${mesh.name ?? ''}" attrs: ${attrs.join(', ')}`);
  console.log(`  skinned     ${attrs.includes('JOINTS_0') && attrs.includes('WEIGHTS_0') ? 'YES' : 'NO'}`);
  const pos = acc(prim.attributes.POSITION);
  if (pos.min && pos.max) {
    console.log(
      `  bounds      x ${pos.min[0].toFixed(2)}..${pos.max[0].toFixed(2)}  y ${pos.min[1].toFixed(2)}..${pos.max[1].toFixed(2)}  z ${pos.min[2].toFixed(2)}..${pos.max[2].toFixed(2)}`,
    );
    console.log(`  height      ${(pos.max[1] - pos.min[1]).toFixed(2)} m`);
  }
}
