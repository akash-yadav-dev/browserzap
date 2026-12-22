import React, { useEffect, useRef, useState } from 'react';
import { continueRender, delayRender, staticFile } from 'remotion';
import { preloadFonts, preloadGltf } from './assets';

export type AssetSpec = {
  glbs?: string[];
  fonts?: boolean;
};

/**
 * Holds the frame open until every asset is decoded AND React has committed the
 * tree that uses it. Releasing the handle in the same microtask as setState lets
 * the capture win the race, which renders an empty scene — so we release two
 * animation frames later.
 */
export const useAssetsReady = ({ glbs = [], fonts = false }: AssetSpec): boolean => {
  const [handle] = useState(() => delayRender(`Loading assets (${glbs.length} glb, fonts=${fonts})`));
  const [ready, setReady] = useState(false);
  const released = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const jobs: Promise<unknown>[] = glbs.map(preloadGltf);
    if (fonts) jobs.push(preloadFonts(staticFile));

    Promise.all(jobs)
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err) => {
        console.error('[assets] preload failed', err);
        if (!cancelled) setReady(true);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready || released.current) return;
    released.current = true;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => continueRender(handle));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [ready, handle]);

  return ready;
};

export const AssetGate: React.FC<AssetSpec & { children: React.ReactNode }> = ({
  glbs,
  fonts,
  children,
}) => {
  const ready = useAssetsReady({ glbs, fonts });
  if (!ready) return null;
  return <>{children}</>;
};
