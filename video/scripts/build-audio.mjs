/**
 * Synthesises every sound in the teaser. No samples, no downloads, no licences.
 * Output: public/audio/*.wav, 48 kHz / 16-bit stereo.
 *
 * Run: node scripts/build-audio.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SR = 48000;
const OUT = path.resolve(import.meta.dirname, '..', 'public', 'audio');

// ---------------------------------------------------------------- utilities

const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const noise = (rand) => rand() * 2 - 1;

const zeros = (seconds) => new Float32Array(Math.round(seconds * SR));

const biquad = (input, type, f0, Q = 0.707, gainDb = 0) => {
  const out = new Float32Array(input.length);
  const w0 = (2 * Math.PI * f0) / SR;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Q);
  let b0, b1, b2, a0, a1, a2;

  if (type === 'lowpass') {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }

  a0 = 1 + alpha;
  a1 = -2 * cos;
  a2 = 1 - alpha;

  const g = Math.pow(10, gainDb / 20);
  const nb0 = (b0 / a0) * g;
  const nb1 = (b1 / a0) * g;
  const nb2 = (b2 / a0) * g;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
};

/** Time-varying one-pole low-pass, for sweeps. */
const sweepLowpass = (input, fStart, fEnd) => {
  const out = new Float32Array(input.length);
  let y = 0;
  for (let i = 0; i < input.length; i++) {
    const x = i / (input.length - 1);
    const f = fStart * Math.pow(fEnd / fStart, x);
    const a = Math.exp((-2 * Math.PI * f) / SR);
    y = (1 - a) * input[i] + a * y;
    out[i] = y;
  }
  return out;
};

/** Time-varying band-pass approximation via lowpass minus lowpass. */
const sweepBand = (input, fStart, fEnd) => {
  const lo = sweepLowpass(input, fStart * 2, fEnd * 2);
  const hi = sweepLowpass(input, fStart, fEnd);
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = lo[i] - hi[i];
  return out;
};

const mix = (target, source, gain = 1, offsetSec = 0) => {
  const start = Math.round(offsetSec * SR);
  for (let i = 0; i < source.length; i++) {
    const j = start + i;
    if (j >= 0 && j < target.length) target[j] += source[i] * gain;
  }
};

const normalize = (channels, peak = 0.92) => {
  let max = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) max = Math.max(max, Math.abs(ch[i]));
  if (max < 1e-6) return channels;
  const g = peak / max;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= g;
  return channels;
};

/** Short, cheap Schroeder reverb (4 combs + 2 allpass). */
const reverb = (input, wet = 0.35) => {
  const combDelays = [0.0297, 0.0371, 0.0411, 0.0437].map((d) => Math.round(d * SR));
  const apDelays = [0.005, 0.0017].map((d) => Math.round(d * SR));
  const out = new Float32Array(input.length);
  const feedback = 0.79;

  for (const delay of combDelays) {
    const buf = new Float32Array(delay);
    let idx = 0;
    for (let i = 0; i < input.length; i++) {
      const y = buf[idx];
      buf[idx] = input[i] + y * feedback;
      out[i] += y * 0.25;
      idx = (idx + 1) % delay;
    }
  }

  for (const delay of apDelays) {
    const buf = new Float32Array(delay);
    let idx = 0;
    for (let i = 0; i < out.length; i++) {
      const bufOut = buf[idx];
      const y = out[i] + bufOut * -0.5;
      buf[idx] = y;
      out[i] = bufOut + y * 0.5;
      idx = (idx + 1) % delay;
    }
  }

  const mixed = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) mixed[i] = input[i] * (1 - wet) + out[i] * wet;
  return mixed;
};

const writeWav = async (name, channels) => {
  const numChannels = channels.length;
  const length = channels[0].length;
  const bytes = length * numChannels * 2;
  const buffer = Buffer.alloc(44 + bytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + bytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(SR, 24);
  buffer.writeUInt32LE(SR * numChannels * 2, 28);
  buffer.writeUInt16LE(numChannels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(bytes, 40);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      buffer.writeInt16LE(Math.round(v * 32767), offset);
      offset += 2;
    }
  }

  await writeFile(path.join(OUT, name), buffer);
  console.log(`  ${name.padEnd(14)} ${(buffer.length / 1024 / 1024).toFixed(2)} MB  ${(length / SR).toFixed(2)}s`);
};

// ---------------------------------------------------------------- generators

/** Continuous rain: filtered noise bed + a field of droplet transients. */
const makeRain = (seconds, seed) => {
  const rand = mulberry32(seed);
  const n = zeros(seconds);

  for (let i = 0; i < n.length; i++) n[i] = noise(rand);

  const bed = biquad(biquad(n, 'highpass', 320), 'lowpass', 7200);

  // droplet field: short decaying grains at random times
  const drops = zeros(seconds);
  const dropCount = Math.round(seconds * 240);
  for (let k = 0; k < dropCount; k++) {
    const at = Math.floor(rand() * (drops.length - 2000));
    const amp = 0.15 + rand() * 0.85;
    const len = 40 + Math.floor(rand() * 320);
    const freq = 1400 + rand() * 7000;
    const w = (2 * Math.PI * freq) / SR;
    for (let i = 0; i < len; i++) {
      const env = Math.exp((-i / len) * 7);
      drops[at + i] += Math.sin(w * i) * env * amp * 0.22;
    }
  }
  const dropFilt = biquad(drops, 'highpass', 900);

  const out = new Float32Array(n.length);
  for (let i = 0; i < n.length; i++) out[i] = bed[i] * 0.5 + dropFilt[i];

  // gentle swell so a 15 s bed doesn't feel static
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    out[i] *= 0.82 + 0.18 * Math.sin((2 * Math.PI * t) / 7.5);
  }

  // seamless-ish loop: crossfade the last 0.4 s into the head
  const fade = Math.round(0.4 * SR);
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out[i] = out[i] * w + out[out.length - fade + i] * (1 - w);
  }
  return out.slice(0, out.length - fade);
};

const makeDrone = (seconds, seed) => {
  const rand = mulberry32(seed);
  const out = zeros(seconds);
  const partials = [
    { f: 41.2, a: 0.5 },
    { f: 61.8, a: 0.32 },
    { f: 82.4, a: 0.16 },
    { f: 123.5, a: 0.08 },
  ];

  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    let v = 0;
    for (const p of partials) {
      const detune = 1 + Math.sin((2 * Math.PI * t) / 11 + p.f) * 0.0015;
      v += Math.sin(2 * Math.PI * p.f * detune * t) * p.a;
    }
    out[i] = v;
  }

  const air = zeros(seconds);
  for (let i = 0; i < air.length; i++) air[i] = noise(rand);
  const airFilt = biquad(biquad(air, 'highpass', 180), 'lowpass', 900);

  for (let i = 0; i < out.length; i++) out[i] = out[i] * 0.35 + airFilt[i] * 0.35;

  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const swell = Math.min(1, t / 3.5) * (1 - Math.max(0, (t - (seconds - 1.5)) / 1.5));
    out[i] *= swell;
  }
  return out;
};

const makeThunder = (seconds, seed) => {
  const rand = mulberry32(seed);
  const out = zeros(seconds);

  // the crack
  const crack = zeros(0.5);
  for (let i = 0; i < crack.length; i++) crack[i] = noise(rand);
  const crackFilt = biquad(crack, 'highpass', 900);
  for (let i = 0; i < crack.length; i++) {
    crackFilt[i] *= Math.exp((-i / SR) * 11);
  }
  mix(out, crackFilt, 0.5);

  // the rumble: low noise with a long swollen envelope
  const rumble = zeros(seconds);
  for (let i = 0; i < rumble.length; i++) rumble[i] = noise(rand);
  const rumbleFilt = biquad(biquad(rumble, 'lowpass', 160), 'lowpass', 220);
  for (let i = 0; i < rumbleFilt.length; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.12) * Math.exp(-t * 0.85) * (1 + 0.35 * Math.sin(t * 9));
    rumbleFilt[i] *= env;
  }
  mix(out, rumbleFilt, 1.5);

  // sub swell
  const sub = zeros(seconds);
  for (let i = 0; i < sub.length; i++) {
    const t = i / SR;
    const f = 44 * Math.pow(0.72, Math.min(1, t / 2.2));
    sub[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 0.6) * Math.min(1, t / 0.25);
  }
  mix(out, sub, 0.85);

  return reverb(normalize([out], 0.95)[0], 0.28);
};

const makeTaiko = (seconds = 1.2) => {
  const out = zeros(seconds);
  const rand = mulberry32(4242);

  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const f = 64 * Math.pow(0.55, Math.min(1, t / 0.25));
    out[i] += Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 3.4) * 1.1;
  }

  const hit = zeros(0.35);
  for (let i = 0; i < hit.length; i++) hit[i] = noise(rand);
  const hitFilt = biquad(hit, 'lowpass', 620);
  for (let i = 0; i < hitFilt.length; i++) hitFilt[i] *= Math.exp((-i / SR) * 16);
  mix(out, hitFilt, 0.65);

  return reverb(normalize([out], 0.9)[0], 0.22);
};

const makeSlice = (seconds = 0.6) => {
  const out = zeros(seconds);
  const rand = mulberry32(777);

  // pre-whoosh
  const whoosh = zeros(0.22);
  for (let i = 0; i < whoosh.length; i++) whoosh[i] = noise(rand);
  const whooshBand = sweepBand(whoosh, 700, 4200);
  for (let i = 0; i < whooshBand.length; i++) {
    const t = i / SR;
    whooshBand[i] *= Math.pow(Math.min(1, t / 0.2), 2.2);
  }
  mix(out, whooshBand, 1.1);

  // shing: FM metallic
  const shing = zeros(0.42);
  for (let i = 0; i < shing.length; i++) {
    const t = i / SR;
    const mod = Math.sin(2 * Math.PI * 3310 * t) * 2.4 * Math.exp(-t * 18);
    const carrier = Math.sin(2 * Math.PI * 2380 * t + mod);
    const env = Math.exp(-t * 13);
    shing[i] = carrier * env * 0.7;
  }
  mix(out, shing, 1.0, 0.14);

  // metallic ring tail
  const ring = zeros(0.42);
  for (let i = 0; i < ring.length; i++) {
    const t = i / SR;
    ring[i] =
      (Math.sin(2 * Math.PI * 5120 * t) * 0.5 + Math.sin(2 * Math.PI * 6830 * t) * 0.35) *
      Math.exp(-t * 9);
  }
  mix(out, ring, 0.35, 0.15);

  return normalize([out], 0.95)[0];
};

const makeGlass = (seconds = 2.8, seed = 31337) => {
  const rand = mulberry32(seed);
  const out = zeros(seconds);

  // crack
  const crack = zeros(0.08);
  for (let i = 0; i < crack.length; i++) crack[i] = noise(rand);
  for (let i = 0; i < crack.length; i++) crack[i] *= Math.exp((-i / SR) * 90);
  mix(out, crack, 1.2);

  // body thump
  const thump = zeros(0.5);
  for (let i = 0; i < thump.length; i++) {
    const t = i / SR;
    const f = 110 * Math.pow(0.5, Math.min(1, t / 0.3));
    thump[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 7) * 0.8;
  }
  mix(out, thump, 0.9);

  // air rush
  const rush = zeros(1.1);
  for (let i = 0; i < rush.length; i++) rush[i] = noise(rand);
  const rushBand = sweepBand(rush, 5000, 500);
  for (let i = 0; i < rushBand.length; i++) rushBand[i] *= Math.exp((-i / SR) * 2.4);
  mix(out, rushBand, 0.6);

  // tinkles: many short high grains, thinning out over time
  const grainCount = 460;
  for (let k = 0; k < grainCount; k++) {
    const at = Math.pow(rand(), 1.7) * (seconds - 0.35);
    const amp = (1 - at / seconds) * (0.25 + rand() * 0.75);
    const freq = 1800 + rand() * 8500;
    const len = Math.round((0.006 + rand() * 0.05) * SR);
    const w = (2 * Math.PI * freq) / SR;
    const grain = zeros(len / SR);
    for (let i = 0; i < grain.length; i++) {
      grain[i] = Math.sin(w * i) * Math.exp((-i / grain.length) * 5.5) * amp * 0.3;
    }
    mix(out, grain, 0.55, at);
  }

  // sub drop
  const sub = zeros(1.0);
  for (let i = 0; i < sub.length; i++) {
    const t = i / SR;
    const f = 78 * Math.pow(0.42, Math.min(1, t / 0.55));
    sub[i] = Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 4.2);
  }
  mix(out, sub, 1.0);

  return reverb(normalize([out], 0.95)[0], 0.2);
};

const makeBoom = (seconds = 2.6) => {
  const out = zeros(seconds);
  const rand = mulberry32(8888);

  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const f = 92 * Math.pow(0.36, Math.min(1, t / 0.45));
    out[i] += Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 3.1);
  }

  const hit = zeros(0.5);
  for (let i = 0; i < hit.length; i++) hit[i] = noise(rand);
  const hitFilt = biquad(hit, 'lowpass', 1400);
  for (let i = 0; i < hitFilt.length; i++) hitFilt[i] *= Math.exp((-i / SR) * 20);
  mix(out, hitFilt, 0.7);

  return reverb(normalize([out], 0.95)[0], 0.4);
};

const makeRiser = (seconds = 1.6) => {
  const rand = mulberry32(5555);
  const out = zeros(seconds);
  for (let i = 0; i < out.length; i++) out[i] = noise(rand);
  const band = sweepBand(out, 260, 7200);
  for (let i = 0; i < band.length; i++) {
    const t = i / SR;
    band[i] *= Math.pow(t / seconds, 2.1);
  }
  return normalize([band], 0.85)[0];
};

const makeFootsteps = (seconds = 4.2, seed = 2024) => {
  const rand = mulberry32(seed);
  const out = zeros(seconds);
  const times = [0.35, 1.1, 1.85, 2.6, 3.25];
  for (const at of times) {
    const len = 0.24;
    const step = zeros(len);
    for (let i = 0; i < step.length; i++) step[i] = noise(rand);
    const filt = biquad(step, 'lowpass', 900);
    for (let i = 0; i < filt.length; i++) {
      const t = i / SR;
      filt[i] *= Math.exp(-t * 26) * (1 + 0.5 * Math.sin(t * 60));
    }
    mix(out, filt, 0.5, at);
  }
  return normalize([out], 0.5)[0];
};

// ---------------------------------------------------------------- build

await mkdir(OUT, { recursive: true });
console.log('synthesising audio ->', path.relative(process.cwd(), OUT));

const rainL = makeRain(15, 101);
const rainR = makeRain(15, 202);
await writeWav('rain.wav', [normalize([rainL, rainR], 0.55)[0], normalize([rainL, rainR], 0.55)[1]]);

const drone = makeDrone(15, 303);
await writeWav('drone.wav', [drone, drone]);

const thunder = makeThunder(4.5, 404);
await writeWav('thunder.wav', [thunder, thunder]);

await writeWav('taiko.wav', [makeTaiko(), makeTaiko()]);
await writeWav('slice.wav', [makeSlice(), makeSlice()]);
await writeWav('glass.wav', [makeGlass(), makeGlass()]);
await writeWav('boom.wav', [makeBoom(), makeBoom()]);
await writeWav('riser.wav', [makeRiser(), makeRiser()]);
await writeWav('footsteps.wav', [makeFootsteps(), makeFootsteps()]);

console.log('done');
