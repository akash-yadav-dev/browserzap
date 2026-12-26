const path = require('path');
const webpack = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');
const { E2E_DIST_DIR, E2E_MARKER_FILE } = require('./scripts/e2e-build.cjs');

/**
 * BrowserZap builds one extension: Chrome MV3.
 *
 * Upstream also emitted a Firefox bundle. BrowserZap dropped Firefox for the MVP
 * (decision recorded in docs/archive/PHASE_1_REPORT.md) so every permission and policy
 * change only has to be reasoned about once.
 *
 * `--env e2e` (npm run build:e2e) compiles four long timers at their test
 * values. It is a compile-time constant: a shipped build has no runtime switch
 * that can shorten them (docs/TESTING.md, T2 of the E2E plan). That build is
 * written to its own folder and carries a marker, so it can never be packaged
 * as a release (scripts/e2e-build.cjs, scripts/package-store.mjs).
 */

/**
 * Writes `E2E_MARKER_FILE` into the E2E bundle. The name lives in
 * scripts/e2e-build.cjs, which is also what the store packager refuses; the
 * unit test applies this plugin to a fake compilation and fails if the two
 * ever name different paths.
 */
class E2EMarkerPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('E2EMarkerPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'E2EMarkerPlugin', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        () => {
          const marker = {
            e2e: true,
            build: 'npm run build:e2e',
            warning: 'Compiled with the E2E timers for the browser test suite. Never ship this bundle.',
          };
          compilation.emitAsset(E2E_MARKER_FILE, new webpack.sources.RawSource(`${JSON.stringify(marker, null, 2)}\n`));
        },
      );
    });
  }
}

/**
 * Packages whose code, styles or font end up inside the extension. Their
 * licences ask for the full text to travel with them, so the build copies each
 * package's own LICENSE to licenses/ (always the text of the installed version;
 * a missing file fails the build). tests/store-package.test.mjs fails when a
 * bundled package is not listed here.
 */
const BUNDLED_PACKAGES = ['preact', 'lucide-preact', '@fontsource-variable/inter', 'tailwindcss', 'webpack'];

module.exports = (env, argv) => {
  const e2e = Boolean(env && env.e2e);

  return {
    name: 'chrome',
    entry: {
      background: './src/background/service-worker.ts',
      sidepanel: './src/sidepanel/main.tsx',
      settings: './src/settings/main.tsx',
      // The small window that asks "Start in bypass mode?" (src/background/session-mode.ts).
      mode: './src/mode/main.tsx',
      // Injected on demand into the page's isolated world (chrome.scripting).
      engine: './src/engine/page-engine.ts',
    },
    output: {
      // The E2E build has its own folder: dist/chrome only ever holds a
      // production bundle, whatever was compiled last.
      path: path.resolve(__dirname, e2e ? E2E_DIST_DIR : 'dist/chrome'),
      filename: '[name].js',
      clean: true,
    },
    module: {
      rules: [
        // Typechecking runs in `npm run typecheck` / `npm run verify`; transpileOnly speeds up webpack builds (perf audit P-14).
        { test: /\.tsx?$/, use: { loader: 'ts-loader', options: { transpileOnly: true } }, exclude: /node_modules/ },
      ],
    },
    resolve: { extensions: ['.ts', '.tsx', '.js'] },
    plugins: [
      new webpack.DefinePlugin({ __BROWSERZAP_E2E__: JSON.stringify(e2e) }),
      ...(e2e ? [new E2EMarkerPlugin()] : []),
      new CopyPlugin({
        patterns: [
          ...['LICENSE', 'THIRD_PARTY_NOTICES.md'].map((name) => ({ from: name, to: name === 'LICENSE' ? 'LICENSE.txt' : name })),
          ...BUNDLED_PACKAGES.map((name) => ({ from: `node_modules/${name}/LICENSE`, to: `licenses/${name.replace('@', '').replace('/', '-')}.txt` })),
          { from: 'src/manifest.json', to: 'manifest.json' },
          { from: 'src/sidepanel/sidepanel.html', to: 'sidepanel.html' },
          { from: 'src/settings/settings.html', to: 'settings.html' },
          { from: 'src/mode/mode.html', to: 'mode.html' },
          { from: 'icons', to: 'icons', noErrorOnMissing: true },
          // The brand mark (brand/README.md) and the side panel's font, both local: extension pages load nothing remote.
          { from: 'brand/logo.svg', to: 'logo.svg' },
          { from: 'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', to: 'fonts/inter-latin-wght-normal.woff2' },
        ],
      }),
    ],
    // Source maps only for development builds: a release ships the minified
    // bundle, not the readable source (docs/RELEASE.md §2).
    devtool: argv.mode === 'production' ? false : 'cheap-module-source-map',
  };
};

