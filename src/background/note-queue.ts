/**
 * Runs the commands for one key one after another (perf wave 2, C3). The "this tab is yours" note is shown and hidden
 * by fire-and-forget engine calls; on a tab whose page has no engine yet, a show must inject the engine first, and a
 * hide sent right after it used to find an engine already there, run first and leave the note up. Per key, an operation
 * starts when the one before it has ended, whether that one succeeded or failed; different keys never wait for each other.
 */
export function createOrderedQueue<K>(): (key: K, run: () => Promise<unknown>) => void {
  const tails = new Map<K, Promise<void>>();
  return (key, run) => {
    const next = (tails.get(key) ?? Promise.resolve()).then(run).then(() => {}, () => {});
    tails.set(key, next);
    void next.then(() => {
      if (tails.get(key) === next) tails.delete(key);
    });
  };
}
