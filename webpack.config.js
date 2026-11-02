const path = require('path');
const CopyPlugin = require('copy-webpack-plugin');

/**
 * BrowserZap builds one extension: Chrome MV3.
 *
 * Upstream also emitted a Firefox bundle. BrowserZap dropped Firefox for the MVP
 * (decision recorded in docs/archive/PHASE_1_REPORT.md) so every permission and policy
 * change only has to be reasoned about once.
 */

module.exports = (_env, argv) => ({
  name: 'chrome',
  entry: {
    background: './src/background/service-worker.ts',
    sidepanel: './src/sidepanel/main.tsx',
    // Injected on demand into the page's isolated world (chrome.scripting).
    engine: './src/engine/page-engine.ts',
  },
  output: {
    path: path.resolve(__dirname, 'dist/chrome'),
    filename: '[name].js',
    clean: true,
  },
  module: {
    rules: [
      { test: /\.tsx?$/, use: 'ts-loader', exclude: /node_modules/ },
      { test: /\.css$/, use: ['style-loader', 'css-loader'] },
    ],
  },
  resolve: { extensions: ['.ts', '.tsx', '.js'] },
  plugins: [
    new CopyPlugin({
      patterns: [
        { from: 'src/manifest.json', to: 'manifest.json' },
        { from: 'src/sidepanel/sidepanel.html', to: 'sidepanel.html' },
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
});
