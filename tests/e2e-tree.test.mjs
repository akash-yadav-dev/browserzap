/**
 * The E2E harness must never strand a process.
 *
 * Measured defect (2026-11-17): a run whose shell was stopped left a node child holding 1.28 GB and its Chromium alive,
 * because `stop()` is only reached on the happy path. These tests pin the two mechanisms that fix it, without needing
 * Chromium:
 *
 *   1. `killTree` kills a process AND its children (a plain `kill()` leaves the children on Windows).
 *   2. `onInterrupt` runs the cleanup when this process is signalled, so an interrupted run still stops its stack.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { killTree, isAlive, onInterrupt } from './e2e/harness.mjs';

// A parent that spawns a child that sleeps: the same shape as Chromium (a tree, not one process).
const PARENT = `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
process.stdout.write('child=' + child.pid + '\\n');
setTimeout(() => {}, 60000);
`;

/** Start the parent and read the child's pid from its stdout. */
async function startTree() {
  const parent = spawn(process.execPath, ['-e', PARENT], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const childPid = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('no child pid')), 10000);
    parent.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const match = /child=(\d+)/.exec(buffer);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
  });
  return { parent, childPid };
}

test('killTree kills the whole tree, not just the process it was given', async () => {
  const { parent, childPid } = await startTree();
  assert.ok(isAlive(parent.pid), 'the parent is running');
  assert.ok(isAlive(childPid), 'and so is its child');

  killTree(parent);

  // Both must go. The child is the interesting one: it is what a plain kill() leaves behind.
  for (let i = 0; i < 40 && (isAlive(parent.pid) || isAlive(childPid)); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(isAlive(parent.pid), false, 'the parent is gone');
  assert.equal(isAlive(childPid), false, 'and the child with it — this is what leaked 1.28 GB');
});

test('killTree on an already-dead process is harmless', () => {
  killTree({ pid: 999_999 });
  killTree(null);
  killTree({});
  assert.equal(isAlive(999_999), false);
});

test('onInterrupt registers a handler and runs it when signalled', async () => {
  // Where a signal handler can actually run, prove it does. On Windows `child.kill()` calls TerminateProcess, which
  // never runs the child's JS (verified: neither SIGTERM nor SIGINT reaches a handler), so there the interrupt path
  // cannot be exercised from a parent process — only from a real console (Ctrl+C, which Node does deliver). The
  // Windows safety net is `killTree` in `stop()` and in `startStack`'s catch, both covered above.
  const harness = await import('./e2e/harness.mjs');
  let ran = 0;
  const off = harness.onInterrupt(() => { ran += 1; });
  assert.equal(typeof off, 'function', 'returns an unregister function');
  off();
  assert.equal(ran, 0, 'unregistering means it never runs');

  if (process.platform === 'win32') {
    // Documented, not silently skipped: on Windows the handler is registered but the delivery of SIGTERM to a child is
    // TerminateProcess, so only a real console (Ctrl+C) can trigger it. The Windows safety net is the tree kill above.
    assert.equal(process.platform, 'win32');
    return;
  }
  const script = `
import { onInterrupt } from ${JSON.stringify(new URL('./e2e/harness.mjs', import.meta.url).href)};
import fs from 'node:fs';
onInterrupt(() => { fs.writeFileSync(process.env.MARK, 'cleaned'); process.exit(0); });
process.stdout.write('ready\\n');
setTimeout(() => {}, 60000);
`;
  const mark = `${process.env.TMPDIR ?? '/tmp'}/bz-interrupt-${Date.now()}.txt`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, MARK: mark }, windowsHide: true,
  });
  await new Promise((resolve) => child.stdout.on('data', () => resolve()));
  child.kill('SIGTERM');

  const fs = await import('node:fs');
  for (let i = 0; i < 50 && !fs.existsSync(mark); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.existsSync(mark), true, 'the cleanup ran on SIGTERM, so an interrupted run does not leak');
  fs.rmSync(mark, { force: true });
});

test('the harness exports the pieces the suite relies on', async () => {
  const harness = await import('./e2e/harness.mjs');
  for (const name of ['startStack', 'killTree', 'isAlive', 'onInterrupt']) {
    assert.equal(typeof harness[name], 'function', `${name} is exported`);
  }
});
