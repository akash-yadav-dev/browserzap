/**
 * Test-only loader: like ts-hooks.mjs (adds `.ts` to extensionless relative imports), and also transpiles `.ts` with
 * the repository's own `typescript` package. Node's built-in type stripping refuses TypeScript-only syntax such as
 * parameter properties (src/actions/results.ts `constructor(public code …)`), so the action layer could not be
 * imported by a unit test before. Registered from inside the tests that need it; nothing else changes.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HAS_EXTENSION = /\.[cm]?[jt]sx?$/i;

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !HAS_EXTENSION.test(specifier) && context.parentURL?.startsWith('file:')) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && url.endsWith('.ts')) {
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const out = ts.transpileModule(source, {
      fileName: fileURLToPath(url),
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, sourceMap: false },
    });
    return { format: 'module', source: out.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
