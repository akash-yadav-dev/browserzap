'use strict';
/**
 * The extension version the bridge expects (WP5, F4).
 *
 * The Chrome Web Store ships the extension and updates it on its own schedule,
 * so after the 0.7.0 launch the store build will often lag the npm bridge by a
 * review cycle. The extension's `hello` carries `extensionVersion` (an additive
 * field; the protocol stays 4), the bridge stores it per profile, and
 * `browser_status` says plainly when the connected build is older than this
 * bridge expects.
 *
 * Nothing here ever refuses a connection or a call: a missing version means an
 * older build (≤ 0.6.1), which is exactly the case the notice is for.
 */

/** The oldest extension build this bridge describes as current. */
const MIN_EXTENSION_VERSION = '0.7.0';

/**
 * One numeric part per dot-separated segment. Anything that is not a version at
 * all counts as 0, so a short, long or odd string still compares instead of
 * throwing.
 */
function versionParts(version) {
  let text = '';
  if (typeof version === 'string') text = version.trim();
  else if (typeof version === 'number' && Number.isFinite(version)) text = String(version);
  if (!text) return [0];
  return text.split('.').map((segment) => {
    const match = /^\d+/.exec(segment.trim());
    return match ? Number(match[0]) : 0;
  });
}

/**
 * Numeric dot comparison: 0.7.0 > 0.6.1, 0.7 > 0.7.0, 0.7.0.1 > 0.7.0.
 * Returns -1 when `a` is older, 0 when equal, 1 when newer.
 */
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * True only for a real version string that is older than `minimum`. A missing
 * or non-string version answers false: "unknown" is not the same as "old", and
 * the caller decides what to say about it.
 */
function isOlderThan(version, minimum) {
  if (typeof version !== 'string' || !version.trim()) return false;
  return compareVersions(version, minimum) < 0;
}

module.exports = {
  MIN_EXTENSION_VERSION,
  compareVersions,
  isOlderThan,
};
