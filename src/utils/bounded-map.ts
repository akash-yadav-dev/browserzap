/**
 * Put `key` in `map` as its newest entry and drop the oldest ones beyond `max`. A Map keeps insertion order, so the
 * first key is the one set (or re-set) longest ago. For records that are removed when their owner ends, as a bound
 * for an owner that never does.
 */
export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}
