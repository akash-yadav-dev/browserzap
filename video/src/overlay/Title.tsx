import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import { COPY } from '../beats';
import { FONT } from '../theme';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);

export type TitleProps = {
  seconds: number;
  payoffAt: number;
  brandAt: number;
  lockupAt: number;
  taglineAt: number;
  chipAt: number;
  fadeAt: number;
  duration: number;
  vertical: boolean;
};

export const Title: React.FC<TitleProps> = ({
  seconds,
  payoffAt,
  brandAt,
  lockupAt,
  taglineAt,
  chipAt,
  fadeAt,
  duration,
  vertical,
}) => {
  const payoffIn = seconds >= payoffAt;
  const settle = clamp01((seconds - payoffAt) / 0.24);

  const lockIn = easeOut((seconds - lockupAt) / 0.45);
  const tagIn = easeOut((seconds - taglineAt) / 0.45);
  const chipIn = easeOut((seconds - chipAt) / 0.4);

  const fade = clamp01((seconds - fadeAt) / Math.max(0.01, duration - fadeAt));
  const globalFade = 1 - fade;

  const lift = easeOut((seconds - brandAt) / 0.5) * (vertical ? 120 : 96);

  const scale = vertical ? 1.35 : 1;

  return (
    <AbsoluteFill
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        opacity: globalFade,
        fontFamily: FONT.sans,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          transform: `translateY(${-lift * 0.5}px)`,
        }}
      >
        <div
          style={{
            fontFamily: FONT.serif,
            fontWeight: 480,
            fontSize: 252 * scale,
            lineHeight: 1,
            letterSpacing: '-0.035em',
            color: '#FAFAFA',
            opacity: payoffIn ? 1 : 0,
            transform: `translateY(${(1 - settle) * 18}px) scale(${1.05 - settle * 0.05})`,
            transformOrigin: 'center',
          }}
        >
          {COPY.payoff}
        </div>

        <div
          style={{
            marginTop: 54 * scale,
            display: 'flex',
            alignItems: 'center',
            gap: 18 * scale,
            opacity: lockIn,
            transform: `translateY(${(1 - lockIn) * 12}px)`,
          }}
        >
          <Img
            src={staticFile('brand/logo-white.svg')}
            style={{ width: 62 * scale, height: 62 * scale }}
          />
          <div
            style={{
              fontFamily: FONT.sans,
              fontWeight: 600,
              fontSize: 58 * scale,
              letterSpacing: '-0.02em',
              color: '#FAFAFA',
            }}
          >
            {COPY.wordmark}
          </div>
        </div>

        <div
          style={{
            marginTop: 26 * scale,
            fontSize: 30 * scale,
            fontWeight: 400,
            letterSpacing: '-0.01em',
            color: 'rgba(250,250,250,0.72)',
            opacity: tagIn,
            transform: `translateY(${(1 - tagIn) * 10}px)`,
            textAlign: 'center',
            maxWidth: 1100,
          }}
        >
          {COPY.tagline}
        </div>

        <div
          style={{
            marginTop: 40 * scale,
            display: 'flex',
            alignItems: 'center',
            gap: 14 * scale,
            opacity: chipIn,
          }}
        >
          <span
            style={{
              width: 9 * scale,
              height: 9 * scale,
              borderRadius: 999,
              backgroundColor: '#FBBF24',
              display: 'inline-block',
            }}
          />
          <span
            style={{
              fontFamily: FONT.mono,
              fontSize: 21 * scale,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: 'rgba(250,250,250,0.62)',
            }}
          >
            {COPY.chip}
          </span>
          <span
            style={{
              fontFamily: FONT.mono,
              fontSize: 21 * scale,
              letterSpacing: '0.06em',
              color: 'rgba(250,250,250,0.42)',
            }}
          >
            {COPY.site}
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
