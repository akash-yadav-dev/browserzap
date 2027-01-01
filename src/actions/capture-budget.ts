/** Bound the estimated full-page bitmap to 64 MiB of raw RGBA pixels.
 * Chrome can allocate additional buffers. The encoded transfer cap still applies.
 */
const MAX_PIXELS = 16 * 1024 * 1024;

export function fitsFullPage(width: number, height: number, dpr: number): boolean {
  if (![width, height, dpr].every(n => Number.isFinite(n) && n > 0)) return false;
  const scale = Math.max(1, dpr);
  return Math.ceil(width * scale) * Math.ceil(height * scale) <= MAX_PIXELS;
}
