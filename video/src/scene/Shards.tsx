import React, { useMemo } from 'react';
import * as THREE from 'three';
import { mulberry32, smoothstep } from '../lib/math';
import { WALL } from './wallTexture';

/**
 * Warped clock for the shatter: full speed, then a bullet-time plateau, then back
 * to full speed. Integrated into a lookup table once so the motion stays smooth
 * (no derivative jump) and identical on every render.
 */
const WARP_DURATION = 4;
const WARP_STEP = 1 / 240;
const warpTable = (() => {
  const n = Math.ceil(WARP_DURATION / WARP_STEP);
  const out = new Float32Array(n + 1);
  let acc = 0;
  for (let i = 0; i <= n; i++) {
    const x = i * WARP_STEP;
    const speed = 1 - 0.82 * smoothstep(0.26, 0.44, x) + 0.82 * smoothstep(0.82, 1.04, x);
    out[i] = acc;
    acc += speed * WARP_STEP;
  }
  return out;
})();

export const warpTime = (x: number): number => {
  if (x <= 0) return 0;
  const idx = x / WARP_STEP;
  const i = Math.floor(idx);
  if (i >= warpTable.length - 1) return warpTable[warpTable.length - 1];
  const f = idx - i;
  return warpTable[i] * (1 - f) + warpTable[i + 1] * f;
};

const vertexShader = /* glsl */ `
  uniform float uT;
  uniform vec2 uImpact;
  uniform float uSpread;
  uniform float uGravity;
  uniform float uShear;

  attribute vec3 aCenter;
  attribute float aRand;

  varying vec2 vUv;
  varying float vFade;

  void main() {
    vUv = uv;

    float speed = uSpread * (0.5 + aRand * 1.1);
    vec2 delta = aCenter.xy - uImpact;
    vec2 dir = normalize(delta + vec2(0.0001, 0.0001));

    vec3 disp;
    disp.xy = dir * speed * uT;
    disp.z = (0.35 + aRand * 1.2) * uSpread * 2.0 * uT;
    disp.y -= 0.5 * uGravity * uT * uT;

    float ang = (aRand - 0.5) * 2.8 * uT;
    vec2 local = position.xy - aCenter.xy;
    float c = cos(ang);
    float s = sin(ang);
    vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    vec3 p = vec3(aCenter.xy + rotated, position.z) + disp;

    float shearZone = smoothstep(0.0, 0.25, uT) * (1.0 - smoothstep(0.6, 1.4, uT));
    p.x += sign(delta.y) * uShear * shearZone;

    vFade = 1.0 - smoothstep(2.3, 3.7, uT);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uMap;
  uniform sampler2D uTextMap;
  uniform vec2 uGrid;
  uniform float uOpacity;

  varying vec2 vUv;
  varying float vFade;

  void main() {
    vec4 glass = texture2D(uMap, vUv);
    vec4 text = texture2D(uTextMap, vUv);

    vec2 cell = fract(vUv * uGrid);
    float rim = smoothstep(0.022, 0.0, min(min(cell.x, 1.0 - cell.x), min(cell.y, 1.0 - cell.y)));

    vec3 col = glass.rgb * 2.4 + text.rgb * 1.15 + vec3(0.72, 0.86, 1.0) * rim * 0.5;
    float a = clamp((max(glass.a, text.a) * 0.95 + rim * 0.35) * uOpacity * vFade, 0.0, 1.0);
    if (a < 0.004) discard;
    gl_FragColor = vec4(col, a);
  }
`;

export type ShardsProps = {
  map: THREE.Texture;
  textMap: THREE.Texture;
  /** Seconds since the shatter. */
  elapsed: number;
  cols?: number;
  rows?: number;
  impact?: [number, number];
  spread?: number;
  gravity?: number;
  shear?: number;
  opacity?: number;
  position?: [number, number, number];
  seed?: number;
};

export const Shards: React.FC<ShardsProps> = ({
  map,
  textMap,
  elapsed,
  cols = 18,
  rows = 10,
  impact = [0, 1.5],
  spread = 3.2,
  gravity = 7.5,
  shear = 0.18,
  opacity = 1,
  position = [0, WALL.height / 2, WALL.z],
  seed = 20261029,
}) => {
  const geometry = useMemo(() => {
    const rand = mulberry32(seed);
    const w = WALL.width;
    const h = WALL.height;

    // Jittered grid: a perfectly regular mosaic reads as tiles, not broken glass.
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i <= cols; i++) {
      const base = -w / 2 + (w * i) / cols;
      const jitter = i === 0 || i === cols ? 0 : ((rand() - 0.5) * w) / cols * 0.46;
      xs.push(base + jitter);
    }
    for (let j = 0; j <= rows; j++) {
      const base = -h / 2 + (h * j) / rows;
      const jitter = j === 0 || j === rows ? 0 : ((rand() - 0.5) * h) / rows * 0.46;
      ys.push(base + jitter);
    }

    const positions: number[] = [];
    const uvs: number[] = [];
    const centers: number[] = [];
    const rands: number[] = [];
    const indices: number[] = [];

    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x0 = xs[i];
        const x1 = xs[i + 1];
        const y0 = ys[j];
        const y1 = ys[j + 1];
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;

        const u0 = (x0 + w / 2) / w;
        const u1 = (x1 + w / 2) / w;
        const v0 = (y0 + h / 2) / h;
        const v1 = (y1 + h / 2) / h;

        const base = positions.length / 3;
        positions.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0);
        uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);

        const r = rand();
        for (let k = 0; k < 4; k++) {
          centers.push(cx, cy, 0);
          rands.push(r);
        }

        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('aCenter', new THREE.Float32BufferAttribute(centers, 3));
    g.setAttribute('aRand', new THREE.Float32BufferAttribute(rands, 1));
    g.setIndex(indices);
    return g;
  }, [cols, rows, seed]);

  const uniforms = useMemo(
    () => ({
      uMap: { value: map },
      uTextMap: { value: textMap },
      uT: { value: 0 },
      uImpact: { value: new THREE.Vector2(impact[0], impact[1]) },
      uSpread: { value: spread },
      uGravity: { value: gravity },
      uShear: { value: shear },
      uGrid: { value: new THREE.Vector2(cols, rows) },
      uOpacity: { value: 1 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [map, textMap, cols, rows],
  );

  uniforms.uT.value = warpTime(elapsed);
  uniforms.uSpread.value = spread;
  uniforms.uGravity.value = gravity;
  uniforms.uShear.value = shear;
  uniforms.uOpacity.value = opacity;

  return (
    <mesh position={position} geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        side={THREE.DoubleSide}
        toneMapped={false}
      />
    </mesh>
  );
};
