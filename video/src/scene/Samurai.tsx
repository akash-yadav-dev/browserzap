import React, { useLayoutEffect, useMemo } from 'react';
import * as THREE from 'three';
import { getGltf } from '../lib/assets';
import { applyRimMaterial, type RimOptions } from './materials';

export type SamuraiProps = {
  /** Already-resolved static URL (pass through staticFile once, at the boundary). */
  url: string;
  /** Absolute time into the walk clip, in seconds. Posed from this, never a clock. */
  clipTime: number;
  clip?: string;
  position?: [number, number, number];
  rotationY?: number;
  /** Additive head tilt in radians on top of the clip pose. */
  headPitch?: number;
  /** Additive torso lean in radians. */
  torsoPitch?: number;
  rim?: RimOptions | null;
};

const findBone = (root: THREE.Object3D, name: string): THREE.Bone | null => {
  let found: THREE.Bone | null = null;
  root.traverse((o) => {
    if (!found && o instanceof THREE.Bone && o.name.toLowerCase() === name.toLowerCase()) {
      found = o;
    }
  });
  return found;
};

export const Samurai: React.FC<SamuraiProps> = ({
  url,
  clipTime,
  clip = 'walk',
  position = [0, 0, 0],
  rotationY = 0,
  headPitch = 0,
  torsoPitch = 0,
  rim = null,
}) => {
  const gltf = getGltf(url);
  const scene = gltf?.scene;

  const { mixer, neck, spine } = useMemo(() => {
    if (!scene || !gltf?.animations.length) return { mixer: null, neck: null, spine: null };

    const m = new THREE.AnimationMixer(scene);
    const found =
      gltf.animations.find((c) => c.name.toLowerCase() === clip.toLowerCase()) ??
      gltf.animations[0];
    m.clipAction(found).play();

    return {
      mixer: m,
      neck: findBone(scene, 'neck'),
      spine: findBone(scene, 'spine02') ?? findBone(scene, 'spine01'),
    };
  }, [scene, gltf, clip]);

  useLayoutEffect(() => {
    if (scene && rim) applyRimMaterial(scene, rim);
  }, [scene, rim]);

  // Posed during render, never in an effect: children commit before the parent
  // ThreeCanvas calls advance(), so the capture always sees the posed skeleton.
  if (mixer) {
    mixer.setTime(clipTime);
    if (neck && headPitch) neck.rotation.x += headPitch;
    if (spine && torsoPitch) spine.rotation.x += torsoPitch;
  }

  if (!scene) return null;

  return <primitive object={scene} position={position} rotation-y={rotationY} />;
};
