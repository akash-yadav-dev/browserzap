import * as THREE from 'three';

export type RimOptions = {
  base?: string;
  rim?: string;
  intensity?: number;
  power?: number;
};

/**
 * A MeshStandardMaterial with a fresnel rim added to its emissive term.
 *
 * This is what makes a 97%-black subject legible against a dark frame: the body
 * stays black and only the silhouette edge picks up light. Doing it in the
 * material (rather than with a second light) means it costs nothing, never
 * flickers, and is identical on every render.
 */
export const makeRimMaterial = ({
  base = '#05070a',
  rim = '#ffd9a8',
  intensity = 1.6,
  power = 3.2,
}: RimOptions = {}): THREE.MeshStandardMaterial => {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(base),
    roughness: 0.92,
    metalness: 0,
  });

  const rimColor = new THREE.Color(rim);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: rimColor };
    shader.uniforms.uRimIntensity = { value: intensity };
    shader.uniforms.uRimPower = { value: power };

    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        /* glsl */ `
        uniform vec3 uRimColor;
        uniform float uRimIntensity;
        uniform float uRimPower;
        void main() {
        `,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #include <emissivemap_fragment>
        float rimFacing = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));
        float rimAmount = pow(clamp(rimFacing, 0.0, 1.0), uRimPower);
        totalEmissiveRadiance += uRimColor * rimAmount * uRimIntensity;
        `,
      );
  };

  material.customProgramCacheKey = () => `rim-${intensity}-${power}-${rim}`;
  return material;
};

/** Applies the rim material to every mesh under root, preserving skinning. */
export const applyRimMaterial = (root: THREE.Object3D, options?: RimOptions) => {
  const material = makeRimMaterial(options);
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.frustumCulled = false;
    o.material = material;
  });
  return material;
};
