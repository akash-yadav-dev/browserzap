import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

const cache = new Map<string, GLTF>();
const pending = new Map<string, Promise<GLTF>>();

export const preloadGltf = (url: string): Promise<GLTF> => {
  const done = cache.get(url);
  if (done) return Promise.resolve(done);

  let promise = pending.get(url);
  if (!promise) {
    promise = new Promise<GLTF>((resolve, reject) => {
      new GLTFLoader().load(url, resolve, undefined, reject);
    }).then((gltf) => {
      cache.set(url, gltf);
      return gltf;
    });
    pending.set(url, promise);
  }
  return promise;
};

/** Synchronous read. Only valid once AssetGate has released. */
export const getGltf = (url: string): GLTF | null => cache.get(url) ?? null;

export const SAMURAI_URL = 'assets/samurai-rigged.glb';

const FACE_SPECS = [
  { family: 'Inter', file: 'fonts/inter.woff2', weight: '100 900' },
  { family: 'Newsreader', file: 'fonts/newsreader.woff2', weight: '200 800' },
];

let fontsPromise: Promise<void> | null = null;

export const preloadFonts = (staticFile: (p: string) => string): Promise<void> => {
  if (fontsPromise) return fontsPromise;

  fontsPromise = Promise.all(
    FACE_SPECS.map(async (spec) => {
      const face = new FontFace(spec.family, `url(${staticFile(spec.file)}) format('woff2')`, {
        weight: spec.weight,
      });
      const loaded = await face.load();
      document.fonts.add(loaded);
    }),
  ).then(
    () => undefined,
    (err) => {
      console.error('[fonts] load failed', err);
      fontsPromise = null;
    },
  );

  return fontsPromise;
};
