# Third-party assets

Every non-original asset used by the teaser, with its licence and where it came
from. Nothing here ships inside the BrowserZap package; it is only used to render
video. Model binaries are **not committed** — run `npm run assets` to fetch them.

| Asset | Used for | Licence | Source | Fetched | SHA-256 |
|---|---|---|---|---|---|
| `samurai-rigged.glb` (295,015 tris, 54 joints, walk + run clips) | The ronin | **CC0 1.0** (public domain, no attribution required) | [grab3d.com/models/characters/samurai](https://grab3d.com/models/characters/samurai/) | 2026-10-29 | `9d7873cbde9425cb9ad664fb479eab679692fa6baca11bce3d686a40d722becf` |
| Inter Variable (`inter.woff2`) | Wordmark, tagline, wall line, mono chip | SIL Open Font License 1.1 | copied from `web/public/fonts/` (already in this repo) | — | — |
| Newsreader Variable (`newsreader.woff2`) | `IT CAN.` payoff | SIL Open Font License 1.1 | copied from `web/public/fonts/` (already in this repo) | — | — |
| BrowserZap mark (`logo-white.svg`) | Endcard lockup | in-repo (`brand/`) | `brand/logo-white.svg` | — | — |

## Audio

All sound is **synthesised by `scripts/build-audio.mjs`** using nothing but maths —
oscillators, filtered noise, a Schroeder reverb and a seeded PRNG. There are no
samples, so there is no sample licence to honour and nothing to attribute. The
generated WAVs live in `public/audio/` and are gitignored.

## Why CC0 matters here

CC0 imposes no conditions, so the rendered video can be published, monetised and
edited without attribution, and the source repo stays clean. Mixamo was considered
and rejected: its terms allow rendered output but not redistributing the model
file, which is a poor fit for a public repository.

## If the model is ever replaced

Update this table with the new source, licence and hash. If the replacement is not
CC0, confirm the licence permits use in a commercial promotional video **and**
decide deliberately whether to commit the binary.
