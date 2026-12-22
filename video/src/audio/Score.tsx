import React from 'react';
import { AbsoluteFill, Audio, Sequence, staticFile, useVideoConfig } from 'remotion';
import type { BeatMap } from '../beats';

const f = (seconds: number, fps: number) => Math.max(0, Math.round(seconds * fps));

/**
 * Stems are individual synthesised WAVs. The two-frame silence before the strike
 * is structural (the rain bed simply stops and restarts) rather than automated,
 * so it can never drift out of sync.
 */
export const Score: React.FC<{ beats: BeatMap }> = ({ beats }) => {
  const { fps, durationInFrames } = useVideoConfig();

  const rainA = f(0, fps);
  const rainAEnd = f(beats.silenceAt, fps);
  const rainB = f(beats.flashAt, fps);

  const droneEnd = f(beats.whiteAt, fps);
  const riserAt = f(beats.whiteAt - 1.6, fps);

  return (
    <AbsoluteFill>
      <Sequence from={rainA} durationInFrames={Math.max(1, rainAEnd - rainA)}>
        <Audio src={staticFile('audio/rain.wav')} volume={0.5} />
      </Sequence>

      <Sequence
        from={rainB}
        durationInFrames={Math.max(1, durationInFrames - rainB)}
      >
        <Audio src={staticFile('audio/rain.wav')} volume={0.38} />
      </Sequence>

      <Sequence from={0} durationInFrames={Math.max(1, droneEnd)}>
        <Audio src={staticFile('audio/drone.wav')} volume={0.44} />
      </Sequence>

      <Sequence from={f(0.2, fps)} durationInFrames={f(4.0, fps)}>
        <Audio src={staticFile('audio/footsteps.wav')} volume={0.3} />
      </Sequence>

      <Sequence from={f(beats.stopAt - 0.7, fps)} durationInFrames={f(4.5, fps)}>
        <Audio src={staticFile('audio/thunder.wav')} volume={0.55} />
      </Sequence>

      <Sequence from={f(beats.wallInAt + 0.55, fps)} durationInFrames={f(1.2, fps)}>
        <Audio src={staticFile('audio/taiko.wav')} volume={0.5} />
      </Sequence>

      <Sequence from={f(beats.flashAt, fps)} durationInFrames={f(0.6, fps)}>
        <Audio src={staticFile('audio/slice.wav')} volume={0.95} />
      </Sequence>

      <Sequence from={f(beats.shatterAt, fps)} durationInFrames={f(2.8, fps)}>
        <Audio src={staticFile('audio/glass.wav')} volume={0.85} />
      </Sequence>

      <Sequence from={riserAt} durationInFrames={f(1.6, fps)}>
        <Audio src={staticFile('audio/riser.wav')} volume={0.4} />
      </Sequence>

      <Sequence from={f(beats.payoffAt, fps)} durationInFrames={f(2.6, fps)}>
        <Audio src={staticFile('audio/boom.wav')} volume={0.8} />
      </Sequence>
    </AbsoluteFill>
  );
};
