/**
 * Failure bundles (T1): when a test fails, write everything needed to understand
 * it into `artifacts/e2e-failures/<time>-<test>/` — MCP stderr, the bridge ring
 * buffer, page and panel screenshots, the overlay tree, the last result
 * envelopes and the timings. No re-run of a 15-minute suite to see the state.
 *
 * Usage inside a test file's wrapper:
 *
 *   attachFailureBundle(t, () => stack, { mcp: () => mcp, fragment: 'form.html' });
 *
 * Node marks the test context as failed before its `after` hooks run, which is
 * how this knows whether to write anything (`t.passed === false`).
 */

export function attachFailureBundle(t, getStack, options = {}) {
  t.after(async () => {
    if (t.passed !== false) return;
    let stack;
    try {
      stack = typeof getStack === 'function' ? await getStack() : getStack;
    } catch {
      return;
    }
    if (!stack || stack.skip) return;
    const fragment = typeof options.fragment === 'function' ? options.fragment() : (options.fragment ?? '');
    const mcp = options.mcp ? (typeof options.mcp === 'function' ? options.mcp() : options.mcp) : undefined;
    try {
      await stack.dumpFailure({ mcp, fragment, name: t.name });
    } catch (error) {
      process.stderr.write(`[e2e] could not write the failure bundle: ${error.message}\n`);
    }
  });
}

/** Fail the test if the extension logged an error nobody expected (T7). */
export function assertNoConsoleErrors(assert, stack, { allow = [] } = {}) {
  const errors = stack.consoleErrors().filter((entry) => !allow.some((pattern) => pattern.test(`${entry.text} ${entry.target}`)));
  assert.deepEqual(errors, [], `the extension logged errors:\n${errors.map((e) => `${e.kind}: ${e.text}`).join('\n')}`);
}
