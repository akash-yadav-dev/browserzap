import React, { useEffect, useState } from 'react';

export const BRAND = {
  ink: '#0A0A0A',
  paper: '#FAFAFA',
  accent: '#3F5FE8',
  accentDark: '#8EA2FF',
  mark: '#FFF1C2',
  warn: '#B45309',
  warnDark: '#FBBF24',
} as const;

export const FONT = {
  sans: 'Inter',
  serif: 'Newsreader',
  mono: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
} as const;

const faces = [
  { family: 'Inter', url: 'fonts/inter.woff2', weight: '100 900' },
  { family: 'Newsreader', url: 'fonts/newsreader.woff2', weight: '200 800' },
];

let loaded = false;

export const useBrandFonts = (staticFile: (p: string) => string): boolean => {
  const [ready, setReady] = useState(loaded);

  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    Promise.all(
      faces.map(async (f) => {
        const face = new FontFace(f.family, `url(${staticFile(f.url)}) format('woff2')`, {
          weight: f.weight,
        });
        const result = await face.load();
        document.fonts.add(result);
      }),
    )
      .then(() => {
        loaded = true;
        if (!cancelled) setReady(true);
      })
      .catch((err) => {
        console.error('[fonts] failed to load', err);
        loaded = true;
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [staticFile]);

  return ready;
};
