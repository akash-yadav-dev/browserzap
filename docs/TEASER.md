# Teaser — script and shot list

The 15-second "coming soon" teaser. Source lives in `video/`; this file is the
script, so copy changes are versioned next to the product rather than living in chat.

## Concept

A ronin walks out of the rain toward a colossal **browser window** standing in the
dark. The window carries a statement — the thing everyone believes about browser
automation. He stops, looks up, cuts it. It shatters carrying its own words apart,
and the answer is left on the glass.

## Copy

On the window, etched into the glass:

```
YOUR BROWSER
CANNOT BE
AUTOMATED.
```

The payoff, on black:

```
IT CAN.
```

The endcard:

```
IT CAN.
BrowserZap
Your AI agent, in the Chrome you already use.
● Coming soon  ·  browserzap.com
```

The tagline is the site's existing `<h1>` (`web/app/page.tsx`), so the video and the
landing page make the same promise in the same words.

### Alternatives considered

| Window line | Payoff | Register |
|---|---|---|
| `YOUR BROWSER / CANNOT BE / AUTOMATED.` | `IT CAN.` | **Shipped.** Claims exactly what the product does; the answer is two words. |
| `AUTOMATION / STOPS HERE.` | `IT DOESN'T.` | More trailer, less specific. |
| `YOUR SESSION IS / OFF LIMITS.` | `NOT ANYMORE.` | Leans on "your own logins". |
| `AGENTS CAN'T / TOUCH THIS / WINDOW.` | `THEY CAN.` | Names the metaphor hardest. |

## Shot list — 15.00 s, 450 frames @ 30 fps

One continuous camera move for the first ten seconds. No cuts except the strike.

| # | Time | What you see | Sound |
|---|---|---|---|
| 1 | 0.00–3.20 | Rain and fog. A ronin walks **away** from us, 95% black, the rim of his armour catching light. A faint glow on the horizon is the window, still unseen. | Rain bed, sub drone, footsteps. |
| 2 | 3.20–5.40 | He stops. Then the head tilts **up** — the first movement in the frame. The window resolves out of the fog: colossal, edge-lit, with a chrome bar across the top. | Drone swells, thunder rolls, taiko lands on the reveal. |
| 3 | 5.40–7.46 | The line etches itself across the glass, left to right, like a page rendering. He is a small silhouette in the lower third. | High shimmer as it etches, then **two frames of dead silence**. |
| 4 | 7.46–7.73 | **The strike — the swing is never shown.** One white streak rips across the frame, then a hairline of light is left in the glass. | Reverse whoosh into a metallic `shing`. |
| 5 | 7.73–10.40 | The hairline brightens, the pane holds, then shears and explodes. Pieces carry fragments of the lettering. A bullet-time plateau, then gravity. Light floods through the hole. | Crack, glass grains, air rush, tinkle tail, sub drop. |
| 6 | 10.40–12.60 | Overexposure decays to black. Then `IT CAN.` slams on in Newsreader. | Title boom with a reverb tail. |
| 7 | 12.60–15.00 | The lockup appears beneath it, then the tagline, then `● Coming soon · browserzap.com`. Fade to black. | Soft riser, low taiko, tail. |

## Craft decisions worth keeping

- **The wall is a browser window, not a stone wall.** The metaphor lands in one frame,
  and glass shatters better than rubble in a real-time renderer.
- **The swing is never shown.** Cut on the flash. It removes the hardest animation
  problem in the project and reads as more confident filmmaking.
- **Silhouette + rim light + wet armour** makes a free CC0 asset look expensive, and
  makes every flaw in it invisible.
- **Two frames of silence before the strike** — the cheapest "expensive" trick in editing.
- **Type carries it.** Newsreader for the payoff, Inter for the wordmark, mono for the
  chip. No trailer font.
- **Muted-first.** All four text beats are readable with the sound off, because that is
  how most of X will see it.
- **It loops.** Frame one and the final frame are both near-black.

## Deliverables

| File (`video/out/`) | Size | Use |
|---|---|---|
| `browserzap-teaser-16x9.mp4` | 1920×1080 | YouTube, site |
| `browserzap-teaser-9x16.mp4` | 1080×1920 | X, Shorts, Reels |
| `browserzap-teaser-10s.mp4` | 1920×1080 | X autoplay |
| `browserzap-poster.png` | 1920×1080 | OG image, store listing, README hero |

All MP4s: H.264 High / CRF 16, AAC 320 kb/s 48 kHz, −14 LUFS, `+faststart`.

## Change record

- **2026-10-29** — first cut built. Remotion + three.js, CC0 samurai, all sound
  synthesised in-repo. Three cuts and a poster rendered.
