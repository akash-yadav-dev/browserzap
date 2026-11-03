/**
 * Where the compile-time E2E build lives, and how a package proves it is not one.
 *
 * `npm run build:e2e` compiles into `dist/chrome-e2e/` — never `dist/chrome/`,
 * so the production folder only ever holds a production bundle — and the
 * webpack build drops `E2E_MARKER_FILE` at its root. `scripts/package-extension.mjs`
 * copies that folder to `extension-e2e/` only, and `scripts/package-store.mjs`
 * refuses any folder carrying the marker, so the test timers cannot reach a
 * shipped package (docs/TESTING.md, "Lanes and the E2E build").
 *
 * CommonJS because `webpack.config.js` is CommonJS; the ESM scripts require it
 * through `createRequire`, so there is one name for the marker, not three.
 */

const fs = require('node:fs');
const path = require('node:path');

const E2E_DIST_DIR = 'dist/chrome-e2e';
const E2E_EXTENSION_DIR = 'extension-e2e';
const E2E_MARKER_FILE = 'browserzap-e2e-build.json';

/** True when `dir` holds a bundle compiled with the E2E timers. */
function hasE2EMarker(dir) {
  return fs.existsSync(path.join(dir, E2E_MARKER_FILE));
}

module.exports = { E2E_DIST_DIR, E2E_EXTENSION_DIR, E2E_MARKER_FILE, hasE2EMarker };
