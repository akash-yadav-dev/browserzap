/**
 * The walk is posed in place and the body is translated by the same curve, so a
 * stop never slides the feet: as speed reaches zero the clip phase arrives at a
 * chosen stance and stays there.
 */

/** Integral of an eased 1 -> 0 speed ramp, in "full-speed seconds". */
export const distanceFactor = (t: number, stopAt: number, decel: number): number => {
  if (t <= stopAt) return t;
  const u = Math.min(1, (t - stopAt) / decel);
  return stopAt + decel * (u - u * u * u + 0.5 * u * u * u * u);
};

export const finalDistanceFactor = (stopAt: number, decel: number): number =>
  stopAt + decel * 0.5;

export type WalkConfig = {
  stopAt: number;
  decel: number;
  /** Clip length in seconds (1.0 for our walk). */
  clipDuration: number;
  /** Cycles per full-speed second. */
  cadence: number;
  /** Metres travelled per full-speed second. */
  speed: number;
  /** Phase the cycle settles on when stopped — feet together. */
  freezePhase: number;
  startDistance: number;
};

export type WalkState = { clipTime: number; distance: number };

export const walkState = (t: number, cfg: WalkConfig): WalkState => {
  const w = distanceFactor(t, cfg.stopAt, cfg.decel);
  const wFinal = finalDistanceFactor(cfg.stopAt, cfg.decel);

  const offset = cfg.freezePhase - wFinal * cfg.cadence;
  const cycles = w * cfg.cadence + offset;
  const wrapped = ((cycles % cfg.clipDuration) + cfg.clipDuration) % cfg.clipDuration;

  return {
    clipTime: wrapped,
    distance: w * cfg.speed,
  };
};
