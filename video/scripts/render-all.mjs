/**
 * Renders every cut and normalises loudness for X / YouTube.
 * Requires ffmpeg on PATH (already a requirement of the root project).
 *
 *   node scripts/render-all.mjs                # render everything
 *   node scripts/render-all.mjs --encode-only  # re-encode from *.source.mp4
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'out');
const ENCODE_ONLY = process.argv.includes('--encode-only');

const CUTS = [
  { id: 'Teaser16x9', file: 'browserzap-teaser-16x9.mp4' },
  { id: 'TeaserVertical', file: 'browserzap-teaser-9x16.mp4' },
  { id: 'Short16x9', file: 'browserzap-teaser-10s.mp4' },
];

const run = (cmd, args) => {
  // shell:true so npx.cmd resolves on Windows
  execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: true });
};

const TARGET = 'loudnorm=I=-14:TP=-1:LRA=11';

/** Two-pass loudness: single-pass loudnorm dynamically misses the target. */
const measure = (input) => {
  const res = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', input, '-af', `${TARGET}:print_format=json`, '-f', 'null', '-'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const json = res.stderr.match(/\{[\s\S]*?\}/g);
  if (!json) throw new Error('loudnorm: could not parse measurement');
  return JSON.parse(json[json.length - 1]);
};

const encode = async (input, output) => {
  console.log(`\n[loudnorm] ${path.basename(output)}`);
  const m = measure(input);

  run('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-i',
    input,
    '-c:v',
    'copy',
    '-af',
    `${TARGET}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`,
    '-c:a',
    'aac',
    '-b:a',
    '320k',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    output,
  ]);

  const check = measure(output);
  console.log(
    `  in  ${m.input_i} LUFS / ${m.input_tp} dBTP  ->  out ${check.input_i} LUFS / ${check.input_tp} dBTP`,
  );

  const s = await stat(output);
  console.log(`  ${(s.size / 1024 / 1024).toFixed(1)} MB`);
};

await mkdir(OUT, { recursive: true });

for (const cut of CUTS) {
  const source = path.join(OUT, `${cut.id}.source.mp4`);
  const raw = path.join(OUT, `${cut.id}.raw.mp4`);
  const final = path.join(OUT, cut.file);

  if (!ENCODE_ONLY) {
    console.log(`\n[render] ${cut.id}`);
    run('npx', [
      'remotion',
      'render',
      'src/index.ts',
      cut.id,
      path.relative(ROOT, raw),
      '--codec=h264',
      '--crf=16',
      '--concurrency=4',
    ]);
    await rename(raw, source);
  }

  await encode(source, final);
}

if (!ENCODE_ONLY) {
  console.log('\n[still] poster');
  run('npx', [
    'remotion',
    'still',
    'src/index.ts',
    'Teaser16x9',
    'out/browserzap-poster.png',
    '--frame=425',
  ]);
}

console.log('\ndone ->', path.relative(process.cwd(), OUT));
