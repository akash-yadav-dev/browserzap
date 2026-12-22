import React, { useMemo } from 'react';
import * as THREE from 'three';
import { WALL } from './wallTexture';

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uGlass;
  uniform sampler2D uText;
  uniform float uReveal;
  uniform float uTextReveal;
  uniform float uOpacity;
  uniform float uGlow;

  varying vec2 vUv;

  void main() {
    vec4 glass = texture2D(uGlass, vUv);
    vec4 text = texture2D(uText, vUv);

    float glassMask = smoothstep(uReveal + 0.04, uReveal - 0.04, vUv.x);
    float textMask = smoothstep(uTextReveal + 0.02, uTextReveal - 0.02, vUv.x);
    float edge = exp(-pow((vUv.x - uTextReveal) / 0.012, 2.0)) * uGlow;

    vec3 col = glass.rgb * glassMask + text.rgb * textMask;
    col += vec3(0.62, 0.82, 1.0) * edge;

    float a = max(glass.a * glassMask, text.a * textMask);
    a = clamp(a * uOpacity + edge * 0.45 * uOpacity, 0.0, 1.0);
    if (a < 0.003) discard;

    gl_FragColor = vec4(col, a);
  }
`;

export type GlassWallProps = {
  glassMap: THREE.Texture;
  textMap: THREE.Texture;
  reveal: number;
  textReveal: number;
  opacity: number;
  glow: number;
  position?: [number, number, number];
  visible?: boolean;
};

export const GlassWall: React.FC<GlassWallProps> = ({
  glassMap,
  textMap,
  reveal,
  textReveal,
  opacity,
  glow,
  position = [0, WALL.height / 2, WALL.z],
  visible = true,
}) => {
  const uniforms = useMemo(
    () => ({
      uGlass: { value: glassMap },
      uText: { value: textMap },
      uReveal: { value: 0 },
      uTextReveal: { value: 0 },
      uOpacity: { value: 0 },
      uGlow: { value: 0 },
    }),
    [glassMap, textMap],
  );

  uniforms.uReveal.value = reveal;
  uniforms.uTextReveal.value = textReveal;
  uniforms.uOpacity.value = opacity;
  uniforms.uGlow.value = glow;

  return (
    <mesh position={position} visible={visible} renderOrder={2}>
      <planeGeometry args={[WALL.width, WALL.height]} />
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
