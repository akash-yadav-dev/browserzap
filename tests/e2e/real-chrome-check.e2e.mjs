/**
 * The real-Chrome checker (scripts/real-chrome-check.mjs) run against the test
 * Chromium, so the script people use on their own Chrome cannot rot unnoticed.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startStack, until, ROOT } from './harness.mjs';

test('npm run check:chrome passes every check against a paired browser', async (t) => {
  const stack = await startStack();
  if (stack.skip) return t.skip(stack.skip);
  try {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'real-chrome-check.mjs')], {
      env: {
        ...process.env,
        // A test must never open the user's real Chrome (docs/AUTO_LAUNCH.md).
        BROWSERZAP_AUTO_LAUNCH: '0',
        BROWSERZAP_HOME: stack.home,
        BROWSERZAP_BRIDGE_PORT: String(stack.bridgePort),
        CHECK_ATTACH_TIMEOUT_MS: '20000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    // The checklist asks the person to approve one submit in the side panel.
    until(() => stack.panelEval(`!!document.querySelector('.approval-btn[data-decision="approve"]')`), { timeout: 90000, interval: 300 })
      .then(() => stack.panelEval(`document.querySelector('.approval-btn[data-decision="approve"]').click()`)).catch(() => {});
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, out);
    assert.match(out, /9\/9 checks passed/);
  } finally {
    await stack.stop();
  }
});
