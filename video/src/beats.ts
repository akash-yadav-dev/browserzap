/**
 * Single source of timing truth. Every animated value is expressed relative to a
 * beat boundary, so a different cut is a different constant — never a re-edit.
 * All values in seconds.
 */
export type BeatMap = {
  duration: number;
  /** Walk eases to a halt starting here. */
  stopAt: number;
  /** How long the halt takes. */
  decel: number;
  headUpAt: number;
  headUpDur: number;
  wallInAt: number;
  wallInDur: number;
  lineInAt: number;
  lineInDur: number;
  /** Dead air: everything ducks to zero until flashAt. */
  silenceAt: number;
  flashAt: number;
  crackAt: number;
  shatterAt: number;
  /** Shards near-frozen, catching light. */
  bulletAt: number;
  bulletEnd: number;
  floodAt: number;
  /** Blown-out white peak. */
  whiteAt: number;
  payoffAt: number;
  brandAt: number;
  lockupAt: number;
  taglineAt: number;
  chipAt: number;
  fadeAt: number;
};

export const HERO: BeatMap = {
  duration: 15,
  stopAt: 3.2,
  decel: 0.95,
  headUpAt: 3.85,
  headUpDur: 1.05,
  wallInAt: 3.45,
  wallInDur: 1.7,
  lineInAt: 5.4,
  lineInDur: 1.25,
  silenceAt: 7.3,
  flashAt: 7.46,
  crackAt: 7.73,
  shatterAt: 7.9,
  bulletAt: 8.75,
  bulletEnd: 9.5,
  floodAt: 8.3,
  whiteAt: 10.4,
  payoffAt: 10.86,
  brandAt: 12.6,
  lockupAt: 12.92,
  taglineAt: 13.45,
  chipAt: 14.0,
  fadeAt: 14.5,
};

export const SHORT: BeatMap = {
  duration: 10,
  stopAt: 1.5,
  decel: 0.7,
  headUpAt: 1.9,
  headUpDur: 0.8,
  wallInAt: 1.6,
  wallInDur: 1.0,
  lineInAt: 2.9,
  lineInDur: 0.9,
  silenceAt: 4.28,
  flashAt: 4.4,
  crackAt: 4.57,
  shatterAt: 4.68,
  bulletAt: 5.2,
  bulletEnd: 5.7,
  floodAt: 5.0,
  whiteAt: 6.4,
  payoffAt: 6.62,
  brandAt: 7.8,
  lockupAt: 8.0,
  taglineAt: 8.35,
  chipAt: 8.7,
  fadeAt: 9.5,
};

export const COPY = {
  wall: ['YOUR BROWSER', 'CANNOT BE', 'AUTOMATED.'],
  payoff: 'IT CAN.',
  wordmark: 'BrowserZap',
  tagline: 'Your AI agent, in the Chrome you already use.',
  chip: 'Coming soon',
  site: 'browserzap.com',
} as const;
