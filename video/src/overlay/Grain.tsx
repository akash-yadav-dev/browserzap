import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { mulberry32 } from '../lib/math';

export const Grain: React.FC<{ opacity?: number }> = ({ opacity = 0.055 }) => {
  const frame = useCurrentFrame();
  const rand = mulberry32(9001 + frame * 7919);
  const x = Math.round(rand() * 400);
  const y = Math.round(rand() * 400);

  return (
    <>
      <AbsoluteFill
        style={{
          opacity,
          mixBlendMode: 'overlay',
          backgroundImage:
            "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='420' height='420'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' seed='7' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter><rect width='420' height='420' filter='url(%23n)'/></svg>\")",
          backgroundPosition: `${x}px ${y}px`,
        }}
      />
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(ellipse at 50% 48%, rgba(0,0,0,0) 38%, rgba(0,0,0,0.55) 82%, rgba(0,0,0,0.82) 100%)',
          opacity: 0.9,
        }}
      />
    </>
  );
};
