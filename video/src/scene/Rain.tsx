import React, { useMemo } from 'react';
import * as THREE from 'three';
import { mulberry32 } from '../lib/math';

const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uHeight;
  uniform float uSize;
  uniform float uWindX;
  uniform float uWindZ;

  attribute float aSpeed;
  attribute float aOffset;

  varying float vFade;

  void main() {
    vec3 p = position;

    float fall = uTime * aSpeed;
    float y = mod(p.y - fall, uHeight);
    p.y = y - uHeight * 0.5;

    float drift = (uHeight - y) / uHeight;
    p.x += fall * uWindX - drift * uWindX * uHeight * 0.35;
    p.z += fall * uWindZ;

    vFade = smoothstep(0.0, 2.5, y) * smoothstep(uHeight, uHeight * 0.7, y);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * (240.0 / max(0.001, -mv.z));
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;

  varying float vFade;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float streakX = smoothstep(0.5, 0.0, abs(c.x) * 16.0);
    float streakY = smoothstep(0.5, 0.0, abs(c.y));
    float a = streakX * streakY * vFade * uOpacity;
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

export type RainProps = {
  count?: number;
  seconds: number;
  width?: number;
  height?: number;
  depth?: number;
  speed?: number;
  size?: number;
  opacity?: number;
  wind?: [number, number];
  color?: string;
  seed?: number;
};

export const Rain: React.FC<RainProps> = ({
  count = 2600,
  seconds,
  width = 34,
  height = 16,
  depth = 70,
  speed = 9,
  size = 3.4,
  opacity = 0.5,
  wind = [0.006, 0.002],
  color = '#cfd8e3',
  seed = 1337,
}) => {
  const [positions, speeds, offsets] = useMemo(() => {
    const rand = mulberry32(seed);
    const pos = new Float32Array(count * 3);
    const spd = new Float32Array(count);
    const off = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (rand() - 0.5) * width;
      pos[i * 3 + 1] = rand() * height;
      pos[i * 3 + 2] = (rand() - 0.5) * depth;
      spd[i] = speed * (0.75 + rand() * 0.5);
      off[i] = rand() * height;
    }
    return [pos, spd, off];
  }, [count, width, height, depth, speed, seed]);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uHeight: { value: height },
      uSize: { value: size },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uWindX: { value: wind[0] },
      uWindZ: { value: wind[1] },
    }),
    [height, size, color, opacity, wind],
  );

  uniforms.uTime.value = seconds;

  return (
    <points frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aSpeed" args={[speeds, 1]} />
        <bufferAttribute attach="attributes-aOffset" args={[offsets, 1]} />
      </bufferGeometry>
      <shaderMaterial
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
};
