/**
 * Test-only resolver: the extension sources import each other without a file
 * extension ("../types/protocol"), which webpack handles but Node's ESM loader
 * does not. This adds `.ts` to a relative specifier when that file exists, so a
 * unit test can import one module from src/ without changing the source tree.
 *
 * Registered from inside a single test file (tests/bridge-restart.test.mjs), so
 * every other test keeps the plain Node loader.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HAS_EXTENSION = /\.[cm]?[jt]sx?$/i;

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !HAS_EXTENSION.test(specifier) && context.parentURL?.startsWith('file:')) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
  }
  return nextResolve(specifier, context);
}
