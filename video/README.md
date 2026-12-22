# Teaser video

The BrowserZap "coming soon" teaser: a ronin walks out of the rain toward a colossal
browser window that says it can't be done, cuts it, and the product is revealed.

Rendered locally with [Remotion](https://remotion.dev) + three.js. No cloud render, no
stock footage, no sample library.

```
cd video
npm install
npm run assets      # fetch the CC0 character (gitignored)
npm run audio       # synthesise every sound (gitignored)
npm run studio      # scrub the timeline at localhost:3000
npm run render      # all three cuts -> out/
```

## Cuts

| Composition | Size | Length | Use |
|---|---|---|---|
| `Teaser16x9` | 1920×1080 | 15.00 s | YouTube, site |
| `TeaserVertical` | 1080×1920 | 15.00 s | X, Shorts, Reels |
| `Short16x9` | 1920×1080 | 10.00 s | X autoplay |

`npm run render` writes the three MP4s plus `browserzap-poster.png` (the reveal frame)
to `out/`. Outputs and generated assets are gitignored — see `.gitignore`.

## How it is put together

```
src/
  beats.ts        every timestamp, in seconds — the single source of timing truth
  Teaser.tsx      the shot: camera, atmosphere, the wall, the shatter, the overlays
  scene/
    wallTexture.ts   glass + lettering drawn to two aligned canvases
    GlassWall.tsx    the intact pane (reveal wipe, etch wipe, glow)
    Shards.tsx       180 jittered shards, closed-form motion, one draw call
    Samurai.tsx      the GLB, posed from a frame number
    Rain.tsx         GPU points with a shader-driven fall
    materials.ts     fresnel rim material
  overlay/        Title, grain + vignette
  audio/Score.tsx stems placed against the beat map
scripts/
  build-audio.mjs   synthesises WAVs with maths only
  render-all.mjs    render + loudness-normalise + poster
```

Two extra cuts exist as constants in `beats.ts` (`HERO`, `SHORT`). Changing a beat
changes picture and sound together, because every animation is expressed relative to
a beat boundary rather than hard-coded frames.

## What made this work (and what broke first)

- **`Config.setChromiumOpenGlRenderer('angle')`** in `remotion.config.ts`. Without it,
  three.js renders black frames headless. This is the first thing to check.
- **No `useFrame`, ever.** `ThreeCanvas` forces `frameloop: 'never'`; every value comes
  from `useCurrentFrame()`. Randomness is seeded (`mulberry32`) so two renders of the
  same range are identical.
- **The skeleton is posed during render**, not in an effect: `mixer.setTime(clipTime)`.
  Children commit before the parent canvas calls `advance()`, so the capture always
  sees the posed mesh.
- **Assets are gated before the canvas mounts** (`lib/AssetGate.tsx`). Releasing the
  `delayRender` handle in the same microtask as `setState` lets the capture win the
  race and renders an empty scene — so it releases two animation frames later.
- **`staticFile()` returns `/public/...`** in this setup. Resolve it once at the
  boundary and pass the resolved URL down; mixing resolved and raw paths silently
  404s and the failure looks like "the model didn't load".
- **No post-processing pass.** Bloom is additive geometry, depth is fog, grain and
  vignette are CSS. A second WebGL pass is the most fragile thing to add headless.
- **No `MeshPhysicalMaterial` transmission** for the glass — it needs a per-frame
  render target. Backlit transparency plus an emissive border reads better and costs
  nothing.

## Audio

`scripts/build-audio.mjs` generates everything from oscillators and filtered noise:
rain bed with a droplet field, rolling thunder, sub drone, taiko, sword slice (FM shing
after a reverse whoosh), glass break (crack, grains, air rush, tinkle tail, sub drop),
riser and a title boom. Output is 48 kHz / 16-bit stereo.

`render-all.mjs` then normalises every cut to **−14 LUFS integrated, −1.0 dBTP**, which
is what X and YouTube expect, so neither platform squashes the mix.

The two frames of silence before the strike are **structural**: the rain bed is two
separate `<Sequence>`s that stop and restart, so the gap can never drift.

## Assets and licences

See `THIRD_PARTY_ASSETS.md`. The character is CC0; the model binary is deliberately not
committed.
