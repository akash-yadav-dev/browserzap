import React from 'react';
import { Composition } from 'remotion';
import { HERO, SHORT } from './beats';
import { Teaser } from './Teaser';

const FPS = 30;

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Teaser16x9"
        component={Teaser}
        defaultProps={{ beats: HERO }}
        durationInFrames={Math.round(HERO.duration * FPS)}
        fps={FPS}
        width={1920}
        height={1080}
      />
      <Composition
        id="TeaserVertical"
        component={Teaser}
        defaultProps={{ beats: HERO }}
        durationInFrames={Math.round(HERO.duration * FPS)}
        fps={FPS}
        width={1080}
        height={1920}
      />
      <Composition
        id="Short16x9"
        component={Teaser}
        defaultProps={{ beats: SHORT }}
        durationInFrames={Math.round(SHORT.duration * FPS)}
        fps={FPS}
        width={1920}
        height={1080}
      />
    </>
  );
};
