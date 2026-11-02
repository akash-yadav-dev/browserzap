/**
 * No file-picker dialog during an agent action (found in the owner's real
 * Chrome, 2026-10-29): a trusted click on a page's "Choose file" control opens
 * no operating-system dialog, says so, and points to file_upload; the page
 * stays usable. Downloads cannot be routed by an extension; the "Ask where to
 * save" check is unit-tested in tests/downloads.test.mjs.
 *
 *   npm run build && npm run test:e2e
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startStack, startMcp, until } from './harness.mjs';
import { attachFailureBundle } from './bundle.mjs';

let stack;
let base;
let mcp;
let skipReason = null;

test.before(async () => {
  stack = await startStack();
  if (stack.skip) {
    skipReason = stack.skip;
    return;
  }
  base = stack.fixtures.base;
  mcp = startMcp({ home: stack.home, port: stack.bridgePort });
  await until(() => mcp.stderr().includes('session_registered'), { what: 'MCP session' });
  await mcp.request('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'browserzap-e2e', version: '1' } });
});

test.after(async () => {
  if (mcp) await mcp.stop();
  if (stack && !stack.skip) await stack.stop();
});

async function call(name, args = {}) {
  const response = await mcp.request('tools/call', { name, arguments: args });
  return JSON.parse(response.result.content.at(-1).text);
}

test('a click on a "Choose file" control opens no file dialog and points to file_upload', async (t) => {
  if (skipReason) {
    t.skip(skipReason);
    return;
  }
  attachFailureBundle(t, () => stack);
  assert.equal((await call('browser_navigate', { url: `${base}/upload.html` })).ok, true);
  // In front, as in real use: a trusted click is what makes Chrome ask for a file.
  assert.equal((await call('screenshot_capture', {})).ok, true);
  const click = await call('element_click', { target: { label: 'Resume' } });
  assert.equal(click.ok, true, click.summary);
  assert.equal(click.evidence.clickVia, 'trusted');
  assert.match(click.summary, /It asked for a file; no file dialog was opened\.$/);
  assert.doesNotMatch(click.summary, /may have had no effect/);
  assert.deepEqual(click.evidence.fileChooser, { multiple: false });
  assert.match(click.nextAction, /file_upload/);
  // Not stuck: the next actions go through at once, and an ordinary click reports nothing about files.
  assert.equal((await call('page_inspect', {})).ok, true);
  const plain = await call('element_click', { target: { label: 'Your name' } });
  assert.equal(plain.ok, true, plain.summary);
  assert.equal(plain.evidence.fileChooser, undefined);
});
