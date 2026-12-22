import { useEffect, useState } from 'react';
import { continueRender, delayRender } from 'remotion';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

const cache = new Map<string, Promise<GLTF>>();

const load = (url: string): Promise<GLTF> => {
  const existing = cache.get(url);
  if (existing) return existing;

  const promise = new Promise<GLTF>((resolve, reject) => {
    new GLTFLoader().load(url, resolve, undefined, reject);
  });
  cache.set(url, promise);
  return promise;
};

export const useGltf = (url: string): GLTF | null => {
  const [gltf, setGltf] = useState<GLTF | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = delayRender(`Loading ${url}`);

    load(url)
      .then((result) => {
        if (!cancelled) setGltf(result);
      })
      .catch((err) => {
        console.error(`[gltf] failed to load ${url}`, err);
      })
      .finally(() => {
        continueRender(handle);
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  return gltf;
};
