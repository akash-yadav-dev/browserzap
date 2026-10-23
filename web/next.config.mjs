/** @type {import('next').NextConfig} */
import { fileURLToPath } from 'node:url';

const thisDir = fileURLToPath(new URL('.', import.meta.url));

const nextConfig = {
  // Static export: Cloudflare Pages serves `out/` directly. No Node runtime,
  // no adapter, and the existing Pages project + domain keep working.
  output: 'export',
  trailingSlash: false,
  images: { unoptimized: true },
  reactStrictMode: true,
  // This app is a sub-project of the repository, which has its own lockfile.
  // Pin the tracing root so `next build` does not guess at the parent.
  outputFileTracingRoot: thisDir,
};

export default nextConfig;
