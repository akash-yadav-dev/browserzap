import React, { useMemo } from 'react';
import { AbsoluteFill, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ThreeCanvas } from '@remotion/three';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { BeatMap } from './beats';
import { SAMURAI_URL } from './lib/assets';
import { AssetGate } from './lib/AssetGate';
import { clamp01, easeInOutCubic, easeOutCubic, lerp, smoothstep } from './lib/math';
import { walkState } from './lib/walk';
import { GlassWall } from './scene/GlassWall';
import { Rain } from './scene/Rain';
import { Samurai } from './scene/Samurai';
import { Shards } from './scene/Shards';
import { WALL, createWallTextures } from './scene/wallTexture';
import { Grain } from './overlay/Grain';
import { Title } from './overlay/Title';
import { Score } from './audio/Score';

const CAM_START_Z = 1.2;
const CAM_END_Z = -2.6;
const SUBJECT_START_Z = -13.4;
const WALK_SPEED = 1.25;
const WALL_GLOW_OPACITY = 0.42;

const CameraRig: React.FC<{ y: number; z: number; lookY: number }> = ({ y, z, lookY }) => {
  const camera = useThree((s) => s.camera);
  camera.position.set(0, y, z);
  camera.lookAt(0, lookY, WALL.z);
  return null;
};

const groundGlowTexture = (() => {
  let cached: THREE.CanvasTexture | null = null;
  return () => {
    if (cached) return cached;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(128, 128, 4, 128, 128, 128);
    g.addColorStop(0, 'rgba(190, 214, 244, 0.55)');
    g.addColorStop(0.45, 'rgba(140, 170, 205, 0.18)');
    g.addColorStop(1, 'rgba(90, 120, 160, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    cached = new THREE.CanvasTexture(c);
    cached.needsUpdate = true;
    return cached;
  };
})();

const Stage: React.FC<{
  seconds: number;
  beats: BeatMap;
  vertical: boolean;
}> = ({ seconds, beats, vertical }) => {
  const { width, height } = useVideoConfig();

  const textures = useMemo(() => createWallTextures({ vertical }), [vertical]);
  const glowTex = useMemo(() => groundGlowTexture(), []);

  const camProgress = easeInOutCubic(clamp01(seconds / 7.4));
  const camZ = lerp(CAM_START_Z, CAM_END_Z, camProgress) - clamp01((seconds - beats.shatterAt) / 2.5) * 0.8;
  const camY = lerp(1.35, 1.85, camProgress);
  const lookY = lerp(1.7, vertical ? 9.4 : 8.4, easeOutCubic(clamp01((seconds - 2.4) / 5.0)));

  const walk = walkState(seconds, {
    stopAt: beats.stopAt,
    decel: beats.decel,
    clipDuration: 1,
    cadence: 1,
    speed: WALK_SPEED,
    freezePhase: 0.25,
    startDistance: 0,
  });

  const headUp = easeInOutCubic(clamp01((seconds - beats.headUpAt) / beats.headUpDur));

  const wallOpacity = smoothstep(beats.wallInAt, beats.wallInAt + 0.8, seconds);
  const reveal = clamp01((seconds - beats.wallInAt) / beats.wallInDur);
  const textReveal = clamp01((seconds - beats.lineInAt) / beats.lineInDur);

  const sinceShatter = seconds - beats.shatterAt;
  const broken = sinceShatter >= 0;
  const shardOpacity = 1 - smoothstep(3.2, 4.4, sinceShatter);

  const glowPulse =
    Math.exp(-Math.pow((seconds - (beats.lineInAt + beats.lineInDur)) / 0.22, 2)) * 1.1 + 0.25;

  return (
    <ThreeCanvas
      width={width}
      height={height}
      camera={{ fov: vertical ? 44 : 39, position: [0, 1.35, CAM_START_Z], near: 0.1, far: 240 }}
      style={{ position: 'absolute', inset: 0 }}
    >
      <CameraRig y={camY} z={camZ} lookY={lookY} />

      <color attach="background" args={['#070b12']} />
      <fogExp2 attach="fog" args={['#070b12', 0.023]} />

      <ambientLight intensity={0.05} color="#7f93b0" />

      {/* backlight from the pane */}
      <pointLight
        position={[0, 9, WALL.z + 2]}
        intensity={54}
        distance={80}
        decay={2}
        color="#cfe2ff"
      />

      {/* wet ground */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -20]}>
        <planeGeometry args={[260, 300]} />
        <meshStandardMaterial color="#03050a" roughness={0.72} metalness={0} />
      </mesh>

      {/* light pooling on the wet stone under the pane */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, WALL.z + 4]}>
        <planeGeometry args={[86, 86]} />
        <meshBasicMaterial
          map={glowTex}
          transparent
          opacity={0.13}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* the pane's glow, visible through the fog from the first frame */}
      <mesh position={[0, WALL.height / 2, WALL.z - 2]}>
        <planeGeometry args={[WALL.width * 1.5, WALL.height * 1.4]} />
        <meshBasicMaterial
          map={glowTex}
          transparent
          opacity={WALL_GLOW_OPACITY}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      <Samurai
        url={staticFile(SAMURAI_URL)}
        clipTime={walk.clipTime}
        position={[0, 0, SUBJECT_START_Z - walk.distance]}
        rotationY={Math.PI}
        headPitch={-0.42 * headUp}
        torsoPitch={-0.05 * headUp}
        rim={{ base: '#04060a', rim: '#cfe0f6', intensity: 0.38, power: 6.4 }}
      />

      <GlassWall
        glassMap={textures.glass}
        textMap={textures.text}
        reveal={reveal}
        textReveal={textReveal}
        opacity={wallOpacity}
        glow={glowPulse}
        visible={!broken}
      />

      {broken ? (
        <Shards
          map={textures.glass}
          textMap={textures.text}
          elapsed={sinceShatter}
          impact={[0, 2]}
          spread={1.5}
          gravity={4.2}
          shear={0.1}
          opacity={shardOpacity}
        />
      ) : null}

      <Rain seconds={seconds} count={2400} opacity={0.3} />
    </ThreeCanvas>
  );
};

export const Teaser: React.FC<{ beats: BeatMap }> = ({ beats }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const seconds = frame / fps;
  const vertical = height > width;

  const flood = smoothstep(beats.floodAt, beats.whiteAt, seconds);
  const floodOut = 1 - smoothstep(beats.whiteAt, beats.whiteAt + 0.34, seconds);
  const white = seconds < beats.whiteAt ? flood * 0.97 : 0.97 * floodOut;

  const sinceFlash = seconds - beats.flashAt;
  const flashOn = sinceFlash >= 0 && sinceFlash < 0.12;
  const flashT = flashOn ? sinceFlash / 0.12 : 1;

  const blackAt = smoothstep(beats.whiteAt + 0.2, beats.whiteAt + 0.42, seconds);
  const showTitle = seconds >= beats.whiteAt + 0.3;

  return (
    <AbsoluteFill style={{ backgroundColor: '#070b12' }}>
      <AssetGate glbs={[staticFile(SAMURAI_URL)]} fonts>
        <AbsoluteFill>
          <Stage seconds={seconds} beats={beats} vertical={vertical} />
        </AbsoluteFill>
      </AssetGate>

      {/* blown-out light through the break */}
      <AbsoluteFill style={{ backgroundColor: '#ffffff', opacity: white }} />

      {/* cut to black before the payoff */}
      <AbsoluteFill style={{ backgroundColor: '#03050a', opacity: blackAt }} />

      {/* the strike: one white streak, three frames */}
      {flashOn ? (
        <AbsoluteFill
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            opacity: 1 - flashT * 0.2,
            mixBlendMode: 'screen',
          }}
        >
          <div
            style={{
              width: '160%',
              height: 26 + flashT * 40,
              transform: 'rotate(-7deg)',
              background:
                'linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.85) 22%, #ffffff 50%, rgba(255,255,255,0.85) 78%, rgba(255,255,255,0) 100%)',
              filter: 'blur(2px)',
              boxShadow: '0 0 90px 24px rgba(200,225,255,0.55)',
            }}
          />
        </AbsoluteFill>
      ) : null}

      {showTitle ? (
        <Title
          seconds={seconds}
          payoffAt={beats.payoffAt}
          brandAt={beats.brandAt}
          lockupAt={beats.lockupAt}
          taglineAt={beats.taglineAt}
          chipAt={beats.chipAt}
          fadeAt={beats.fadeAt}
          duration={beats.duration}
          vertical={vertical}
        />
      ) : null}

      <Grain />

      <Score beats={beats} />
    </AbsoluteFill>
  );
};
