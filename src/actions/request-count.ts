/** Report zero only when continuous tracking saw no outbound activity during observation. */
export function requestCount(
  before: { networkStarted?: number; networkTrackingId?: number; networkOutbound?: number },
  after: { tracked: boolean; trackingId?: number; started: number; outbound?: number },
): number | undefined {
  if (before.networkStarted === undefined || before.networkTrackingId === undefined
    || !after.tracked || after.trackingId !== before.networkTrackingId
    || after.started < before.networkStarted) return undefined;
  const count = after.started - before.networkStarted;
  if (count === 0 && (before.networkOutbound === undefined || before.networkOutbound !== after.outbound)) return undefined;
  return count;
}
